// Email API route — replaces /netlify/functions/send-email.js.
// Same Resend integration as the vanilla function. Each email type is a
// branch below; helpers at the top handle email resolution + escaping +
// the shared HTML wrapper template.
//
// Adding a new email type: declare it in the EmailType union, add a branch
// to the switch in POST(), and call pickEmail() to get the recipient.

import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { createClient } from '@/lib/supabase/server';
import { resolveUserEmail, resolveUserIdByEmail, createAdminClient } from '@/lib/supabase/admin';
import { getActingContext } from '@/lib/acting';
import { loadBookingParties, recipientForParty } from '@/lib/emails/recipients';
import { parseBookingSettings } from '@/app/(main)/[slug]/bookingSettings';
import { parseBookingAddons } from '@/lib/addons';
import { sendSmsNotification, withSmsFooter, notifyBookingSms, type SmsEvent, type BookingSmsStage } from '@/lib/supabase/sms';
// Shared email identity/links + the render + formatting helpers, now extracted
// into lib/emails/* so this route holds orchestration + the per-type branches.
import { FROM, REPLY_TO, ADMIN_EMAIL, SITE_URL } from '@/lib/emails/constants';
import { getOrCreateReplyToken, replyAddressFor } from '@/lib/emails/inboundReply';
import {
  escHtml, fmtDate, fmtTimeRange, eventTypeLabel,
  statusLabel, currencySymbol, setTypeLabel, venueTypeLabel,
} from '@/lib/emails/format';
import {
  emailTemplate, ctaButton, offerButtons, bookingInfoBox, mobileBookingRequestBox, billBreakdownBox,
} from '@/lib/emails/layout';
import { billBreakdownForBooking, bookingProgressBox } from '@/lib/emails/bookingBoxes';
import {
  buildWelcomeBody, buildInboxNotificationBody, buildClaimRequestBody, buildClaimReceivedBody,
  buildBookingRequestBody, buildBookingRequestConfirmationBody, buildBookingCancelledBody,
  buildOfferSentBody, buildBookingStatusBody, buildMobBookingStatusBody, buildBookingCounterBody,
  buildQuoteSentBody, buildBookingApprovedBody, buildContactUsBody, buildProfileClaimedBody,
  buildManualBookingInviteBody, buildEventInviteFromHostBody, buildBookingActivityBody,
} from '@/lib/emails/messages';
import { canUsePro, type AccessFields } from '@/lib/access';
import { referenceCode } from '@/lib/paymentMethods';

// All email types supported by this route. Mirror of vanilla send-email.js.
type EmailType =
  | 'welcome'
  | 'inbox_notification'
  | 'claim_request'
  | 'claim_received'
  | 'profile_claimed'
  | 'contact_us'
  | 'booking_request'
  | 'booking_request_confirmation'
  | 'booking_cancelled'
  | 'offer_sent'
  | 'booking_status'
  | 'mob_booking_status'
  | 'booking_counter'
  | 'quote_sent'
  | 'booking_approved'
  | 'manual_booking_invite'
  | 'event_invite_from_host'
  | 'booking_activity'
  // Cancellation request flow — one side asks, the other answers.
  | 'cancel_requested'
  | 'cancel_accepted'
  | 'cancel_declined';

// ── Helpers ────────────────────────────────────────────────────────────

// Email-notification gate. Only the 4 notification email types are gated on
// the user's email_notify_* prefs; transactional emails (welcome, password,
// claim, contact, receipts) always send. Mirrors the SMS gate, but defaults to
// SEND on any lookup failure — email is the primary channel, so err toward
// delivering rather than silently dropping.
type EmailNotifyEvent = 'booking_request' | 'booking_status' | 'inbox_message';

async function emailNotifyAllowed(userId: string, event: EmailNotifyEvent): Promise<boolean> {
  const col =
    event === 'booking_request' ? 'email_notify_booking_request'
    : event === 'booking_status' ? 'email_notify_booking_status'
    : 'email_notify_inbox_message';
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from('users')
      .select(col)
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) return true; // err toward sending
    return (data as unknown as Record<string, boolean | null>)[col] !== false;
  } catch (e) {
    console.error('[email] pref lookup failed:', e);
    return true;
  }
}

// Resolve a recipient's email — explicit address wins, else look up by
// userId via the admin API. Returns null when neither works.
async function pickEmail(
  explicitEmail: string | null | undefined,
  userId: string | null | undefined,
): Promise<string | null> {
  if (explicitEmail && explicitEmail.includes('@')) return explicitEmail;
  if (userId) return await resolveUserEmail(userId);
  return null;
}

// ── POST handler ───────────────────────────────────────────────────────

