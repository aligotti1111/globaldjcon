// POST /api/contracts/completed
//
// DocuSeal webhook receiver. Fires when a contract submission is completed
// (all parties signed). It:
//   1. Marks the booking's contract_status = 'signed'.
//   2. Emails the DJ their signed copy + audit log (via Resend), since DocuSeal
//      can't email the DJ the final copy without also sending them a confusing
//      "please sign" request at creation.
//
// Point DocuSeal at this URL in Settings → Webhooks:
//   https://globaldjconnect.com/api/contracts/completed
// Optionally set DOCUSEAL_WEBHOOK_SECRET in Netlify and add a matching
// "?secret=..." to the webhook URL (or an X-Webhook-Secret header) to lock it.

import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { Resend } from 'resend';
import { createAdminClient, resolveUserEmail } from '@/lib/supabase/admin';
import { getDocuseal } from '@/lib/docuseal';
import { bookingProgressBox } from '@/lib/bookingProgressBox';
import { referenceCode } from '@/lib/paymentMethods';

// Constant-time string compare — avoids leaking the secret via timing.
function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export const runtime = 'nodejs';
export const maxDuration = 26;

const FROM = 'Global DJ Connect <info@globaldjconnect.com>';
const REPLY_TO = 'info@globaldjconnect.com';
const SITE_URL = 'https://globaldjconnect.com';

function fmtDate(d: string | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d + 'T12:00:00');
  if (isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

function escHtml(s: string | null | undefined): string {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Minimal branded wrapper — matches the /api/send-email look.
function emailTemplate(content: string): string {
  return `
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f5f7;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
<tr><td style="background:#000000;padding:24px 32px;" align="center">
<div style="font-family:'Bebas Neue',Impact,Arial,sans-serif;font-size:28px;letter-spacing:.06em;color:#00f5c4;font-weight:700;">GLOBAL DJ CONNECT</div>
</td></tr>
<tr><td style="padding:32px;">${content}</td></tr>
<tr><td style="background:#f8f8f8;padding:20px 32px;text-align:center;border-top:1px solid #e0e0e0;">
<p style="margin:0;color:#888;font-size:11px;line-height:1.6;">© ${new Date().getFullYear()} Global DJ Connect · <a href="${SITE_URL}" style="color:#888;">globaldjconnect.com</a></p>
</td></tr></table>
</td></tr></table>`;
}

function ctaButton(href: string, label: string): string {
  return `<table cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;"><tr><td style="background:#0a6f61;border-radius:6px;"><a href="${href}" style="display:inline-block;padding:12px 28px;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">${label}</a></td></tr></table>`;
}

// Fetch a PDF URL and return it as a base64 string for a Resend attachment.
async function fetchB64(url: string): Promise<string | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.toString('base64');
  } catch { return null; }
}

// GET — a self-check you can open in a browser. Confirms the route is deployed
// (not a 404) and whether the signing secret env var is present. Reveals no
// secret value, just whether one is configured. Open:
//   https://globaldjconnect.com/api/contracts/completed
export async function GET() {
  return NextResponse.json({
    ok: true,
    route: 'contracts-completed',
    hasSecret: !!process.env.DOCUSEAL_WEBHOOK_SECRET,
    hasResend: !!process.env.RESEND_API_KEY,
  });
}

