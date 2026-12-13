// API route: POST /api/signup-send-verification
// Ports /netlify/functions/signup-send-verification.js to a Next.js route.
//
// Generates a one-time email-verification token, stores it in
// public.email_verification_tokens, and sends the user a verification link
// via Resend. The link points at /api/verify-email?token=... which flips
// public.users.email_verified = true.
//
// Auth note: this is intentionally NOT behind auth — it's called immediately
// after signUp from the browser (when the user has a session but maybe not
// a usable one yet) AND from the resend button on the success screen (where
// there's no session). We rely on the token system being self-validating.
//
// Body: { user_id?, email, role, slug? }
//   user_id is optional. When omitted (resend case), we look it up by email
//   via the admin auth API.

import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { randomBytes } from 'crypto';
import { createAdminClient } from '@/lib/supabase/admin';
import { getLiveFreeSale } from '@/lib/siteSale';
import { rateLimitOk, clientIp } from '@/lib/rateLimit';

const TOKEN_TTL_HOURS = 24;
const FROM = 'Global DJ Connect <info@globaldjconnect.com>';
const REPLY_TO = 'info@globaldjconnect.com';

// Shared email shell — black header bar with the neon wordmark, white body
// card, grey footer. Matches the other transactional emails (booking digest,
// activate reminders) so every email looks the same.
function shell(content: string): string {
  return `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f5f7;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
<tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
<tr><td style="background:#000;padding:24px 32px;" align="center"><div style="font-family:'Bebas Neue',Impact,Arial,sans-serif;font-size:28px;letter-spacing:.06em;color:#00f5c4;font-weight:700;">GLOBAL DJ CONNECT</div></td></tr>
<tr><td style="padding:32px;">${content}</td></tr>
<tr><td style="background:#f8f8f8;padding:20px 32px;text-align:center;border-top:1px solid #e0e0e0;"><p style="margin:0;color:#888;font-size:11px;">© ${new Date().getFullYear()} Global DJ Connect · globaldjconnect.com</p></td></tr>
</table></td></tr></table>`;
}

interface SendVerificationBody {
  user_id?: string;
  email: string;
  role: 'dj' | 'host' | 'venue';
  slug?: string | null;
  // Optional booking intent — set when the signup originated from a
  // "Sign in to book" gate (embed or profile calendar). When both are
  // present, the confirmation email includes a "Continue booking" link.
  bookingDjSlug?: string | null;
  bookingDate?: string | null;
  // When true, this signup is heading straight to a PAID checkout, so DON'T
  // grant the live free-month sale comp — the DJ is buying a plan and a free
  // trial shouldn't stack (nor should a Pro-tier free sale free-month a Premium
  // Pro purchase). Only ever SKIPS a grant, so it's safe to take from the client.
  skipFreeGrant?: boolean;
}