export async function POST(req: Request) {
  if (!process.env.RESEND_API_KEY) {
    return NextResponse.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 });
  }
  const resend = new Resend(process.env.RESEND_API_KEY);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const type = body.type as EmailType | undefined;
  if (!type) {
    return NextResponse.json({ error: 'Missing type' }, { status: 400 });
  }

  // ── AUTH GATE ──────────────────────────────────────────────────────
  // This route can address ANY recipient and renders Global-DJ-Connect-branded
  // mail, so an open endpoint is a phishing + brand-abuse + cost relay. Allow a
  // send only when:
  //   • an authenticated user is making the request (the common case — every
  //     dashboard/booking component fetches this with the session cookie), OR
  //   • it's a trusted server-to-server call carrying the internal secret
  //     (verify-email, cancel-request, admin claim approval — they fetch this
  //     route without a user cookie), OR
  //   • the type is genuinely public AND can only mail the site itself
  //     (contact_us → ADMIN_EMAIL, never a body-supplied address).
  // Anything else is rejected before a single email goes out.
  // Public types can ONLY mail the site itself (ADMIN_EMAIL), never a
  // body-supplied address — so an open/unauthenticated call can't relay branded
  // mail to a third party. contact_us and claim_request both go to ADMIN_EMAIL
  // only; the /claim form is intentionally unauthenticated.
  const PUBLIC_TYPES = new Set<EmailType>(['contact_us', 'claim_request']);
  // Types only ever fired server-to-server (verify-email → welcome; admin claim
  // approval → profile_claimed). They carry a body-supplied recipient, so an
  // authed user could otherwise relay branded "welcome"/"claim approved" mail to
  // any address. Require the internal secret for these.
  const INTERNAL_ONLY_TYPES = new Set<EmailType>(['welcome', 'profile_claimed']);
  const internalSecret = req.headers.get('x-internal-secret');
  const isInternal = !!process.env.CRON_SECRET && internalSecret === process.env.CRON_SECRET;
  // The authenticated caller, when there is one. Resolved once so sensitive
  // branches can derive the SENDER from it (never trust a body-supplied sender
  // identity) rather than only using it as a yes/no gate.
  const authUser = isInternal ? null : (await (await createClient()).auth.getUser()).data.user;
  if (!isInternal && !PUBLIC_TYPES.has(type) && !authUser) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  }
  if (INTERNAL_ONLY_TYPES.has(type) && !isInternal) {
    return NextResponse.json({ error: 'This email type can only be sent by the server' }, { status: 403 });
  }

  // PER-BOOKING OWNERSHIP. Most types carry a bookingId and resolve the
  // recipient (host or DJ) from that booking row. Without this, an authenticated
  // user could trigger a branded email about SOMEONE ELSE'S booking (spam / info
  // leak). Require the caller to be a party to the booking — the host who made it
  // (requester_id) or the DJ who owns it (dj_id, via the acting context so team
  // seats count). Internal/secret callers are already trusted; a missing booking
  // row is left to the branch to handle.
  if (authUser && !isInternal && typeof body.bookingId === 'string' && body.bookingId) {
    // FAIL CLOSED. A thrown lookup or a missing row must NOT fall through to a
    // send — that would reopen the very hole this gate exists to close. On any
    // uncertainty we refuse rather than mail.
    try {
      const { data: bk } = await createAdminClient()
        .from('bookings').select('dj_id, requester_id').eq('id', body.bookingId).maybeSingle();
      const row = bk as { dj_id?: string | null; requester_id?: string | null } | null;
      if (!row) {
        return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
      }
      const acting = await getActingContext(authUser.id);
      const isParty = row.requester_id === authUser.id || (!!row.dj_id && row.dj_id === acting.djId);
      if (!isParty) {
        return NextResponse.json({ error: 'Not a party to this booking' }, { status: 403 });
      }
    } catch (e) {
      console.error('[send-email] ownership check failed:', e);
      return NextResponse.json({ error: 'Could not verify booking ownership' }, { status: 500 });
    }
  }

  let emailPayload: Parameters<typeof resend.emails.send>[0] | null = null;
  // Optional SMS to fire after the email sends. Each branch below sets this
  // if the event has a corresponding text-notification (booking_request,
  // booking_status, mob_booking_status, inbox_notification). Branches that
  // don't set it (welcome, claim_*, contact_us, etc.) simply skip SMS.
  let smsPlan: { userId: string; event: SmsEvent; body: string } | null = null;
  // Per-BOOKING SMS (host opted in on the request form). Separate from smsPlan,
  // which is account-pref based. Set by the booking milestone branches; fired
  // alongside the email. notifyBookingSms self-gates on the booking's opt-in.
  let bookingSmsPlan: { bookingId: string; stage: BookingSmsStage } | null = null;
  // Optional email gate. Notification branches set this to the recipient +
  // event so the send tail can suppress the email if the user opted out of
  // that type. Transactional branches leave it null → always send.
  let emailGate: { userId: string; event: EmailNotifyEvent } | null = null;

  // ── 1. WELCOME ─────────────────────────────────────────────────────
  if (type === 'welcome') {
    const recipientEmail = await pickEmail(
      body.email as string | undefined,
      body.userId as string | undefined,
    );
    if (!recipientEmail) {
      return NextResponse.json(
        { error: 'Could not resolve recipient email for welcome' },
        { status: 400 }
      );
    }
    const recipientName = body.name as string | undefined;
    const recipientRole = body.role as string | undefined;
    const recipientSlug = body.slug as string | undefined;
    const isDj = recipientRole === 'dj';

    // Free DJs get a prompt to subscribe — a subscription ACTIVATES the booking
    // feature (accepting bookings through the site). DJs who already subscribed
    // or hold comped access have it, so they don't see the prompt. Resolved live
    // from the account's access fields at send time; shown only when we can
    // confirm the account is NOT on pro (never shown to a payer on a lookup miss).
    let showSubscribe = false;
    if (isDj) {
      try {
        const uid = (body.userId as string | undefined)
          || await resolveUserIdByEmail(recipientEmail);
        if (uid) {
          const { data: acc } = await createAdminClient()
            .from('users')
            .select('sub_tier, sub_status, sub_period_end, comp_tier, comp_expires_at, comp_source')
            .eq('id', uid)
            .maybeSingle();
          if (acc) showSubscribe = !canUsePro(acc as unknown as AccessFields);
        }
      } catch { /* leave hidden on any lookup failure */ }
    }
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject: 'Welcome to Global DJ Connect 🎧',
      html: emailTemplate(buildWelcomeBody({ isDj, recipientName, recipientSlug, showSubscribe })),
    };

  // ── 2. INBOX NOTIFICATION (new message arrived in user's inbox) ────
  } else if (type === 'inbox_notification') {
    // RECIPIENT MUST BE A REAL ACCOUNT, resolved server-side — never a
    // body-supplied email. Otherwise an authenticated user could blast branded
    // "new message" mail to any address (phishing). We require recipientUserId
    // and look up that account's email ourselves.
    const recipientUserId = body.recipientUserId as string | undefined;
    const recipientEmail = recipientUserId ? await resolveUserEmail(recipientUserId) : null;
    if (!recipientUserId || !recipientEmail) {
      return NextResponse.json(
        { error: 'inbox_notification requires a valid recipientUserId' },
        { status: 400 }
      );
    }
    const recipientName = body.recipientName as string | undefined;
    // SENDER IDENTITY comes from the authenticated caller, not the body — so
    // nobody can send a message that claims to be from someone else. Falls back
    // to the generic label if the profile name can't be read. For INTERNAL calls
    // (the inbound-email webhook posting an email-reply through the platform)
    // there's no authUser, so we trust the server-supplied senderName.
    let senderName: string | undefined;
    if (authUser) {
      try {
        const { data: su } = await createAdminClient()
          .from('users').select('name').eq('id', authUser.id).maybeSingle();
        senderName = ((su as { name?: string | null } | null)?.name) || undefined;
      } catch { /* fall through to generic */ }
    } else if (isInternal) {
      senderName = (body.senderName as string | undefined) || undefined;
    }
    const subject = (body.subject as string | undefined) || '(no subject)';
    const message = (body.message as string | undefined) || '';

    // REPLY-BY-EMAIL: if this notification belongs to a thread and inbound email
    // is configured, set Reply-To to a tokenized address so the recipient can
    // just reply to the email and have it post back through the platform (the
    // inbound webhook resolves the token). Falls back to the normal Reply-To when
    // there's no thread or inbound isn't set up.
    let inboxReplyTo: string = REPLY_TO;
    // SECURITY: threadId is interpolated into a PostgREST .or() filter below, so
    // only accept a well-formed UUID — a non-UUID could widen the filter.
    const rawThreadId = typeof body.threadId === 'string' ? body.threadId.trim() : '';
    const threadId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawThreadId)
      ? rawThreadId
      : null;

    // SECURITY: the participant gate below is computed ONCE and governs BOTH the
    // reply token AND the thread preview. The recipient must belong to the
    // thread, and a NON-internal caller must too. Without this, an authed user
    // could pass a threadId they're not part of (with recipientUserId set to
    // their own account) and read someone else's conversation in the email, or
    // have the recipient's reply posted into a thread they don't belong to.
    // Internal callers (the inbound-email webhook) already validated participants.
    let threadParticipantsOk = false;
    if (threadId) {
      try {
        const adminC = createAdminClient();
        const { data: tRows } = await adminC
          .from('messages')
          .select('from_user_id, to_user_id')
          .or(`id.eq.${threadId},parent_id.eq.${threadId}`);
        const parts = new Set<string>();
        for (const r of ((tRows as { from_user_id?: string; to_user_id?: string }[] | null) || [])) {
          if (r.from_user_id) parts.add(r.from_user_id);
          if (r.to_user_id) parts.add(r.to_user_id);
        }
        const recipientOk = parts.has(recipientUserId);
        const callerOk = isInternal || (!!authUser && parts.has(authUser.id));
        threadParticipantsOk = recipientOk && callerOk;
        if (threadParticipantsOk) {
          const token = await getOrCreateReplyToken(adminC, threadId, recipientUserId);
          const addr = token ? replyAddressFor(token) : null;
          if (addr) inboxReplyTo = addr;
        }
      } catch { /* keep the default Reply-To; leave participants un-verified */ }
    }

    // Pull the last few messages of the thread so the email shows the recent
    // back-and-forth — ONLY when the caller + recipient are verified participants
    // (see the gate above). Otherwise fall back to just the new message, so the
    // notification can never leak a conversation the caller isn't part of.
    let threadMessages: { fromName: string; text: string; at?: string }[] = [{ fromName: senderName || '', text: message }];
    if (threadId && threadParticipantsOk) {
      try {
        const adminT = createAdminClient();
        const { data: convo } = await adminT
          .from('messages')
          .select('from_name, message, created_at')
          .or(`id.eq.${threadId},parent_id.eq.${threadId}`)
          .order('created_at', { ascending: false })
          .limit(4);
        const rows = (convo as { from_name?: string; message?: string; created_at?: string }[] | null) || [];
        if (rows.length) {
          threadMessages = rows.reverse().map((r) => ({ fromName: r.from_name || '', text: r.message || '', at: r.created_at }));
        }
      } catch { /* fall back to the single message */ }
    }

    emailPayload = {
      from: FROM,
      replyTo: inboxReplyTo,
      to: [recipientEmail],
      // Include sender name in subject so the inbox preview is useful at a
      // glance. Falls back to a generic subject if name is missing.
      subject: senderName
        ? `New message from ${senderName}`
        : `New message: ${subject}`,
      html: emailTemplate(buildInboxNotificationBody({ recipientName, senderName, subject, message, messages: threadMessages, replyRouted: inboxReplyTo !== REPLY_TO })),
    };

    if (body.recipientUserId) {
      // Truncate the preview so the text isn't a wall of text. SMS has
      // a 160-char practical limit before it gets split into segments
      // (and costs more) — keep the body well under that with footer.
      const preview = message.length > 80
        ? message.slice(0, 80).trim() + '…'
        : message;
      const smsLines = [
        `New message from ${senderName || 'a user'}.`,
        subject ? `Re: ${subject}` : null,
        preview,
        `View: ${SITE_URL}/inbox`,
      ].filter(Boolean).join('\n');
      smsPlan = {
        userId: body.recipientUserId as string,
        event: 'inbox_message',
        body: withSmsFooter(smsLines),
      };
    }
    if (body.recipientUserId) {
      emailGate = { userId: body.recipientUserId as string, event: 'inbox_message' };
    }

  // ── 3. CLAIM REQUEST (admin notified of new claim) ─────────────────
  } else if (type === 'claim_request') {
    // The /claim form (public, unauthenticated) sends claimant*/biz*/slug; keep
    // reading the legacy claimer*/profile* names too so either caller works.
    const claimerName = (body.claimantName ?? body.claimerName) as string | undefined;
    const claimerEmail = (body.claimantEmail ?? body.claimerEmail) as string | undefined;
    const profileSlug = (body.slug ?? body.profileSlug) as string | undefined;
    const profileName = (body.bizName ?? body.profileName) as string | undefined;
    const message = ((body.verifyMsg ?? body.message) as string | undefined) || '';
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [ADMIN_EMAIL],
      subject: `New profile claim: ${profileName || profileSlug}`,
      html: emailTemplate(buildClaimRequestBody({ claimerName, claimerEmail, profileName, profileSlug, message })),
    };

  // ── 4. CLAIM RECEIVED (auto-confirmation to the claimer) ───────────
  } else if (type === 'claim_received') {
    // The claim confirmation goes to the claimer themselves. Bind the recipient
    // to the authenticated caller's own account email — never a body-supplied
    // address — so this can't be used to mail an arbitrary inbox. Internal
    // callers (none today) fall back to the supplied identifiers.
    const recipientEmail = authUser
      ? await resolveUserEmail(authUser.id)
      : await pickEmail(body.email as string | undefined, body.userId as string | undefined);
    if (!recipientEmail) {
      return NextResponse.json(
        { error: 'Could not resolve recipient email for claim_received' },
        { status: 400 }
      );
    }
    const claimerName = body.claimerName as string | undefined;
    const profileName = body.profileName as string | undefined;
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject: 'We received your profile claim',
      html: emailTemplate(buildClaimReceivedBody({ claimerName, profileName })),
    };

  // ── 5. BOOKING REQUEST (alert DJ of new booking) ──────────────────
  } else if (type === 'booking_request') {
    // Recipient is the DJ of THIS booking, resolved from the row — never a
    // body-supplied djEmail/djUserId. The caller (the booker) is already
    // confirmed a party by the ownership gate above.
    const brParties = await loadBookingParties(body.bookingId);
    const djEmail = brParties ? recipientForParty(brParties, 'dj') : null;
    if (!djEmail) {
      return NextResponse.json(
        { error: 'Could not resolve DJ email for booking_request' },
        { status: 400 }
      );
    }
    const djName = body.djName as string | undefined;
    const requesterName = body.requesterName as string | undefined;
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const venueAddress = body.venueAddress as string | undefined;
    // Optional context fields — present for mobile bookings, partially
    // present for club bookings, may be missing for legacy paths. Each
    // is rendered conditionally so missing fields just don't show up.
    const startTime = body.startTime as string | undefined;
    const endTime = body.endTime as string | undefined;
    const eventType = body.eventType as string | undefined;
    const packageTitle = body.packageTitle as string | undefined;
    // Mobile-only: HTML package details + wedding cocktail-hour context.
    const packageDetails = body.packageDetails as string | undefined;
    const isWedding = body.isWedding === true;
    const cocktailNeeded = body.cocktailNeeded === true;
    const cocktailStart = body.cocktailStart as string | undefined;
    const cocktailSameRoom = body.cocktailSameRoom === true;
    const ceremonyNeeded = body.ceremonyNeeded === true;
    const ceremonyStart = body.ceremonyStart as string | undefined;
    const ceremonySameRoom = body.ceremonySameRoom === true;
    const setupHours = (body.setupHours as string | null | undefined) ?? null;
    // Club-specific fields (kept for backward compat with that flow).
    const setType = body.setType as string | undefined;
    const venueType = body.venueType as string | undefined;
    const equipment = body.equipment as string | undefined;
    // Mobile vs club: the club booking form always sends a setType; the
    // mobile form never does. Mobile bookings render via the shared
    // mobileBookingRequestBox; club keeps its existing inline card.
    // Optional rate fields. A host request carries a price in one of two
    // ways depending on the DJ's rate type:
    //   • offers mode  → offerAmount  (the booker's own offer)
    //   • flat/hourly  → quotedRate   (the DJ's computed price for the gig)
    // Quote-mode bookings (DJ hasn't set a rate) have neither. We show the
    // rate when EITHER is present and only fall back to the prompt note
    // when there's genuinely no price on the request.
    const offerAmount = body.offerAmount as number | string | undefined;
    const quotedRate = body.quotedRate as number | string | undefined;
    const offerCurrency = (body.offerCurrency as string | undefined)
      || (body.currency as string | undefined) || 'USD';
    const totalHours = body.totalHours as number | string | undefined;
    const hourlyRate = body.hourlyRate as number | string | undefined;
    const discAmt = body.discountAmount != null ? Number(body.discountAmount) : 0;
    const origRate = body.originalRate != null ? Number(body.originalRate) : null;
    const discLabel = (body.discountLabel as string) || 'Discount';

    const dateStr = fmtDate(eventDate);
    const timeStr = fmtTimeRange(startTime, endTime);

    const billBox = await billBreakdownForBooking(body.bookingId as string | undefined, offerCurrency);

    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [djEmail],
      subject: `New Booking Request – ${dateStr}${(() => {
        // After the date: the mobile event type (e.g. "Sweet 16"), or — for a
        // club/bar booking — the venue name. Omitted when neither is known.
        const t = eventType ? eventTypeLabel(eventType) : (venueName ? venueName.trim() : '');
        return t ? ` · ${t}` : '';
      })()}`,
      html: emailTemplate(buildBookingRequestBody({
        djName, requesterName, eventType,
        eventDetails: body.eventDetails as string | undefined,
        packageTitle, packageDetails,
        addons: parseBookingAddons(body.addons),
        eventDate, startTime, endTime, venueName, venueAddress,
        isWedding, cocktailNeeded, cocktailStart, cocktailSameRoom,
        ceremonyNeeded, ceremonyStart, ceremonySameRoom, setupHours,
        setType, venueType, equipment,
        offerAmount, quotedRate, offerCurrency, totalHours, hourlyRate,
        discAmt, origRate, discLabel, dateStr, timeStr, billBox,
      })),
    };

    // SMS to the DJ. Short, no HTML, links to the booking-requests page. The
    // booker's NAME is left out (irrelevant in the text). The headline keys on
    // DJ type: a mobile DJ's request is identified by its DATE + event type
    // ("New booking request for Thursday, December 17, 2026 · Sweet 16"); a
    // club/bar DJ's by the VENUE ("New booking request for The Grand Ballroom").
    // Mobile bookings carry an event_type; club/bar bookings don't.
    if (body.djUserId) {
      const isMobileReq = !!eventType;
      let smsLines: string;
      if (isMobileReq) {
        // Mobile: headline names the date + event type, then just the time.
        smsLines = [
          `New booking request for ${dateStr}${eventType ? ` · ${eventTypeLabel(eventType)}` : ''}.`,
          timeStr !== '—' ? timeStr : null,
          `View: ${SITE_URL}/booking-requests`,
        ].filter(Boolean).join('\n');
      } else {
        // Club/bar: labelled lines, with an abbreviated date (e.g. "Thu, Dec 31").
        const shortDate = eventDate
          ? new Date(`${eventDate}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' })
          : '';
        const timeLine = [shortDate, timeStr !== '—' ? timeStr : ''].filter(Boolean).join(' · ');
        smsLines = [
          'New booking request',
          venueName ? `Venue: ${venueName.trim()}` : null,
          timeLine ? `Time: ${timeLine}` : null,
          `View: ${SITE_URL}/booking-requests`,
        ].filter(Boolean).join('\n');
      }
      smsPlan = {
        userId: body.djUserId as string,
        event: 'booking_request',
        body: withSmsFooter(smsLines),
      };
    }
    if (body.djUserId) {
      emailGate = { userId: body.djUserId as string, event: 'booking_request' };
    }

  // ── 5b. BOOKING REQUEST CONFIRMATION (sent to BOOKER) ─────────────
  // Mirror of booking_request but addressed to the booker — confirms
  // their submission landed and gives them a record of what they sent.
  // Same info card layout for visual consistency.
  } else if (type === 'booking_request_confirmation') {
    // The confirmation always goes back to the booker who just submitted — i.e.
    // the authenticated caller. Bind to their own account email, never a body
    // address. (This branch carries no bookingId.) Internal callers fall back to
    // the supplied requesterUserId.
    const confSelfId = authUser?.id || (body.requesterUserId as string | undefined);
    const requesterEmail = confSelfId ? await resolveUserEmail(confSelfId) : null;
    if (!requesterEmail) {
      return NextResponse.json(
        { error: 'Could not resolve requester email for booking_request_confirmation' },
        { status: 400 }
      );
    }
    const djName = body.djName as string | undefined;
    const requesterName = body.requesterName as string | undefined;
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const venueAddress = body.venueAddress as string | undefined;
    const startTime = body.startTime as string | undefined;
    const endTime = body.endTime as string | undefined;
    const eventType = body.eventType as string | undefined;
    const packageTitle = body.packageTitle as string | undefined;
    // Mobile-only: HTML package details + wedding cocktail-hour context.
    const packageDetails = body.packageDetails as string | undefined;
    const isWedding = body.isWedding === true;
    const cocktailNeeded = body.cocktailNeeded === true;
    const cocktailStart = body.cocktailStart as string | undefined;
    const cocktailSameRoom = body.cocktailSameRoom === true;
    const ceremonyNeeded = body.ceremonyNeeded === true;
    const ceremonyStart = body.ceremonyStart as string | undefined;
    const ceremonySameRoom = body.ceremonySameRoom === true;
    const setupHours = (body.setupHours as string | null | undefined) ?? null;
    const setType = body.setType as string | undefined;
    const venueType = body.venueType as string | undefined;
    const equipment = body.equipment as string | undefined;
    // Rate fields — mirror the DJ-side request email so the booker keeps
    // a record of the price they requested at.
    const offerAmount = body.offerAmount as number | string | undefined;
    const quotedRate = body.quotedRate as number | string | undefined;
    const confCurrency = (body.offerCurrency as string | undefined)
      || (body.currency as string | undefined) || 'USD';
    const confTotalHours = body.totalHours as number | string | undefined;
    const confHourlyRate = body.hourlyRate as number | string | undefined;
    const confDiscAmt = body.discountAmount != null ? Number(body.discountAmount) : 0;
    const confOrigRate = body.originalRate != null ? Number(body.originalRate) : null;
    const confDiscLabel = (body.discountLabel as string) || 'Discount';
    const dateStr = fmtDate(eventDate);
    // Build the price breakdown from the booking row with the SAME helper the DJ
    // email uses, so the host's confirmation shows an identical breakdown. Only
    // possible when the client passes the new booking's id (it does, right after
    // creating it); otherwise the builder falls back to the passed-in fields.
    const confBillBox = typeof body.bookingId === 'string'
      ? await billBreakdownForBooking(body.bookingId, confCurrency)
      : undefined;
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [requesterEmail],
      subject: `Booking request sent to ${djName || 'your DJ'} – ${dateStr}`,
      html: emailTemplate(buildBookingRequestConfirmationBody({
        billBoxOverride: confBillBox,
        djName, requesterName, eventType,
        eventDetails: body.eventDetails as string | undefined,
        packageTitle, packageDetails,
        eventDate, startTime, endTime, venueName, venueAddress,
        isWedding, cocktailNeeded, cocktailStart, cocktailSameRoom,
        ceremonyNeeded, ceremonyStart, ceremonySameRoom, setupHours,
        setType, venueType, equipment,
        equipNoneDetail: body.equipNoneDetail as string | undefined,
        offerAmount, quotedRate, confCurrency, confTotalHours, confHourlyRate,
        confDiscAmt, confOrigRate, confDiscLabel,
        cocktailPrice: body.cocktailPrice,
        ceremonyPrice: body.ceremonyPrice,
        addons: body.addons,
        taxPct: body.taxPct,
        taxAmount: body.taxAmount,
        totalWithTax: body.totalWithTax,
        depositPct: body.depositPct,
        depositAmount: body.depositAmount,
      })),
    };

  // ── BOOKING CANCELLED (booker cancelled a pending request) ────────
  // Fired when a booker cancels their own booking request before the DJ
  // has responded. Emails BOTH parties — the DJ (so they know the date
  // is freed up) and the booker (a confirmation copy). The route looks
  // up the booking + both parties server-side from just the bookingId.
  //
  // Required fields: bookingId, cancelledByName.
  } else if (type === 'booking_cancelled') {
    const bookingId = body.bookingId as string | undefined;
    const cancelledByName = (body.cancelledByName as string | undefined) || 'The booker';
    if (!bookingId) {
      return NextResponse.json(
        { error: 'booking_cancelled requires bookingId' },
        { status: 400 },
      );
    }

    const { createAdminClient } = await import('@/lib/supabase/admin');
    const admin = createAdminClient();
    const { data: booking } = await admin
      .from('bookings')
      .select('id, dj_id, requester_id, event_date, start_time, end_time, venue_name, venue_address, booking_type, event_type, package_title, set_type, venue_type')
      .eq('id', bookingId)
      .maybeSingle<{
        id: string;
        dj_id: string | null;
        requester_id: string | null;
        event_date: string | null;
        start_time: string | null;
        end_time: string | null;
        venue_name: string | null;
        venue_address: string | null;
        booking_type: string | null;
        event_type: string | null;
        package_title: string | null;
        set_type: string | null;
        venue_type: string | null;
      }>();
    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }

    // Resolve both parties' emails + names.
    const djId = booking.dj_id;
    const requesterId = booking.requester_id;
    const djEmail = djId ? await resolveUserEmail(djId) : null;
    const requesterEmail = requesterId ? await resolveUserEmail(requesterId) : null;
    let djName = 'the DJ';
    let requesterName = 'the booker';
    if (djId) {
      const { data: p } = await admin
        .from('users').select('name').eq('id', djId)
        .maybeSingle<{ name: string | null }>();
      if (p?.name) djName = p.name;
    }
    if (requesterId) {
      const { data: p } = await admin
        .from('users').select('name').eq('id', requesterId)
        .maybeSingle<{ name: string | null }>();
      if (p?.name) requesterName = p.name;
    }

    // Shared booking-info card — club vs mobile picks the right helper,
    // same as the request emails so the cancelled booking is recognisable.
    const isMobile = booking.booking_type !== 'club';
    const infoCard = isMobile
      ? mobileBookingRequestBox({
          eventTypeText: eventTypeLabel(booking.event_type),
          date: booking.event_date,
          startTime: booking.start_time,
          endTime: booking.end_time,
          venueName: booking.venue_name || undefined,
          venueAddress: booking.venue_address || undefined,
          packageTitle: booking.package_title || undefined,
        })
      : bookingInfoBox({
          setTypeText: setTypeLabel(booking.set_type),
          date: booking.event_date,
          timeRange: fmtTimeRange(booking.start_time, booking.end_time),
          venueTypeText: venueTypeLabel(booking.venue_type),
          venueName: booking.venue_name || undefined,
          venueAddress: booking.venue_address || undefined,
        });

    const dateStr = fmtDate(booking.event_date);
    const subject = `Booking request cancelled by ${cancelledByName} – ${dateStr}`;

    // Build a recipient-specific email body. "you" wording differs per side.
    const refLine = `<p style="margin:18px 0 0;color:#bbb;font-size:11px;text-align:right;">Reference: ${escHtml(referenceCode(bookingId, 'other'))}</p>`;
    const buildHtml = (intro: string): string => emailTemplate(buildBookingCancelledBody(intro, infoCard) + refLine);

    // Send to the DJ.
    if (djEmail) {
      try {
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [djEmail],
          subject,
          html: buildHtml(
            `Hi ${escHtml(djName)}, <strong>${escHtml(cancelledByName)}</strong> has cancelled their booking request. The date is no longer being held — no action is needed.`,
          ),
        });
      } catch (e) {
        console.error('booking_cancelled DJ email failed:', e);
      }
    }
    // Send the confirmation copy to the booker.
    if (requesterEmail) {
      try {
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [requesterEmail],
          subject,
          html: buildHtml(
            `Hi ${escHtml((requesterName || '').trim().split(' ')[0])}, your booking request with <strong>${escHtml(djName)}</strong> has been cancelled. If this was a mistake, you can send a new request anytime.`,
          ),
        });
      } catch (e) {
        console.error('booking_cancelled booker email failed:', e);
      }
    }

    return NextResponse.json({ ok: true });

  // ── CANCELLATION REQUEST FLOW ─────────────────────────────────────
  // Three types, one shared body: requested / accepted / declined. A booking
  // belongs to two people, so all three email BOTH of them — the person who
  // acted gets a receipt, the other gets the news.
  //
  // Two rules the copy obeys:
  //   1. The contract sentence appears ONLY when a contract actually exists.
  //      Warning someone that a cancellation "doesn't void your contract" when
  //      there is no contract is noise that reads like a threat.
  //   2. The "call them" line appears ONLY when we hold a phone number. A
  //      prompt to ring somebody with no number attached is worse than silence.
  //
  // Required fields: bookingId, plus requestedBy ('dj'|'host') on
  // cancel_requested and respondedBy on the other two.
  } else if (
    type === 'cancel_requested' ||
    type === 'cancel_accepted' ||
    type === 'cancel_declined'
  ) {
    const bookingId = body.bookingId as string | undefined;
    if (!bookingId) {
      return NextResponse.json({ error: `${type} requires bookingId` }, { status: 400 });
    }

    const { createAdminClient } = await import('@/lib/supabase/admin');
    const admin = createAdminClient();
    const { data: booking } = await admin
      .from('bookings')
      .select('id, dj_id, requester_id, requester_name, host_email, phone, event_date, start_time, end_time, venue_name, venue_address, booking_type, event_type, package_title, set_type, venue_type, contract_status, cancel_requested_by, cancel_reason, cancel_token')
      .eq('id', bookingId)
      .maybeSingle<{
        id: string;
        dj_id: string | null;
        requester_id: string | null;
        requester_name: string | null;
        host_email: string | null;
        phone: string | null;
        event_date: string | null;
        start_time: string | null;
        end_time: string | null;
        venue_name: string | null;
        venue_address: string | null;
        booking_type: string | null;
        event_type: string | null;
        package_title: string | null;
        set_type: string | null;
        venue_type: string | null;
        contract_status: string | null;
        cancel_requested_by: string | null;
        cancel_reason: string | null;
        cancel_token: string | null;
      }>();
    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }

    // ── Both parties: name, email, phone ────────────────────────────
    let djName = 'the DJ';
    let djPhone: string | null = null;
    if (booking.dj_id) {
      const { data: p } = await admin
        .from('users').select('name, phone').eq('id', booking.dj_id)
        .maybeSingle<{ name: string | null; phone: string | null }>();
      if (p?.name) djName = p.name;
      if (p?.phone) djPhone = p.phone;
    }
    const djEmail = booking.dj_id ? await resolveUserEmail(booking.dj_id) : null;

    let hostName = booking.requester_name || 'the host';
    if (!booking.requester_name && booking.requester_id) {
      const { data: p } = await admin
        .from('users').select('name').eq('id', booking.requester_id)
        .maybeSingle<{ name: string | null }>();
      if (p?.name) hostName = p.name;
    }
    // A host may be a registered user OR just an email on the row (manual /
    // guest bookings). Prefer the account, fall back to the address we have.
    const hostEmail = (booking.requester_id ? await resolveUserEmail(booking.requester_id) : null)
      || booking.host_email
      || null;
    const hostPhone = booking.phone || null;

    // ── The two conditional lines ───────────────────────────────────
    // A contract that was cancelled or voided is not a contract.
    const cs = booking.contract_status;
    const hasContract = !!cs && cs !== 'cancelled' && cs !== 'voided';
    const contractLine = hasContract
      ? `<div style="background:#fff7e6;border:1px solid #f0d9a8;border-radius:8px;padding:12px 16px;margin:0 0 20px;">
           <p style="margin:0;color:#7a5a13;font-size:14px;">There is a contract on this booking. A cancellation request does <strong>not</strong> void it — the terms you agreed to still stand.</p>
         </div>`
      : '';
    // Only offered when we actually have a number to offer.
    const contactLine = (name: string, phone: string | null): string =>
      phone
        ? `<p style="color:#666;margin:0 0 20px;">If you're unsure why, speak to <strong>${escHtml(name)}</strong> directly: <a href="tel:${escHtml(phone.replace(/[^\d+]/g, ''))}" style="color:#0a7;font-weight:700;">${escHtml(phone)}</a></p>`
        : '';

    const isMobile = booking.booking_type !== 'club';
    const infoCard = isMobile
      ? mobileBookingRequestBox({
          eventTypeText: eventTypeLabel(booking.event_type),
          date: booking.event_date,
          startTime: booking.start_time,
          endTime: booking.end_time,
          venueName: booking.venue_name || undefined,
          venueAddress: booking.venue_address || undefined,
          packageTitle: booking.package_title || undefined,
        })
      : bookingInfoBox({
          setTypeText: setTypeLabel(booking.set_type),
          date: booking.event_date,
          timeRange: fmtTimeRange(booking.start_time, booking.end_time),
          venueTypeText: venueTypeLabel(booking.venue_type),
          venueName: booking.venue_name || undefined,
          venueAddress: booking.venue_address || undefined,
        });

    const dateStr = fmtDate(booking.event_date);
    const reason = booking.cancel_reason;
    const reasonBlock = reason
      ? `<div style="background:#f8f8f8;border:1px solid #e0e0e0;border-radius:8px;padding:12px 16px;margin:0 0 20px;">
           <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#888;">Reason given</p>
           <p style="margin:0;color:#1a1a2e;font-size:14px;white-space:pre-wrap;">${escHtml(reason)}</p>
         </div>`
      : '';

    // A note the DJ added when answering the host's cancellation request —
    // shown on the accepted/declined emails.
    const responseNote = typeof body.responseNote === 'string' && body.responseNote.trim()
      ? body.responseNote.trim()
      : null;
    const noteBlock = responseNote
      ? `<div style="background:#f8f8f8;border:1px solid #e0e0e0;border-radius:8px;padding:12px 16px;margin:0 0 20px;">
           <p style="margin:0 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#888;">Note from ${escHtml(djName)}</p>
           <p style="margin:0;color:#1a1a2e;font-size:14px;white-space:pre-wrap;">${escHtml(responseNote)}</p>
         </div>`
      : '';

    const send = async (to: string | null, subject: string, inner: string) => {
      if (!to) return;
      try {
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [to],
          subject,
          html: emailTemplate(inner),
        });
      } catch (e) {
        console.error(`${type} email failed:`, e);
      }
    };

    const h2 = (text: string) =>
      `<h2 style="font-family:'Bebas Neue',sans-serif;font-size:2rem;color:#1a1a2e;margin-bottom:8px;">${text}</h2>`;

    // ── REQUESTED ───────────────────────────────────────────────────
    if (type === 'cancel_requested') {
      const requestedBy = (body.requestedBy as string) || booking.cancel_requested_by || 'host';
      const askerIsDj = requestedBy === 'dj';
      const askerName = askerIsDj ? djName : hostName;
      const subject = `Cancellation requested – ${dateStr}`;

      // The responder is whoever did NOT ask. Only they get the action link.
      const cancelUrl = booking.cancel_token ? `${SITE_URL}/cancel/${booking.cancel_token}` : null;

      // To the responder — the one who has to decide.
      const responderInner = `
        ${h2('Cancellation Requested')}
        <p style="color:#666;margin-bottom:8px;">
          <strong>${escHtml(askerName)}</strong> has asked to cancel this booking.
          It is still on until you answer.
        </p>
        ${infoCard}
        ${reasonBlock}
        ${reason ? '' : contactLine(askerName, askerIsDj ? djPhone : hostPhone)}
        ${contractLine}
        ${cancelUrl ? ctaButton(cancelUrl, 'Accept or Decline') : ''}
      `;
      // To the asker — a receipt.
      const askerInner = `
        ${h2('Cancellation Requested')}
        <p style="color:#666;margin-bottom:8px;">
          Your request to cancel this booking has been sent to
          <strong>${escHtml(askerIsDj ? hostName : djName)}</strong>.
          The booking stays on until they respond.
        </p>
        ${infoCard}
        ${reasonBlock}
        ${contractLine}
      `;

      if (askerIsDj) {
        await send(hostEmail, subject, responderInner);
        await send(djEmail, subject, askerInner);
      } else {
        await send(djEmail, subject, responderInner);
        await send(hostEmail, subject, askerInner);
      }
      return NextResponse.json({ ok: true });
    }

    // ── ACCEPTED ────────────────────────────────────────────────────
    if (type === 'cancel_accepted') {
      const subject = `Booking cancelled – ${dateStr}`;
      const inner = (who: string) => `
        ${h2('Booking Cancelled')}
        <p style="color:#666;margin-bottom:8px;">
          The cancellation request was accepted, and this booking is now cancelled.
          ${escHtml(who)} has been notified.
        </p>
        ${infoCard}
        ${noteBlock}
        ${contractLine}
        <p style="margin:18px 0 0;color:#bbb;font-size:11px;text-align:right;">Reference: ${escHtml(referenceCode(bookingId, 'other'))}</p>
      `;
      await send(djEmail, subject, inner(hostName));
      await send(hostEmail, subject, inner(djName));
      return NextResponse.json({ ok: true });
    }

    // ── DECLINED ────────────────────────────────────────────────────
    // The booking survives, and the two of them now need to talk. This is the
    // one place the contact line matters most, so each side gets the OTHER
    // side's number — when we have it.
    const subject = `Cancellation declined – ${dateStr}`;
    const declinedInner = (otherName: string, otherPhone: string | null) => `
      ${h2('Cancellation Declined')}
      <p style="color:#666;margin-bottom:8px;">
        The cancellation request was declined, so this booking still stands.
      </p>
      ${infoCard}
      ${noteBlock}
      <p style="color:#666;margin:0 0 8px;">
        If this needs sorting out, the next step is a conversation — not the app.
      </p>
      ${contactLine(otherName, otherPhone)}
      ${contractLine}
    `;
    await send(djEmail, subject, declinedInner(hostName, hostPhone));
    await send(hostEmail, subject, declinedInner(djName, djPhone));
    return NextResponse.json({ ok: true });

  // ── OFFER SENT (DJ sent a price on a mobile quote-mode booking) ───
  // Fired when the DJ submits their offer via the QuoteModal. Emails
  // BOTH parties: the booker gets the offer so they can approve/decline,
  // and the DJ gets a copy reiterating the details they sent. The route
  // looks up the booking + both parties server-side from the bookingId.
  //
  // Required fields: bookingId.
  } else if (type === 'offer_sent') {
    const bookingId = body.bookingId as string | undefined;
    if (!bookingId) {
      return NextResponse.json(
        { error: 'offer_sent requires bookingId' },
        { status: 400 },
      );
    }

    const { createAdminClient } = await import('@/lib/supabase/admin');
    const admin = createAdminClient();
    const { data: booking } = await admin
      .from('bookings')
      .select('id, dj_id, requester_id, event_date, start_time, end_time, venue_name, venue_address, event_type, package_title, package_details, addons, quoted_rate, counter_rate, overtime_rate, counter_message, currency, cocktail_needed, cocktail_included, cocktail_price, ceremony_needed, ceremony_included, ceremony_price, offer_discount_pct, offer_discount_amount, tax_pct, tax_amount, total_with_tax, deposit_pct, deposit_amount')
      .eq('id', bookingId)
      .maybeSingle<{
        id: string;
        dj_id: string | null;
        requester_id: string | null;
        event_date: string | null;
        start_time: string | null;
        end_time: string | null;
        venue_name: string | null;
        venue_address: string | null;
        event_type: string | null;
        package_title: string | null;
        package_details: string | null;
        addons: unknown;
        quoted_rate: number | null;
        counter_rate: number | null;
        overtime_rate: number | null;
        counter_message: string | null;
        currency: string | null;
        cocktail_needed: boolean | null;
        cocktail_included: boolean | null;
        cocktail_price: number | null;
        ceremony_needed: boolean | null;
        ceremony_included: boolean | null;
        ceremony_price: number | null;
        offer_discount_pct: number | null;
        offer_discount_amount: number | null;
        tax_pct: number | null;
        tax_amount: number | null;
        total_with_tax: number | null;
        deposit_pct: number | null;
        deposit_amount: number | null;
      }>();
    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }

    // Resolve both parties' emails + names.
    const djId = booking.dj_id;
    const requesterId = booking.requester_id;
    const djEmail = djId ? await resolveUserEmail(djId) : null;
    const requesterEmail = requesterId ? await resolveUserEmail(requesterId) : null;
    let djName = 'the DJ';
    let requesterName = 'the booker';
    if (djId) {
      const { data: p } = await admin
        .from('users').select('name').eq('id', djId)
        .maybeSingle<{ name: string | null }>();
      if (p?.name) djName = p.name;
    }
    if (requesterId) {
      const { data: p } = await admin
        .from('users').select('name').eq('id', requesterId)
        .maybeSingle<{ name: string | null }>();
      if (p?.name) requesterName = p.name;
    }

    const currency = booking.currency || 'USD';
    const sym = currencySymbol(currency);
    const dateStr = fmtDate(booking.event_date);
    const rateValue = booking.quoted_rate != null
      ? `${sym}${Number(booking.quoted_rate).toLocaleString()} ${currency}`
      : '—';
    // Overtime now has its own column. Fall back to the legacy overloaded
    // counter_rate for mobile quote bookings not yet backfilled.
    const overtimeVal = booking.overtime_rate ?? booking.counter_rate;
    const overtimeLine = overtimeVal != null
      ? `<p style="margin:8px 0 0;color:#666;font-size:13px;"><strong style="color:#1a1a2e;">Hourly Overtime Rate:</strong> ${sym}${Number(overtimeVal).toLocaleString()} ${currency}/hr</p>`
      : '';
    const messageLine = booking.counter_message
      ? `<p style="margin:8px 0 0;color:#666;font-size:13px;line-height:1.6;white-space:pre-wrap;"><strong style="color:#1a1a2e;">Message:</strong><br>${escHtml(booking.counter_message)}</p>`
      : '';

    // Full bill breakdown — base price + add-ons, sales tax, total, deposit,
    // and the balance due on the event day. Renders nothing when there are no
    // extras (no add-ons / tax / deposit), so a flat-price booking isn't given
    // a redundant one-line "breakdown".
    // Chosen add-ons — itemized in the PRICE box (Package price + each add-on
    // with its price) and listed under the package in the package box.
    const offerAddons = parseBookingAddons(booking.addons);

    const billBox = billBreakdownBox({
      quotedRate: booking.quoted_rate,
      packageTitle: booking.package_title,
      addons: offerAddons,
      cocktailPrice: booking.cocktail_price,
      ceremonyPrice: booking.ceremony_price,
      taxPct: booking.tax_pct,
      taxAmount: booking.tax_amount,
      totalWithTax: booking.total_with_tax,
      depositPct: booking.deposit_pct,
      depositAmount: booking.deposit_amount,
      bundledCocktail: !!booking.cocktail_needed,
      bundledCeremony: !!booking.ceremony_needed,
      discountPct: booking.offer_discount_pct,
      discountAmount: booking.offer_discount_amount,
    }, sym, currency);

    const infoCard = mobileBookingRequestBox({
      eventTypeText: eventTypeLabel(booking.event_type),
      date: booking.event_date,
      startTime: booking.start_time,
      endTime: booking.end_time,
      venueName: booking.venue_name || undefined,
      venueAddress: booking.venue_address || undefined,
      packageTitle: booking.package_title || undefined,
      packageDetails: booking.package_details || undefined,
      addons: offerAddons,
      rateLabel: 'Offer',
      rateValue,
    });
    // Extra detail rows below the card — overtime rate + any message. (Cocktail
    // and ceremony now live in the bill breakdown above.)
    const extraRows = (overtimeLine || messageLine)
      ? `<div style="background:#f8f8f8;border:1px solid #e0e0e0;border-radius:8px;padding:16px 20px;margin:20px 0 28px;">${overtimeLine}${messageLine}</div>`
      : '';

    const subject = `Offer sent for your event – ${dateStr}`;

    // Booker-side action buttons deep-link into the booking-requests page,
    // which runs each action through its in-app confirm dialog (so nothing
    // changes from an email click alone). The DJ copy keeps a single view
    // button — they sent the offer, they don't approve/decline it.
    const approveUrl = `${SITE_URL}/booking-requests?action=approve&booking=${booking.id}`;
    const declineUrl = `${SITE_URL}/booking-requests?action=decline&booking=${booking.id}`;
    const viewUrl = `${SITE_URL}/booking-requests`;
    const bookerButtons = offerButtons(approveUrl, declineUrl, viewUrl);
    const djButton = ctaButton(viewUrl, 'View Booking Requests');

    const buildHtml = (intro: string, cta: string): string => emailTemplate(buildOfferSentBody(intro, cta, infoCard, billBox, extraRows));

    // To the booker — they need this to decide.
    if (requesterEmail) {
      try {
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [requesterEmail],
          subject: `Offer received from ${djName} – ${dateStr}`,
          html: buildHtml(
            `Hi ${escHtml((requesterName || '').trim().split(' ')[0])}, <strong>${escHtml(djName)}</strong> has sent you an offer for your event. Review the details below, then approve or decline.`,
            bookerButtons,
          ),
        });
      } catch (e) {
        console.error('offer_sent booker email failed:', e);
      }
    }
    // To the DJ — a copy reiterating what they sent.
    if (djEmail) {
      try {
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [djEmail],
          subject,
          html: buildHtml(
            `Hi ${escHtml(djName)}, your offer has been sent to <strong>${escHtml(requesterName)}</strong>. Here's a copy of what you sent — you'll be notified when they respond.`,
            djButton,
          ),
        });
      } catch (e) {
        console.error('offer_sent DJ email failed:', e);
      }
    }

    // Per-booking host SMS — the DJ sent an offer to review. This branch
    // returns inline (doesn't reach the shared SMS tail), so fire it here.
    notifyBookingSms(bookingId, 'offer').catch(() => {});

    return NextResponse.json({ ok: true });

  } else if (type === 'booking_status') {
    // Status (accepted/denied/countered) is sent by the DJ to the host of THIS
    // booking — resolve the host from the row, never a body address.
    const bsParties = await loadBookingParties(body.bookingId);
    const requesterEmail = bsParties ? recipientForParty(bsParties, 'host') : null;
    if (!requesterEmail) {
      return NextResponse.json(
        { error: 'Could not resolve requester email for booking_status' },
        { status: 400 }
      );
    }
    const requesterName = body.requesterName as string | undefined;
    const djName = body.djName as string | undefined;
    const status = (body.status as string | undefined) || 'updated';
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const dateStr = fmtDate(eventDate);
    // Declined bookings DON'T show the price breakdown — instead, the DJ's
    // optional decline reason (if any). Any other status keeps the breakdown.
    const isDenied = status === 'denied';
    const declineReason = typeof body.declineReason === 'string' ? (body.declineReason as string).trim() : '';
    const reasonBox = declineReason
      ? `<div style="background:#fff5f5;border:1px solid #ffd5d5;border-radius:8px;padding:16px 20px;margin-bottom:24px;"><p style="margin:0 0 6px;color:#b42318;font-size:12px;letter-spacing:.04em;text-transform:uppercase;font-weight:700;">Note from ${escHtml(djName || 'the DJ')}</p><p style="margin:0;color:#333;font-size:14px;line-height:1.5;white-space:pre-line;">${escHtml(declineReason)}</p></div>`
      : '';
    const billBox = isDenied ? reasonBox : await billBreakdownForBooking(body.bookingId as string | undefined, 'USD');
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [requesterEmail],
      subject: `Your booking with ${djName || 'the DJ'} was ${statusLabel(status)}`,
      html: emailTemplate(buildBookingStatusBody({ requesterName, djName, status, dateStr, venueName, billBox })),
    };

    if (body.requesterUserId) {
      const smsLines = [
        `Your booking with ${djName || 'the DJ'} was ${statusLabel(status)}.`,
        `${dateStr}${venueName ? ` · ${venueName}` : ''}`,
        `View: ${SITE_URL}/booking-requests`,
      ].join('\n');
      smsPlan = {
        userId: body.requesterUserId as string,
        event: 'booking_status',
        body: withSmsFooter(smsLines),
      };
    }
    if (body.requesterUserId) {
      emailGate = { userId: body.requesterUserId as string, event: 'booking_status' };
    }

  // ── 7. MOB BOOKING STATUS (DJ approved/denied a MOBILE booking) ───
  } else if (type === 'mob_booking_status') {
    // Mobile-booking status — same as booking_status: DJ → host of this booking,
    // recipient resolved from the row.
    const bsParties = await loadBookingParties(body.bookingId);
    const requesterEmail = bsParties ? recipientForParty(bsParties, 'host') : null;
    if (!requesterEmail) {
      return NextResponse.json(
        { error: 'Could not resolve requester email for mob_booking_status' },
        { status: 400 }
      );
    }
    const requesterName = body.requesterName as string | undefined;
    const djName = body.djName as string | undefined;
    const status = (body.status as string | undefined) || 'updated';
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const dateStr = fmtDate(eventDate);
    // Declined bookings DON'T show the price breakdown — instead, the DJ's
    // optional decline reason (if any). Any other status keeps the breakdown.
    const isDenied = status === 'denied';
    const declineReason = typeof body.declineReason === 'string' ? (body.declineReason as string).trim() : '';
    const reasonBox = declineReason
      ? `<div style="background:#fff5f5;border:1px solid #ffd5d5;border-radius:8px;padding:16px 20px;margin-bottom:24px;"><p style="margin:0 0 6px;color:#b42318;font-size:12px;letter-spacing:.04em;text-transform:uppercase;font-weight:700;">Note from ${escHtml(djName || 'the DJ')}</p><p style="margin:0;color:#333;font-size:14px;line-height:1.5;white-space:pre-line;">${escHtml(declineReason)}</p></div>`
      : '';
    const billBox = isDenied ? reasonBox : await billBreakdownForBooking(body.bookingId as string | undefined, 'USD');
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [requesterEmail],
      subject: `Your booking with ${djName || 'the DJ'} was ${statusLabel(status)}`,
      html: emailTemplate(buildMobBookingStatusBody({ requesterName, djName, status, dateStr, venueName, billBox })),
    };

    if (body.requesterUserId) {
      const smsLines = [
        `Your booking with ${djName || 'the DJ'} was ${statusLabel(status)}.`,
        `${dateStr}${venueName ? ` · ${venueName}` : ''}`,
        `View: ${SITE_URL}/booking-requests`,
      ].join('\n');
      smsPlan = {
        userId: body.requesterUserId as string,
        event: 'booking_status',
        body: withSmsFooter(smsLines),
      };
    }
    if (body.requesterUserId) {
      emailGate = { userId: body.requesterUserId as string, event: 'booking_status' };
    }

  // ── 8. BOOKING COUNTER (one side counter-offered the other) ───────
  } else if (type === 'booking_counter') {
    // A counter goes to the OTHER party of this booking. fromRole only selects
    // which of the booking's two real parties receives it — it can never name an
    // outside address, because the recipient is resolved from the row.
    const bcParties = await loadBookingParties(body.bookingId);
    const bcRole: 'dj' | 'host' = (body.fromRole as string | undefined) === 'dj' ? 'host' : 'dj';
    const recipientEmail = bcParties ? recipientForParty(bcParties, bcRole) : null;
    if (!recipientEmail) {
      return NextResponse.json(
        { error: 'Could not resolve recipient email for booking_counter' },
        { status: 400 }
      );
    }
    const recipientName = body.recipientName as string | undefined;
    const fromRole = body.fromRole as string | undefined;
    // Sender name: trust the client's value, but when it's missing fall back to
    // the real name from the booking row so the email reads "DJ <name>" / the
    // host's name instead of the generic "the other party".
    let senderName = body.senderName as string | undefined;
    if ((!senderName || !senderName.trim()) && typeof body.bookingId === 'string') {
      try {
        const { data: sRow } = await createAdminClient()
          .from('bookings')
          .select('dj_id, requester_id, requester_name')
          .eq('id', body.bookingId)
          .maybeSingle<{ dj_id: string | null; requester_id: string | null; requester_name: string | null }>();
        if (sRow) {
          if (fromRole === 'dj' && sRow.dj_id) {
            const { data: djU } = await createAdminClient()
              .from('users').select('name').eq('id', sRow.dj_id)
              .maybeSingle<{ name: string | null }>();
            senderName = djU?.name || undefined;
          } else {
            // Host countered — their booking-level name first, else their account.
            senderName = sRow.requester_name || undefined;
            if ((!senderName || !senderName.trim()) && sRow.requester_id) {
              const { data: hU } = await createAdminClient()
                .from('users').select('name').eq('id', sRow.requester_id)
                .maybeSingle<{ name: string | null }>();
              senderName = hU?.name || undefined;
            }
          }
        }
      } catch { /* non-fatal — falls back to the generic wording below */ }
    }
    // Only text when the DJ countered the host (recipient = host). A host's
    // own counter goes to the DJ, so texting the host would be wrong.
    if (fromRole === 'dj' && typeof body.bookingId === 'string') {
      bookingSmsPlan = { bookingId: body.bookingId, stage: 'offer' };
    }
    const counterRate = body.counterRate as number | undefined;
    const counterMessage = body.counterMessage as string | undefined;
    // Pull the authoritative package details (carrying the DJ's add/remove diff
    // markers if they edited the package) and the PREVIOUS standing amount —
    // the number this counter is responding to — so the email can box the
    // package with its changes and show the prior price struck through.
    let counterPackageHtml: string | null = null;
    let counterPrevRate: number | null = null;
    if (typeof body.bookingId === 'string') {
      const { data: bRow } = await createAdminClient()
        .from('bookings')
        .select('package_details, negotiation_log, offer_amount, quoted_rate')
        .eq('id', body.bookingId)
        .maybeSingle<{
          package_details: string | null;
          negotiation_log: { from: string; amount: number }[] | null;
          offer_amount: number | null;
          quoted_rate: number | null;
        }>();
      if (bRow) {
        counterPackageHtml = bRow.package_details || null;
        const log = Array.isArray(bRow.negotiation_log) ? bRow.negotiation_log : [];
        // The last log entry IS this counter; the one before it (else the host's
        // original ask) is the price being countered.
        counterPrevRate = log.length >= 2
          ? Number(log[log.length - 2].amount)
          : (bRow.offer_amount ?? bRow.quoted_rate ?? null);
      }
    }
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const venueAddress = body.venueAddress as string | undefined;
    const startTime = body.startTime as string | undefined;
    const endTime = body.endTime as string | undefined;
    const setType = body.setType as string | undefined;
    const venueType = body.venueType as string | undefined;
    const packageTitle = body.packageTitle as string | undefined;
    const currency = (body.currency as string | undefined) || 'USD';
    const dateStr = fmtDate(eventDate);
    const sym = currencySymbol(currency);
    // Subject — explicitly identifies the sender's role so the booker
    // sees "Counter from DJ <name>" and the DJ sees "Counter from Host
    // <name>". Falls back to the generic 'other party' wording if names
    // or role aren't available.
    const senderRoleLabel = fromRole === 'dj' ? 'DJ' : fromRole === 'booker' ? 'Host' : '';
    const senderSubjectName = senderName
      ? (senderRoleLabel ? `${senderRoleLabel} ${senderName}` : senderName)
      : (senderRoleLabel ? `the ${senderRoleLabel.toLowerCase()}` : 'the other party');
    // Sales tax on the counter, when the DJ requires it: the counter is a
    // pre-tax number, so break it down (offer + tax = total) from the counter
    // amount at the booking's stored tax %. Matches the counter card on-site.
    const billBox = await billBreakdownForBooking(body.bookingId as string | undefined, currency, counterRate);
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject: `Counter Offer from ${senderSubjectName} – ${dateStr}`,
      html: emailTemplate(buildBookingCounterBody({
        recipientName, senderName, setType, eventDate, startTime, endTime,
        packageTitle, venueType, venueName, venueAddress,
        counterRate, counterMessage, currency, sym, billBox,
        overtimeRate: (body.overtimeRate as number | null | undefined) ?? null,
        overtimeChange: (body.overtimeChange as 'added' | 'adjusted' | null | undefined) ?? null,
        packageDetailsHtml: counterPackageHtml,
        previousRate: counterPrevRate,
      })),
    };

  // ── 8b. QUOTE SENT (DJ has responded to a quote request with a price) ─
  // Sent to the booker when the DJ clicks "Send Quote" on a quote-mode
  // club booking. This is the FIRST quote on the booking — not a counter
  // — so it's framed as "Quote Received" rather than "Counter Offer".
  } else if (type === 'quote_sent') {
    // A quote is always DJ → host; resolve the host of this booking from the row.
    const qsParties = await loadBookingParties(body.bookingId);
    const recipientEmail = qsParties ? recipientForParty(qsParties, 'host') : null;
    if (!recipientEmail) {
      return NextResponse.json(
        { error: 'Could not resolve recipient email for quote_sent' },
        { status: 400 }
      );
    }
    const recipientName = body.recipientName as string | undefined;
    const djName = body.djName as string | undefined;
    // A quote is always DJ → host; text the host it's ready to review.
    if (typeof body.bookingId === 'string') {
      bookingSmsPlan = { bookingId: body.bookingId, stage: 'offer' };
    }
    const quotedRate = body.quotedRate as number | undefined;
    const quoteMessage = body.quoteMessage as string | undefined;
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const venueAddress = body.venueAddress as string | undefined;
    const startTime = body.startTime as string | undefined;
    const endTime = body.endTime as string | undefined;
    const setType = body.setType as string | undefined;
    const venueType = body.venueType as string | undefined;
    const currency = (body.currency as string | undefined) || 'USD';
    const dateStr = fmtDate(eventDate);
    const sym = currencySymbol(currency);
    const billBox = await billBreakdownForBooking(body.bookingId as string | undefined, currency);
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject: `Quote received from ${djName || 'your DJ'} – ${dateStr}`,
      html: emailTemplate(buildQuoteSentBody({
        recipientName, djName, setType, eventDate, startTime, endTime,
        venueType, venueName, venueAddress,
        quotedRate, quoteMessage, currency, sym, billBox,
      })),
    };

  // ── 8c. BOOKING APPROVED (sent to BOTH parties when booking is confirmed) ─
  // Fired from both djUpdateStatus(approve) and acceptCounter() in
  // BookingRequestsClient. The client makes TWO calls — one for booker,
  // one for DJ — each with the appropriate name in the recipient slot.
  // Carries the same info card the request email used, plus a green
  // "Booking Approved" header and the agreed price line.
  } else if (type === 'booking_approved') {
    // Fired twice on approval — once per party. recipientRole only selects which
    // of the booking's two real parties this copy is for; the address itself is
    // resolved from the row, so it can never be an outside inbox.
    const baParties = await loadBookingParties(body.bookingId);
    const baRole: 'dj' | 'host' = (body.recipientRole as string | undefined) === 'dj' ? 'dj' : 'host';
    const recipientEmail = baParties ? recipientForParty(baParties, baRole) : null;
    if (!recipientEmail) {
      return NextResponse.json(
        { error: 'Could not resolve recipient email for booking_approved' },
        { status: 400 }
      );
    }
    const recipientName = body.recipientName as string | undefined;
    const recipientRole = body.recipientRole as string | undefined; // 'dj' | 'booker'
    const otherPartyName = body.otherPartyName as string | undefined;
    const agreedPrice = body.agreedPrice as number | undefined;
    const overtimeRate = body.overtimeRate as number | undefined;
    const eventDate = body.eventDate as string | undefined;
    const venueName = body.venueName as string | undefined;
    const venueAddress = body.venueAddress as string | undefined;
    const startTime = body.startTime as string | undefined;
    const endTime = body.endTime as string | undefined;
    const setType = body.setType as string | undefined;
    const venueType = body.venueType as string | undefined;
    const eventType = body.eventType as string | undefined;
    const packageTitle = body.packageTitle as string | undefined;
    const currency = (body.currency as string | undefined) || 'USD';
    const dateStr = fmtDate(eventDate);
    const sym = currencySymbol(currency);
    const otherLabel = recipientRole === 'dj' ? 'Booker' : 'DJ';
    // Break the AGREED price down (agreed + tax = total) so the confirmation
    // shows the same total everywhere. Passing the agreed price makes tax
    // compute even on counter/offer bookings, whose stored quoted_rate /
    // total_with_tax snapshot is null.
    const billBox = await billBreakdownForBooking(
      body.bookingId as string | undefined,
      currency,
      agreedPrice != null ? Number(agreedPrice) : undefined,
    );
    const progressBox = await bookingProgressBox(body.bookingId as string | undefined);

    // Equipment note — when this booking has the venue providing all gear AND
    // the DJ listed specific equipment they need, surface it on the confirmation
    // so the venue/host is reminded of exactly what to supply.
    let baEquipNeeds = '';
    // Package description + chosen add-ons for the confirmation's Package box.
    let baPackageDetails = (body.packageDetails as string | undefined) || undefined;
    let baAddons: { title: string; price: number }[] = [];
    try {
      if (body.bookingId) {
        const adminC = createAdminClient();
        const { data: bRow } = await adminC
          .from('bookings')
          .select('equipment, dj_id, package_details, addons')
          .eq('id', body.bookingId as string)
          .maybeSingle();
        const br = bRow as { equipment?: string | null; dj_id?: string | null; package_details?: string | null; addons?: unknown } | null;
        if (br?.package_details && br.package_details.trim()) baPackageDetails = br.package_details;
        baAddons = parseBookingAddons(br?.addons);
        if (br?.equipment === 'venue_provides' && br.dj_id) {
          const { data: djRow } = await adminC
            .from('users')
            .select('booking_settings')
            .eq('id', br.dj_id)
            .maybeSingle();
          const bs = parseBookingSettings((djRow as { booking_settings?: unknown } | null)?.booking_settings);
          if (bs?.equip_none_detail && bs.equip_none_detail.trim()) baEquipNeeds = bs.equip_none_detail.trim();
        }
      }
    } catch { /* non-fatal — confirmation still sends without the note */ }

    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject: `Booking confirmed – ${dateStr}${(() => {
        // After the date: the mobile event type (e.g. "Corporate Event"), or the
        // club/bar venue name. Omitted when neither is known. (Host name removed.)
        const t = eventType ? eventTypeLabel(eventType) : (venueName ? venueName.trim() : '');
        return t ? ` · ${t}` : '';
      })()}`,
      html: emailTemplate(buildBookingApprovedBody({
        recipientName, otherPartyName, recipientRole,
        eventType,
        eventDetails: body.eventDetails as string | undefined,
        setType, venueType, venueName, venueAddress,
        startTime, endTime, packageTitle,
        packageDetails: baPackageDetails,
        addons: baAddons,
        agreedPrice, overtimeRate, currency, eventDate,
        equipNeedsText: baEquipNeeds || undefined,
        reference: typeof body.bookingId === 'string' && body.bookingId ? referenceCode(body.bookingId, 'other') : undefined,
        billBox, progressBox,
      })),
    };

    // Approval fires booking_approved to BOTH parties (DJ + booker), each
    // with their own recipientUserId. Text whichever party is being notified
    // here — gated by their own sms toggles inside sendSmsNotification. Uses
    // the booking_status event so it maps to the "approved/denied/countered"
    // sub-toggle. Without this, a host approving a DJ's offer sent the DJ an
    // email but no text even with the toggle on.
    if (body.recipientUserId) {
      const smsLines = [
        `Booking confirmed with ${otherPartyName || ('the ' + otherLabel.toLowerCase())}.`,
        `${dateStr}${venueName ? ` · ${venueName}` : ''}`,
        agreedPrice ? `Agreed: ${sym}${Number(agreedPrice).toLocaleString()} ${currency}` : null,
        `View: ${SITE_URL}/booking-requests`,
      ].filter(Boolean).join('\n');
      smsPlan = {
        userId: body.recipientUserId as string,
        event: 'booking_status',
        body: withSmsFooter(smsLines),
      };
    }
    if (body.recipientUserId) {
      emailGate = { userId: body.recipientUserId as string, event: 'booking_status' };
    }

  // ── 9. CONTACT US (admin gets a contact form submission) ──────────
  } else if (type === 'contact_us') {
    const senderName = body.name as string | undefined;
    const senderEmail = body.email as string | undefined;
    const subject = (body.subject as string | undefined) || '(no subject)';
    const message = (body.message as string | undefined) || '';
    emailPayload = {
      from: FROM,
      replyTo: senderEmail || REPLY_TO,
      to: [ADMIN_EMAIL],
      subject: `Contact form: ${subject}`,
      html: emailTemplate(buildContactUsBody({ senderName, senderEmail, subject, message })),
    };

  // ── 10. PROFILE CLAIMED (admin approved the claim) ────────────────
  } else if (type === 'profile_claimed') {
    const recipientEmail = await pickEmail(
      body.email as string | undefined,
      body.userId as string | undefined,
    );
    if (!recipientEmail) {
      return NextResponse.json(
        { error: 'Could not resolve recipient email for profile_claimed' },
        { status: 400 }
      );
    }
    const claimerName = body.claimerName as string | undefined;
    const profileName = body.profileName as string | undefined;
    const profileSlug = body.profileSlug as string | undefined;
    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject: `Your profile claim was approved`,
      html: emailTemplate(buildProfileClaimedBody({ claimerName, profileName, profileSlug })),
    };

  // ── 11. MANUAL BOOKING INVITE (DJ-added booking sent to host's email) ──
  // DJ creates a manual booking and chooses to notify the host. We email
  // the host with full booking details and a CTA to sign up + claim the
  // booking. The signup link carries the host's email (prefill) and the
  // booking id (to auto-link after signup completes — handled in the
  // signup flow, not here).
  } else if (type === 'manual_booking_invite') {
    // Recipient is the host email STORED ON THE BOOKING (set by the DJ when the
    // manual booking was created / last edited), not a body-supplied address —
    // so this branded invite can't be aimed at an arbitrary inbox.
    const mbiParties = await loadBookingParties(body.bookingId);
    const recipientEmail = mbiParties?.hostEmail || null;
    if (!recipientEmail || !recipientEmail.includes('@')) {
      return NextResponse.json(
        { error: 'No host email on this booking for manual_booking_invite' },
        { status: 400 }
      );
    }
    const djName = (body.djName as string | undefined) || 'Your DJ';
    const djType = body.djType as string | undefined; // 'club' | 'mobile'
    const bookingId = body.bookingId as string | undefined;
    const eventDate = body.eventDate as string | null | undefined;
    const startTime = body.startTime as string | null | undefined;
    const endTime = body.endTime as string | null | undefined;
    const venueName = body.venueName as string | null | undefined;
    const venueAddress = body.venueAddress as string | null | undefined;
    const venueType = body.venueType as string | null | undefined;
    const setType = body.setType as string | null | undefined;
    const eventType = body.eventType as string | null | undefined;
    const eventDetails = body.eventDetails as string | null | undefined;
    const packageTitle = body.packageTitle as string | null | undefined;
    const packageDetails = body.packageDetails as string | null | undefined;
    const rate = body.rate as number | null | undefined;
    const currency = (body.currency as string | undefined) || 'USD';
    const isResend = body.isResend === true;
    // Price breakdown (optional). Rate + sales tax = total, then the payment
    // schedule (deposit now, balance on the event day).
    const taxPct = Number(body.taxPct) || 0;
    const taxAmount = Number(body.taxAmount) || 0;
    // Chosen add-ons (mobile). The `rate` is the base only; each add-on's price
    // was folded into `total`, so list them under the rate or the add-on money
    // shows up as an unexplained gap between rate + tax and total.
    const invAddons = Array.isArray(body.addons)
      ? (body.addons as { title?: unknown; price?: unknown }[])
          .map((a) => ({ title: typeof a?.title === 'string' ? a.title.trim() : '', price: Number(a?.price) || 0 }))
          .filter((a) => a.title)
      : [];
    const total = body.total != null && Number.isFinite(Number(body.total)) ? Number(body.total) : null;
    const depositPct = Number(body.depositPct) || 0;
    const depositAmount = Number(body.depositAmount) || 0;
    const balanceDue = body.balanceDue != null && Number.isFinite(Number(body.balanceDue)) ? Number(body.balanceDue) : null;
    // Per-hour overtime rate (optional) — shown as its own line at the bottom
    // of the price box, below the payment schedule.
    const overtimeRate = body.overtimeRate != null && Number.isFinite(Number(body.overtimeRate)) && Number(body.overtimeRate) > 0
      ? Number(body.overtimeRate) : null;
    // Cocktail-hour / ceremony start times (weddings) for the details box.
    const cocktailNeeded = body.cocktailNeeded === true;
    const cocktailStart = body.cocktailStart as string | null | undefined;
    const ceremonyNeeded = body.ceremonyNeeded === true;
    const ceremonyStart = body.ceremonyStart as string | null | undefined;
    // Build the CTA. If the host's email already has an account, send them
    // to a dedicated claim landing page (which requires login + email match);
    // otherwise send them to signup with email prefilled + booking id stashed.
    const existingUserId = await resolveUserIdByEmail(recipientEmail);

    // Add a scannable tail to the subject: date first, then the venue — except
    // on a mobile booking, where the event type is more useful than the venue,
    // so swap it in there. Either way the date leads and the second piece trails.
    let subjDate = '';
    if (eventDate) {
      try { subjDate = new Date(`${eventDate}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
      catch { subjDate = eventDate; }
    }
    const subjSecond = djType === 'mobile'
      ? eventTypeLabel(eventType || undefined)
      : venueName;
    const subjTail = [subjDate || null, subjSecond || null].filter(Boolean).join(' · ');
    const subject = `${isResend ? 'Updated booking details' : 'Booking details'} from ${djName}${subjTail ? ` — ${subjTail}` : ''}`;

    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject,
      html: emailTemplate(buildManualBookingInviteBody({
        djName, djType, bookingId, eventDate, startTime, endTime,
        venueName, venueAddress, venueType, setType, eventType, eventDetails,
        packageTitle, packageDetails, rate, currency, isResend, addons: invAddons,
        taxPct, taxAmount, total, depositPct, depositAmount, balanceDue, overtimeRate,
        cocktailNeeded, cocktailStart, ceremonyNeeded, ceremonyStart,
        existingUserId, recipientEmail,
      })),
    };

  } else if (type === 'event_invite_from_host') {
    // Host/venue added a DJ to a manual event on /upcoming-events. Two cases:
    //   1. DJ already has an account → "You have a pending booking" + login CTA
    //   2. DJ NOT on system → "Create an account to claim this booking" + signup CTA
    // Recipient is the DJ email STORED ON THE BOOKING — dj_email for a DJ who
    // isn't registered yet, else the account email behind dj_id. Never a
    // body-supplied address, so the host can't aim this invite anywhere else.
    const eifParties = await loadBookingParties(body.bookingId);
    const recipientEmail = eifParties ? recipientForParty(eifParties, 'dj') : null;
    if (!recipientEmail || !recipientEmail.includes('@')) {
      return NextResponse.json(
        { error: 'No DJ email on this booking for event_invite_from_host' },
        { status: 400 },
      );
    }
    const hostName = (body.hostName as string | undefined) || 'A host';
    const djFound = body.djFound === true;
    const djType = body.djType as string | null | undefined; // 'club' | 'mobile' if known
    const bookingId = body.bookingId as string | undefined;
    const eventDate = body.eventDate as string | null | undefined;
    const startTime = body.startTime as string | null | undefined;
    const endTime = body.endTime as string | null | undefined;
    const eventType = body.eventType as string | undefined; // 'club' | 'mobile'
    const venueName = body.venueName as string | null | undefined;
    const venueAddress = body.venueAddress as string | null | undefined;
    const rate = body.rate as number | null | undefined;
    const currency = (body.currency as string | undefined) || 'USD';

    const subject = `New event from ${hostName}`;

    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject,
      html: emailTemplate(buildEventInviteFromHostBody({
        hostName, djFound, djType, bookingId, eventDate, startTime, endTime,
        eventType, venueName, venueAddress, rate, currency, recipientEmail,
      })),
    };

  } else if (type === 'booking_activity') {
    // Fired by the client whenever a user adds a note or uploads a flyer
    // on a booking that's shared with another party. Server figures out
    // the other party's email (the DJ if actor is the host, or vice versa)
    // and sends a short notification with a link to the booking.
    //
    // Required fields: bookingId, activity ('note' | 'flyer'). The ACTOR is
    // derived from the authenticated caller below — never from body.actorId,
    // which could otherwise name the other party and send mail "from" them.
    const bookingId = body.bookingId as string | undefined;
    const activity = body.activity as 'note' | 'flyer' | undefined;
    if (!bookingId || !activity) {
      return NextResponse.json(
        { error: 'booking_activity requires bookingId, activity' },
        { status: 400 },
      );
    }

    // Look up the booking (admin) to find both parties.
    const { createAdminClient } = await import('@/lib/supabase/admin');
    const admin = createAdminClient();
    const { data: booking } = await admin
      .from('bookings')
      .select('id, dj_id, requester_id, event_date, start_time, end_time, venue_name, venue_address, booking_type')
      .eq('id', bookingId)
      .maybeSingle<{
        id: string;
        dj_id: string | null;
        requester_id: string | null;
        event_date: string | null;
        start_time: string | null;
        end_time: string | null;
        venue_name: string | null;
        venue_address: string | null;
        booking_type: string | null;
      }>();
    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }
    // Only club/bar bookings have notes/flyers visible to both sides.
    if (booking.booking_type !== 'club') {
      return NextResponse.json({ ok: true, skipped: 'not club booking' });
    }

    // Derive the ACTOR from the authenticated caller mapped to a booking party —
    // never a body-supplied actorId. A team seat acts as the owner (acting.djId).
    // Internal/secret callers (none today) may still pass actorId explicitly.
    let actorId: string | null = null;
    if (authUser) {
      const acting = await getActingContext(authUser.id);
      if (booking.requester_id === authUser.id) actorId = booking.requester_id;
      else if (booking.dj_id && booking.dj_id === acting.djId) actorId = booking.dj_id;
    } else {
      actorId = (body.actorId as string | undefined) || null;
    }
    if (!actorId) {
      return NextResponse.json({ error: 'Not a party to this booking' }, { status: 403 });
    }

    // The "other party" is whichever side ISN'T the actor.
    let recipientId: string | null = null;
    if (booking.dj_id === actorId) recipientId = booking.requester_id;
    else if (booking.requester_id === actorId) recipientId = booking.dj_id;
    if (!recipientId) {
      // No counterparty (e.g., manual event with no DJ yet) — skip silently.
      return NextResponse.json({ ok: true, skipped: 'no counterparty' });
    }

    // Look up the recipient's email via auth.users, and both parties' names.
    const { data: { user: recipUser } } = await admin.auth.admin.getUserById(recipientId);
    const recipientEmail = recipUser?.email || null;
    if (!recipientEmail) {
      return NextResponse.json({ ok: true, skipped: 'no recipient email' });
    }
    const { data: actorProfile } = await admin
      .from('users')
      .select('name')
      .eq('id', actorId)
      .maybeSingle<{ name: string | null }>();
    const actorName = actorProfile?.name || 'Someone';

    // Recipient's CTA path — DJ goes to upcoming-bookings, host to upcoming-events.
    const recipientIsRequester = recipientId === booking.requester_id;
    const ctaPath = recipientIsRequester ? '/upcoming-events' : '/upcoming-bookings';
    const ctaUrl = `${SITE_URL}${ctaPath}`;

    // Compose copy.
    const fmtDate = (d: string | null | undefined) => {
      if (!d) return '';
      const [y, m, day] = d.split('-').map((s) => parseInt(s, 10));
      const dt = new Date(y, m - 1, day);
      return dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    };
    const dateStr = fmtDate(booking.event_date);
    const venueStr = (booking.venue_name || '').trim() || (booking.venue_address || '').split(',')[0].trim();
    const eventDescriptor = [dateStr, venueStr].filter(Boolean).join(' at ');

    const actionLabel = activity === 'note' ? 'added a note' : 'uploaded a flyer';
    const subject = `${actorName} ${actionLabel} on your booking`;
    const h2 = activity === 'note' ? 'New note on your booking' : 'New flyer on your booking';

    emailPayload = {
      from: FROM,
      replyTo: REPLY_TO,
      to: [recipientEmail],
      subject,
      html: emailTemplate(buildBookingActivityBody({ h2, actorName, actionLabel, eventDescriptor, ctaUrl })),
    };

  } else {
    return NextResponse.json({ error: `Unsupported email type: ${type}` }, { status: 400 });
  }

  if (!emailPayload) {
    return NextResponse.json({ error: 'Email payload not constructed' }, { status: 500 });
  }

  // Per-booking host SMS for the accept/deny milestone. Both the club
  // (booking_status) and mobile (mob_booking_status) status emails carry
  // bookingId + status, so one central check covers both. Only accepted +
  // denied text (a counter-offer is handled in-app, no text). The opt-in
  // itself is checked inside notifyBookingSms against the booking row.
  if ((type === 'booking_status' || type === 'mob_booking_status') && typeof body.bookingId === 'string') {
    const st = body.status as string | undefined;
    if (st === 'approved') bookingSmsPlan = { bookingId: body.bookingId, stage: 'accepted' };
    else if (st === 'denied') bookingSmsPlan = { bookingId: body.bookingId, stage: 'denied' };
  }

  // SMS fires independently of the email gate — text has its own opt-in check
  // inside sendSmsNotification. Defined here so it runs whether or not the
  // email is suppressed. Best-effort, not awaited.
  const fireSms = () => {
    if (smsPlan) {
      sendSmsNotification(smsPlan.userId, smsPlan.event, smsPlan.body).catch((e) => {
        console.error('[sms] dispatch failed:', e);
      });
    }
    if (bookingSmsPlan) {
      notifyBookingSms(bookingSmsPlan.bookingId, bookingSmsPlan.stage).catch((e) => {
        console.error('[sms] booking dispatch failed:', e);
      });
    }
  };

  // Email gate: notification types check the recipient's email_notify_* pref.
  // If they've opted out of this type, skip the email entirely (but still text
  // them if they want that). Transactional types leave emailGate null → send.
  if (emailGate) {
    const allowed = await emailNotifyAllowed(emailGate.userId, emailGate.event);
    if (!allowed) {
      fireSms();
      return NextResponse.json({ ok: true, emailSuppressed: true });
    }
  }

  try {
    const { data, error } = await resend.emails.send(emailPayload);
    if (error) {
      console.error('Resend error:', error);
      return NextResponse.json({ error: error.message || 'Resend failed' }, { status: 500 });
    }
    fireSms();
    return NextResponse.json({ ok: true, id: data?.id });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    console.error('send-email failed:', e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