export async function POST(req: Request) {
  // Shared-secret check — FAIL CLOSED. A forged completed/declined event can
  // flip a booking's contract status and email both parties, so we never
  // process this webhook unauthenticated. DOCUSEAL_WEBHOOK_SECRET must be set,
  // and the DocuSeal webhook must send a matching X-Webhook-Secret header (or
  // ?secret=...). The compare is constant-time. (Header is preferred — a query
  // param can leak into access logs/referrers.)
  const secret = process.env.DOCUSEAL_WEBHOOK_SECRET;
  if (!secret) {
    console.error('[contracts/completed] DOCUSEAL_WEBHOOK_SECRET not set — refusing to process webhook.');
    return NextResponse.json({ ok: false, error: 'Webhook not configured' }, { status: 503 });
  }
  {
    const url = new URL(req.url);
    const provided = req.headers.get('x-webhook-secret') || url.searchParams.get('secret') || '';
    if (!secretsEqual(provided, secret)) return NextResponse.json({ ok: false }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try { payload = await req.json(); } catch { return NextResponse.json({ ok: true }); }

  const eventType = String(payload.event_type || payload.event || '');

  // Contract VIEWED — the client opened the DocuSeal signing page. Record a
  // soft "viewed" for the contract stage (a real page view on DocuSeal's side,
  // not an email pixel — zero deliverability cost), then stop. Requires the
  // DocuSeal webhook to send form.viewed events.
  if (eventType === 'form.viewed' || eventType === 'submission.viewed') {
    const vdata = (payload.data || {}) as Record<string, unknown>;
    const vnested = (vdata.submission || {}) as Record<string, unknown>;
    const vSubId = vdata.submission_id ?? vnested.id ?? vdata.id;
    if (vSubId != null) {
      try {
        const admin = createAdminClient();
        const { data: bk } = await admin
          .from('bookings')
          .select('id, email_opens')
          .eq('contract_submission_id' as never, String(vSubId) as never)
          .maybeSingle();
        const row = bk as { id?: string; email_opens?: Record<string, string> | null } | null;
        if (row?.id) {
          const cur = row.email_opens || {};
          if (!cur.contract) {
            await admin
              .from('bookings')
              .update({ email_opens: { ...cur, contract: new Date().toISOString() } } as unknown as never)
              .eq('id', row.id);
          }
        }
      } catch { /* non-fatal */ }
    }
    return NextResponse.json({ ok: true, viewed: true });
  }

  // Contract DECLINED — a party refused to sign on DocuSeal. Mark the booking's
  // contract as declined (so the dashboard/pipeline + booking log register it)
  // and email BOTH parties a confirmation.
  if (eventType === 'form.declined' || eventType === 'submission.declined') {
    const ddata = (payload.data || {}) as Record<string, unknown>;
    const dnested = (ddata.submission || {}) as Record<string, unknown>;
    const dSubId = ddata.submission_id ?? dnested.id ?? ddata.id;
    if (dSubId == null) return NextResponse.json({ ok: true });
    try {
      const admin = createAdminClient();
      const { data: bookingRow } = await admin
        .from('bookings')
        .select('id, dj_id, contract_status, event_date, venue_name, host_email, requester_id, requester_name')
        .eq('contract_submission_id' as never, String(dSubId) as never)
        .maybeSingle();
      const booking = bookingRow as {
        id: string; dj_id: string | null; contract_status: string | null;
        event_date: string | null; venue_name: string | null;
        host_email: string | null; requester_id: string | null; requester_name: string | null;
      } | null;
      if (!booking) return NextResponse.json({ ok: true, noBooking: true });
      if (booking.contract_status === 'declined') return NextResponse.json({ ok: true, already: true });

      // Claim once (dedupe simultaneous form./submission.declined events).
      const { data: rows } = await admin
        .from('bookings')
        .update({ contract_status: 'declined', contract_declined_at: new Date().toISOString() } as unknown as never)
        .eq('id', booking.id)
        .neq('contract_status' as never, 'declined' as never)
        .select('id');
      if (!(Array.isArray(rows) && rows.length > 0)) return NextResponse.json({ ok: true, already: true });

      const dateStr = fmtDate(booking.event_date);
      const where = [booking.venue_name, dateStr].filter(Boolean).join(' — ');
      const whereHtml = where ? ` for <strong>${escHtml(where)}</strong>` : '';

      // DocuSeal requires a reason to decline — pull it from the payload. It can
      // live in a few places depending on the event/version, so check them all.
      const dsubmitter = (ddata.submitter || {}) as Record<string, unknown>;
      const declineReason = String(
        (ddata.decline_reason ?? ddata.declined_reason ?? ddata.reason ??
         dnested.decline_reason ?? dnested.declined_reason ??
         dsubmitter.decline_reason ?? dsubmitter.declined_reason ?? '') as string,
      ).trim();
      const reasonBlock = declineReason
        ? `<p style="color:#666;margin:0 0 16px;padding:12px 14px;background:#fdf2f2;border:1px solid #f3c9c9;border-radius:8px;"><strong>Reason given:</strong> ${escHtml(declineReason)}</p>`
        : '';

      if (process.env.RESEND_API_KEY) {
        const resend = new Resend(process.env.RESEND_API_KEY);

        // DJ email.
        const djEmail = booking.dj_id ? await resolveUserEmail(booking.dj_id) : null;
        let djName = 'there';
        if (booking.dj_id) {
          const { data: p } = await admin.from('users').select('name').eq('id', booking.dj_id).maybeSingle();
          const n = (p as { name?: string | null } | null)?.name;
          if (n) djName = n;
        }
        if (djEmail) {
          try {
            await resend.emails.send({
              from: FROM, replyTo: REPLY_TO, to: [djEmail],
              subject: `Contract declined${where ? ` — ${where}` : ''}`,
              html: emailTemplate(`
                <h2 style="font-family:'Bebas Neue',sans-serif;font-size:2rem;color:#1a1a2e;margin-bottom:8px;">Contract Declined</h2>
                <p style="color:#666;margin-bottom:16px;">Hi ${escHtml(djName.split(' ')[0])}, the contract${whereHtml} was declined and was not signed. Nothing has been executed.</p>
                ${reasonBlock}
                <p style="color:#666;margin-bottom:24px;">You can review the booking and send a new contract when you're ready.</p>
                ${ctaButton(`${SITE_URL}/upcoming-bookings`, 'View Booking')}
              `),
            } as unknown as Parameters<typeof resend.emails.send>[0]);
          } catch (e) { console.error('[contracts/declined] DJ email failed:', e); }
        }

        // Client email.
        let clientEmail = (booking.host_email || '').trim();
        if (!clientEmail && booking.requester_id) clientEmail = (await resolveUserEmail(String(booking.requester_id))) || '';
        if (clientEmail) {
          const clientName = (booking.requester_name || '').trim() || 'there';
          try {
            await resend.emails.send({
              from: FROM, replyTo: REPLY_TO, to: [clientEmail],
              subject: `Contract declined${where ? ` — ${where}` : ''}`,
              html: emailTemplate(`
                <h2 style="font-family:'Bebas Neue',sans-serif;font-size:2rem;color:#1a1a2e;margin-bottom:8px;">Contract Declined</h2>
                <p style="color:#666;margin-bottom:16px;">Hi ${escHtml(clientName.split(' ')[0])}, this confirms the contract${whereHtml} was declined and was not signed. Nothing has been executed.</p>
                ${reasonBlock}
                <p style="color:#666;margin-bottom:24px;">If this was a mistake, please reach out to your DJ to have a new contract sent.</p>
                ${ctaButton(`${SITE_URL}`, 'Visit Global DJ Connect')}
              `),
            } as unknown as Parameters<typeof resend.emails.send>[0]);
          } catch (e) { console.error('[contracts/declined] client email failed:', e); }
        }
      }
      return NextResponse.json({ ok: true, declined: true });
    } catch (e) {
      console.error('[contracts/declined] error:', e);
      return NextResponse.json({ ok: true, error: e instanceof Error ? e.message : 'error' });
    }
  }

  // Only react to completion-type events; ack everything else so DocuSeal
  // doesn't keep retrying.
  if (eventType !== 'submission.completed' && eventType !== 'form.completed') {
    return NextResponse.json({ ok: true, ignored: eventType });
  }

  const data = (payload.data || {}) as Record<string, unknown>;
  const nested = (data.submission || {}) as Record<string, unknown>;
  const submissionId =
    data.submission_id ?? nested.id ?? (eventType === 'submission.completed' ? data.id : undefined);
  if (submissionId == null) return NextResponse.json({ ok: true });

  try {
    const docuseal = getDocuseal();
    const sub = await docuseal.getSubmission(Number(submissionId)) as {
      status?: string;
      audit_log_url?: string | null;
      combined_document_url?: string | null;
      documents?: Array<{ url?: string | null }> | null;
    };
    // Only proceed once EVERY party has signed.
    if (sub.status !== 'completed') return NextResponse.json({ ok: true, pending: true });

    const contractUrl = sub.combined_document_url || sub.documents?.[0]?.url || null;
    const auditUrl = sub.audit_log_url || null;

    const admin = createAdminClient();
    const { data: bookingRow } = await admin
      .from('bookings')
      .select('id, dj_id, contract_status, event_date, venue_name, host_email, requester_id, requester_name')
      .eq('contract_submission_id' as never, String(submissionId) as never)
      .maybeSingle();
    const booking = bookingRow as {
      id: string; dj_id: string | null; contract_status: string | null;
      event_date: string | null; venue_name: string | null;
      host_email: string | null; requester_id: string | null; requester_name: string | null;
    } | null;
    if (!booking) return NextResponse.json({ ok: true, noBooking: true });

    // Idempotency: if we've already marked it signed, we already emailed — stop.
    if (booking.contract_status === 'signed') return NextResponse.json({ ok: true, already: true });

    // Atomically CLAIM this completion. DocuSeal fires form.completed AND
    // submission.completed almost simultaneously; both would otherwise pass the
    // read-check above and each send a set of emails (duplicates). This
    // conditional update only affects the row while it's NOT yet 'signed', so
    // exactly one concurrent invocation wins — the loser gets 0 rows back and
    // bails before emailing.
    let claimed = false;
    try {
      const { data: rows, error: claimErr } = await admin
        .from('bookings')
        // Stamp when it became fully signed so the booking log has a real
        // "Contract signed" moment. (Was only setting the status — the log had
        // no timestamp to show, so a signed contract never appeared as signed.)
        .update({ contract_status: 'signed', contract_signed_at: new Date().toISOString() } as unknown as never)
        .eq('id', booking.id)
        .neq('contract_status' as never, 'signed' as never)
        .select('id');
      // 0 rows = another concurrent event already claimed it -> skip (dedupe).
      // A DB error, though, should NOT silently drop the email — send anyway.
      if (claimErr) claimed = true;
      else claimed = Array.isArray(rows) && rows.length > 0;
    } catch { claimed = true; }
    if (!claimed) return NextResponse.json({ ok: true, already: true });

    // Archive OUR OWN copy of the fully-signed PDF into storage, so the executed
    // contract is backed up by us (it lands in the admin Files export under the
    // DJ's folder) and isn't held only by DocuSeal. Best-effort: the signed
    // flow and emails below must never fail because archiving hiccuped. We
    // upload the file first, then record its URL on the booking — so even before
    // the signed_contract_url column exists, the PDF still gets archived.
    if (contractUrl && booking.dj_id) {
      try {
        const pdfRes = await fetch(contractUrl);
        if (pdfRes.ok) {
          const bytes = new Uint8Array(await pdfRes.arrayBuffer());
          const path = `${booking.dj_id}/contracts/${booking.id}.pdf`;
          const { error: upErr } = await admin.storage
            .from('avatars')
            .upload(path, bytes, { upsert: true, contentType: 'application/pdf' });
          if (!upErr) {
            const { data: pub } = admin.storage.from('avatars').getPublicUrl(path);
            await admin
              .from('bookings')
              .update({ signed_contract_url: pub.publicUrl } as unknown as never)
              .eq('id', booking.id);
          }
        }
      } catch { /* archiving is best-effort — DocuSeal stays the source of truth */ }
    }

    // Email the DJ their signed copy + audit log.
    const djEmail = booking.dj_id ? await resolveUserEmail(booking.dj_id) : null;
    let djName = 'there';
    if (booking.dj_id) {
      const { data: p } = await admin.from('users').select('name').eq('id', booking.dj_id).maybeSingle();
      const n = (p as { name?: string | null } | null)?.name;
      if (n) djName = n;
    }

    if (djEmail && process.env.RESEND_API_KEY) {
      const attachments: { filename: string; content: string }[] = [];
      if (contractUrl) { const b = await fetchB64(contractUrl); if (b) attachments.push({ filename: 'Signed Contract.pdf', content: b }); }
      if (auditUrl) { const b = await fetchB64(auditUrl); if (b) attachments.push({ filename: 'Audit Log.pdf', content: b }); }

      const dateStr = fmtDate(booking.event_date);
      const where = [booking.venue_name, dateStr].filter(Boolean).join(' — ');
      const resend = new Resend(process.env.RESEND_API_KEY);
      try {
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [djEmail],
          subject: `Your signed contract${where ? ` — ${where}` : ''}`,
          html: emailTemplate(`
            <h2 style="font-family:'Bebas Neue',sans-serif;font-size:2rem;color:#1a1a2e;margin-bottom:8px;">Contract Signed ✅</h2>
            <p style="color:#666;margin-bottom:16px;">Hi ${escHtml(djName.split(' ')[0])}, your contract${where ? ` for <strong>${escHtml(where)}</strong>` : ''} has been signed by all parties. Your signed copy and the audit log are attached to this email.</p>
            <p style="color:#666;margin-bottom:24px;">You can also download them anytime from your Upcoming Bookings.</p>
            ${ctaButton(`${SITE_URL}/upcoming-bookings`, 'View Booking')}
            <p style="color:#bbb;font-size:11px;line-height:1.6;text-align:right;margin-top:18px;">Reference: ${escHtml(referenceCode(booking.id, 'other'))}</p>
          `),
          attachments: attachments.length ? attachments : undefined,
        } as unknown as Parameters<typeof resend.emails.send>[0]);
      } catch (e) {
        console.error('[contracts/completed] DJ email failed:', e);
      }
    }

    // Email the CLIENT their signed copy from Global DJ Connect — so the final
    // copy comes from our address, not DocuSeal's. Turn OFF DocuSeal's own
    // "email a signed document copy to parties" setting so this is the only
    // completion email they receive.
    try {
      let clientEmail = (booking.host_email || '').trim();
      if (!clientEmail && booking.requester_id) {
        // Use the shared resolver so phone-signup hosts (no auth email, but an
        // address saved on users.contact_email) still get the completed contract.
        clientEmail = (await resolveUserEmail(String(booking.requester_id))) || '';
      }
      if (clientEmail && process.env.RESEND_API_KEY) {
        const cAtt: { filename: string; content: string }[] = [];
        if (contractUrl) { const b = await fetchB64(contractUrl); if (b) cAtt.push({ filename: 'Signed Contract.pdf', content: b }); }
        if (auditUrl) { const b = await fetchB64(auditUrl); if (b) cAtt.push({ filename: 'Audit Log.pdf', content: b }); }
        const clientName = (booking.requester_name || '').trim() || 'there';
        const dateStr = fmtDate(booking.event_date);
        const where = [booking.venue_name, dateStr].filter(Boolean).join(' — ');
        // Booking progress tracker at the bottom, so the host sees where the
        // booking stands (contract now signed → deposit/planner/balance next).
        // Same shared box the other host emails use; '' for club bookings.
        const progressBox = await bookingProgressBox(booking.id);
        const resend = new Resend(process.env.RESEND_API_KEY);
        await resend.emails.send({
          from: FROM,
          replyTo: REPLY_TO,
          to: [clientEmail],
          subject: `Your signed contract${where ? ` — ${where}` : ''}`,
          html: emailTemplate(`
            <h2 style="font-family:'Bebas Neue',sans-serif;font-size:2rem;color:#1a1a2e;margin-bottom:8px;">Contract Signed ✅</h2>
            <p style="color:#666;margin-bottom:16px;">Hi ${escHtml(clientName.split(' ')[0])}, your contract${where ? ` for <strong>${escHtml(where)}</strong>` : ''} has been signed by all parties. Your signed copy and the audit log are attached to this email for your records.</p>
            <p style="color:#666;margin-bottom:24px;">Thanks for booking through Global DJ Connect.</p>
            ${ctaButton(`${SITE_URL}`, 'Visit Global DJ Connect')}
            ${progressBox ? `<div style="margin-top:28px;">${progressBox}</div>` : ''}
            <p style="color:#bbb;font-size:11px;line-height:1.6;text-align:right;margin-top:18px;">Reference: ${escHtml(referenceCode(booking.id, 'other'))}</p>
          `),
          attachments: cAtt.length ? cAtt : undefined,
        } as unknown as Parameters<typeof resend.emails.send>[0]);
      }
    } catch (e) {
      console.error('[contracts/completed] client email failed:', e);
    }

    return NextResponse.json({ ok: true, signed: true });
  } catch (e) {
    console.error('[contracts/completed] error:', e);
    // Still 200 so DocuSeal doesn't hammer retries; we log for debugging.
    return NextResponse.json({ ok: true, error: e instanceof Error ? e.message : 'error' });
  }
}