export async function POST(request: Request) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json(
      { error: 'SUPABASE_SERVICE_ROLE_KEY not set' },
      { status: 500 }
    );
  }
  if (!process.env.RESEND_API_KEY) {
    return NextResponse.json({ error: 'RESEND_API_KEY not set' }, { status: 500 });
  }

  let body: SendVerificationBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const { email, role } = body;
  let { user_id } = body;
  // A user_id in the body means this is a FRESH signup (the browser just created
  // the account); the resend case omits it. Only a fresh DJ signup is eligible
  // for a site-wide FREE sale comp.
  const freshSignup = !!body.user_id;
  // A paid-checkout signup opts out of the free-month sale comp (see body doc).
  const skipFreeGrant = body.skipFreeGrant === true;
  if (!email) {
    return NextResponse.json({ error: 'email is required' }, { status: 400 });
  }

  // Abuse caps: every call sends a real email (Resend cost + sender reputation),
  // so limit both the source IP (flood) and the target address (inbox-bombing a
  // victim with "verify your account" mail). Fail-open if the limiter is down.
  const ip = clientIp(request);
  const emailKey = (email || '').trim().toLowerCase();
  if (!(await rateLimitOk(`signup-ip:${ip}`, 8, 900))          // 8 / 15 min per IP
      || !(await rateLimitOk(`signup-email:${emailKey}`, 4, 3600))) { // 4 / hr per address
    return NextResponse.json(
      { error: 'Too many verification emails requested. Please wait a little while before trying again.' },
      { status: 429 },
    );
  }

  const admin = createAdminClient();

  // SECURITY (account-takeover prevention): the verification link logs whoever
  // opens it in as the token's user_id, and the link is delivered to `email`.
  // So the token MUST bind only to the account that actually OWNS `email` — a
  // client-supplied user_id for a *different* address would let an attacker
  // mint a login for someone else and have it mailed to an address they
  // control. We therefore always reconcile user_id against the real auth email.
  if (user_id) {
    // Fresh-signup path: the claimed account must actually own this email.
    try {
      const { data, error } = await admin.auth.admin.getUserById(user_id);
      if (error) throw error;
      const acctEmail = (data?.user?.email || '').toLowerCase();
      if (!acctEmail || acctEmail !== email.toLowerCase()) {
        return NextResponse.json(
          { error: 'Email does not match this account.' },
          { status: 403 }
        );
      }
    } catch (e) {
      console.error('[signup-send-verification] account verify failed', e);
      return NextResponse.json(
        { error: 'Could not verify the account. Please try again.' },
        { status: 500 }
      );
    }
  } else {
    // Resend path: no user_id supplied — resolve it from the email itself.
    try {
      const { data, error } = await admin.auth.admin.listUsers({
        page: 1,
        perPage: 200,
      });
      if (error) throw error;
      const match = data?.users.find(u => u.email?.toLowerCase() === email.toLowerCase());
      if (!match) {
        return NextResponse.json(
          { error: 'No account found for that email' },
          { status: 404 }
        );
      }
      user_id = match.id;
    } catch (e) {
      console.error('[signup-send-verification] user lookup failed', e);
      return NextResponse.json(
        { error: 'Could not look up the user. Please try again.' },
        { status: 500 }
      );
    }
  }

  // Generate token + insert into email_verification_tokens
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1000).toISOString();

  // Booking intent (slug + valid date) → a relative redirect path stored
  // on the token row. The verify route reads it after a successful confirm
  // to send the dedicated "continue your booking" follow-up email.
  // SECURITY: validate the date format AND that the slug maps to a real DJ
  // before storing it, so a crafted signup can't get a link to a junk or
  // arbitrary slug placed inside an email sent from our domain. The slug is
  // also URL-encoded so it can't break out of the same-origin path.
  const { bookingDjSlug, bookingDate } = body;
  const validDate = !!bookingDate && /^\d{4}-\d{2}-\d{2}$/.test(bookingDate);
  const validSlug = !!bookingDjSlug && /^[a-zA-Z0-9_-]{1,64}$/.test(bookingDjSlug);
  let slugExists = false;
  if (validSlug && validDate) {
    try {
      const { data: djRow } = await admin
        .from('users')
        .select('id')
        .eq('slug', bookingDjSlug)
        .eq('role', 'dj')
        .maybeSingle<{ id: string }>();
      slugExists = !!djRow;
    } catch {
      slugExists = false;
    }
  }
  const bookingRedirectPath = (slugExists && validSlug && validDate)
    ? `/${encodeURIComponent(bookingDjSlug!)}?date=${encodeURIComponent(bookingDate!)}&book=1`
    : null;

  try {
    const { error } = await admin
      .from('email_verification_tokens')
      .insert({
        token,
        user_id,
        email,
        expires_at: expiresAt,
        booking_redirect: bookingRedirectPath,
      } as unknown as never);
    if (error) throw error;
  } catch (e) {
    console.error('[signup-send-verification] token insert failed', e);
    return NextResponse.json(
      { error: 'Could not create verification token' },
      { status: 502 }
    );
  }

  // SITE-WIDE FREE SALE: if a free (comp) sale is live and this is a fresh DJ
  // signup with no comp yet, grant the free access here (server-side — the
  // client can't be trusted to set comp_tier). Best-effort; a failure never
  // blocks the verification email.
  if (freshSignup && role === 'dj' && user_id && !skipFreeGrant) {
    try {
      const free = await getLiveFreeSale(admin);
      if (free && free.grant_tier && free.grant_months) {
        const { data: prof } = await admin
          .from('users')
          .select('role, created_at, comp_source, comp_expires_at')
          .eq('id', user_id)
          .maybeSingle<{ role: string | null; created_at: string | null; comp_source: string | null; comp_expires_at: string | null }>();
        // Gate on the DATABASE, not the request body: this route is
        // unauthenticated and the "resend verification" button also sends a
        // user_id, so a body flag alone would let an existing DJ (or an attacker
        // POSTing any DJ's id) claim/renew the comp. Only a genuinely brand-new
        // account (created seconds ago) that has NEVER been sale-comped qualifies.
        const createdMs = prof?.created_at ? new Date(prof.created_at).getTime() : 0;
        const isBrandNew = createdMs > 0 && Date.now() - createdMs < 15 * 60 * 1000; // 15 min
        const neverSaleComped = prof?.comp_source !== 'sale';
        const hasComp = !!prof?.comp_expires_at && new Date(prof.comp_expires_at).getTime() > Date.now();
        if (prof?.role === 'dj' && isBrandNew && neverSaleComped && !hasComp) {
          const end = new Date();
          end.setUTCMonth(end.getUTCMonth() + free.grant_months);
          const { error: grantErr } = await admin
            .from('users')
            .update({
              comp_tier: free.grant_tier,
              comp_expires_at: end.toISOString(),
              comp_source: 'sale',
            } as unknown as never)
            .eq('id', user_id);
          // Only record the redemption if the grant actually landed — otherwise
          // we'd log a "used" row for access the DJ never got. Recording lets the
          // admin "who used this sale" list work for FREE sales too (these grant
          // here, not via Stripe checkout). Idempotent via the table's unique
          // (code_type, code_id, user_id).
          if (!grantErr) {
            try {
              const { error: redErr } = await (admin as unknown as { from: (t: string) => { upsert: (v: unknown, o: unknown) => Promise<{ error: { message?: string } | null }> } })
                .from('code_redemptions')
                .upsert(
                  { code_type: 'sale', code_id: free.id, user_id },
                  { onConflict: 'code_type,code_id,user_id', ignoreDuplicates: true },
                );
              if (redErr) console.warn('[signup-send-verification] redemption record failed', redErr.message);
            } catch { /* best-effort; never block signup */ }
          }
        }
      }
    } catch (e) {
      console.error('[signup-send-verification] free-sale grant failed', e);
    }
  }

  // Build the verify URL using the same origin we received the request on,
  // so verification works on staging (gdc-next-staging.netlify.app) AND
  // production (globaldjconnect.com) without env-var juggling.
  const requestUrl = new URL(request.url);
  const requestOrigin = requestUrl.origin;
  // Verify URL MUST use the request origin so the token lookup happens on
  // the same deployment that issued it (a token from staging won't exist
  // in prod's DB and vice versa).
  const verifyUrl = `${requestOrigin}/api/verify-email?token=${encodeURIComponent(token)}`;
  // Outbound user-facing links (e.g. "Continue booking" in the email) use
  // the canonical site origin when configured, so production emails never
  // leak a staging hostname into the inbox. Falls back to request origin
  // when NEXT_PUBLIC_SITE_URL isn't set (e.g. local dev).
  const publicOrigin = (process.env.NEXT_PUBLIC_SITE_URL || requestOrigin).replace(/\/$/, '');
  const roleDisplay = role === 'dj' ? 'DJ' : (role === 'venue' ? 'Venue' : 'Host');

  // Full "Continue booking" URL for the confirmation email (Stage 1).
  // Built from the same booking intent stored on the token above; this
  // is a SEPARATE link from Verify — it doesn't change the Verify button.
  const bookingUrl = bookingRedirectPath ? `${publicOrigin}${bookingRedirectPath}` : null;
  const niceDate = validDate
    ? new Date(`${bookingDate}T12:00:00`).toLocaleDateString('en-US', {
        weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
      })
    : '';
  // Step labels only make sense when there are TWO steps to walk through
  // (verify + then continue booking). For a normal signup with no booking
  // intent, the email has just one button — no "Step 1" label needed.
  const STEP = "display:block;font-family:'Space Mono',monospace;font-size:11px;letter-spacing:.18em;color:#999;text-transform:uppercase;margin:18px 0 6px;text-align:left;";
  const verifyStepLabel = bookingUrl ? `<span style="${STEP}">Step 1</span>` : '';
  const bookingBlock = bookingUrl
    ? `<p style="margin:28px 0 0;color:#666;line-height:1.6;">Once your email is verified, continue the booking you started:</p>
       <p style="text-align:center;margin:0;"><span style="${STEP}">Step 2</span><a href="${bookingUrl}" style="display:inline-block;background:#111;color:#fff;padding:12px 26px;border-radius:6px;font-weight:700;text-decoration:none;font-size:14px;">Continue Your Booking${niceDate ? ` · ${niceDate}` : ''}</a></p>`
    : '';

  const content = `<h2 style="font-family:'Bebas Neue',sans-serif;font-size:2rem;color:#1a1a2e;margin:0 0 12px;">Confirm Your Email</h2>
<p style="color:#666;line-height:1.6;margin:0 0 14px;">Welcome to Global DJ Connect! You've been signed up as a ${roleDisplay}.</p>
<p style="color:#666;line-height:1.6;margin:0 0 8px;">Click the button below to verify your email and unlock messaging, booking, and all features:</p>
<p style="text-align:center;margin:16px 0;">${verifyStepLabel}<a href="${verifyUrl}" style="display:inline-block;background:#0a6f61;color:#fff;padding:12px 28px;border-radius:6px;font-weight:600;text-decoration:none;letter-spacing:.02em;font-size:14px;">Verify Email</a></p>
<p style="font-size:13px;color:#999;line-height:1.6;margin:0;">Or paste this link into your browser:<br><span style="word-break:break-all;color:#0a6f61;">${verifyUrl}</span></p>
${bookingBlock}
<p style="font-size:12px;color:#999;line-height:1.6;margin:24px 0 0;">This link expires in ${TOKEN_TTL_HOURS} hours. If you didn't sign up, you can safely ignore this email.</p>`;

  const html = shell(content);

  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: FROM,
      to: [email],
      replyTo: REPLY_TO,
      subject: 'Confirm Your Email — Global DJ Connect',
      html,
    });
    if (error) throw error;
  } catch (e) {
    console.error('[signup-send-verification] Resend failed', e);
    return NextResponse.json({ error: 'Email send failed' }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}
