// POST /api/bookings/status-override
//
// Lets the DJ manually mark a readiness step done / not-done on one of their
// bookings (for steps handled outside the app — contract signed on paper, a
// deposit paid in cash, etc.). Stored in bookings.status_overrides (JSONB),
// e.g. { "contract": true }.
//
// Body: { bookingId: string, key: string, done: boolean }
// DJ-only (must own the booking).

import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient, resolveUserEmail } from '@/lib/supabase/admin';
import { Resend } from 'resend';
import { bookingProgressBox } from '@/lib/bookingProgressBox';
import { getActingContext, canAcceptBookings } from '@/lib/acting';
import { logActivity } from '@/lib/activityLog';
import { buildBookingDocAttachment } from '@/lib/receiptDocs';

const round2 = (n: number) => Math.round(n * 100) / 100;

export const runtime = 'nodejs';
export const maxDuration = 15;

const FROM = 'Global DJ Connect <info@globaldjconnect.com>';
const SITE_URL = 'https://globaldjconnect.com';

// Only these keys can be overridden — guards against arbitrary JSON writes.
// 'invoice' is the BALANCE step (the final invoice); marking it complete was
// silently rejected before, so it never saved and never logged.
// 'deposit_refunded' / 'balance_refunded' flag that collected money on a
// CANCELLED booking was paid back — the Finance model then stops counting it as
// income. They're plain status flags (no payment-row or email side effects).
const ALLOWED_KEYS = new Set(['contract', 'deposit', 'deposit_skipped', 'song_list', 'invoice', 'deposit_refunded', 'balance_refunded']);

function escHtml(s: string | null | undefined): string {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Minimal branded wrapper — matches the /api/payments + send-email shells.
function shell(content: string): string {
  return `
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f5f7;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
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

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  let body: { bookingId?: unknown; key?: unknown; done?: unknown; method?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }); }
  const bookingId = typeof body.bookingId === 'string' && body.bookingId ? body.bookingId : null;
  const key = typeof body.key === 'string' ? body.key : null;
  const done = body.done === true;
  // Optional: HOW a hand-marked deposit/balance was paid (a manual rail like
  // "Venmo" or "Cash"). Printed on the receipt's received line. Capped to keep
  // the JSON tidy; "" / absent = no method recorded.
  const method = typeof body.method === 'string' ? body.method.trim().slice(0, 40) : '';
  if (!bookingId || !key || !ALLOWED_KEYS.has(key)) {
    return NextResponse.json({ error: 'Missing or invalid bookingId/key' }, { status: 400 });
  }

  // TEAM SEATS: resolve the account being acted on. A teammate acts on the
  // OWNER's bookings (acting.djId), and marking a contract/deposit step done is
  // a manager+ action — assistants may not (owner/admin/manager only). Keying
  // this to user.id (the member) 403'd every teammate while the UI, which
  // toggled optimistically, showed the step done anyway.
  const acting = await getActingContext(user.id);
  if (!canAcceptBookings(acting.role)) {
    return NextResponse.json({ error: 'You do not have permission to change this.' }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data } = await admin
    .from('bookings')
    .select('status_overrides, receipt_overrides, dj_id, total_with_tax, deposit_amount')
    .eq('id', bookingId)
    .maybeSingle();
  const row = data as { status_overrides?: Record<string, boolean> | null; receipt_overrides?: Record<string, Record<string, unknown>> | null; dj_id?: string | null; total_with_tax?: number | null; deposit_amount?: number | null } | null;
  if (!row) return NextResponse.json({ error: 'Booking not found.' }, { status: 404 });
  if (row.dj_id !== acting.djId) return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });

  const overrides: Record<string, boolean> =
    row.status_overrides && typeof row.status_overrides === 'object' ? { ...row.status_overrides } : {};
  if (done) overrides[key] = true; else delete overrides[key];

  // Manual overrides are discrete actions the booking log should show, so stamp
  // the moment they're toggled. (status_overrides is a boolean map with no
  // history of its own.)
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { status_overrides: overrides };
  if (key === 'deposit_skipped') {
    if (done) patch.deposit_skipped_at = now;
    else patch.deposit_skip_undone_at = now;
  } else if (key === 'contract') {
    // "Mark Complete" on a contract handled outside the app (signed on paper,
    // etc.) — distinct from the host signing in-app (contract_signed_at).
    if (done) patch.contract_completed_at = now;
    else patch.contract_completion_undone_at = now;
  } else if (key === 'deposit') {
    // "Mark Complete" on a deposit taken outside the app (cash, a transfer) —
    // distinct from a payment confirmed in the ledger. Stamped so the booking
    // log can show the action, mirroring the contract case above.
    if (done) patch.deposit_completed_at = now;
    else patch.deposit_completion_undone_at = now;
    // CAPTURE THE DEPOSIT FIGURE before the pending deposit request row is
    // deleted below. When deposits were off in settings, booking.deposit_amount
    // is null and the amount the DJ requested lives ONLY on that row — deleting
    // it on mark-paid would lose the figure, so the balance can't net it out and
    // the deposit receipt falls back to the full event total. Stamp the row's
    // amount onto the booking (only when none is configured) so both read right.
    if (done && !(Number(row.deposit_amount ?? 0) > 0)) {
      try {
        const pdb = admin as unknown as import('@supabase/supabase-js').SupabaseClient;
        const { data: depRows } = await pdb
          .from('booking_payments').select('amount, amount_paid').eq('booking_id', bookingId).eq('kind', 'deposit');
        const captured = ((depRows as { amount?: number; amount_paid?: number }[] | null) || [])
          .reduce((m, r) => Math.max(m, Number(r.amount_paid || 0) || Number(r.amount || 0)), 0);
        if (captured > 0) patch.deposit_amount = Math.round(captured * 100) / 100;
      } catch { /* non-fatal — the override still saves */ }
    }
  } else if (key === 'invoice') {
    // "Mark Complete" on the BALANCE / final invoice handled outside the app.
    if (done) patch.balance_completed_at = now;
    else patch.balance_completion_undone_at = now;
    // Snapshot the total the booking is now paid-in-full at. A later price
    // increase leaves total_with_tax above this, and the gap becomes the
    // collectable "new balance". Cleared when the balance is un-marked.
    patch.balance_settled_total = done ? (row.total_with_tax ?? null) : null;
  }

  // Record HOW a hand-marked deposit/balance was paid on the matching receipt
  // override (the frozen snapshot receiptDocs reads), so the method prints on the
  // receipt's received line. "Mark paid (no method)" sends no method and clears a
  // previously-recorded one; un-marking (done:false) clears it too.
  if (key === 'deposit' || key === 'invoice') {
    const kind = key === 'invoice' ? 'balance' : 'deposit';
    const ro: Record<string, Record<string, unknown>> =
      row.receipt_overrides && typeof row.receipt_overrides === 'object' ? { ...row.receipt_overrides } : {};
    const existing = ro[kind] && typeof ro[kind] === 'object' ? { ...ro[kind] } : {};
    if (done && method) existing.method = method;
    else delete existing.method;
    if (Object.keys(existing).length > 0) ro[kind] = existing;
    else delete ro[kind];
    patch.receipt_overrides = ro;
  }

  try {
    await admin.from('bookings').update(patch as unknown as never).eq('id', bookingId);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not save.' }, { status: 502 });
  }

  // Marking the DEPOSIT paid/skipped — OR marking the BALANCE paid (which bills
  // the whole thing, so the deposit is moot) — resolves the deposit stage, so any
  // still-outstanding deposit request is no longer live and is removed. That way
  // un-marking later returns to "Request deposit" (no request) instead of
  // resurrecting a stale pending one, and a skipped deposit doesn't keep showing
  // "$0 of $X received" with Copy link / Cancel. Only unpaid requests are
  // deleted; a real paid/part-paid/waived deposit in the ledger is left untouched.
  if ((key === 'deposit' || key === 'deposit_skipped' || key === 'invoice') && done) {
    try {
      // booking_payments predates the generated types, so use an untyped view.
      const db = admin as unknown as { from: (t: string) => { delete: () => { eq: (c: string, v: unknown) => unknown } } };
      let q = db.from('booking_payments').delete() as unknown as {
        eq: (c: string, v: unknown) => typeof q; not: (c: string, o: string, v: string) => typeof q; lte: (c: string, v: number) => Promise<unknown>;
      };
      await q.eq('booking_id', bookingId).eq('kind', 'deposit')
        .not('status', 'in', '("paid","waived","partial")')
        .lte('amount_paid', 0);
    } catch { /* non-fatal — the override already saved */ }
  }

  // Marking the BALANCE paid by hand ("handled outside the app") means any
  // still-unpaid balance REQUEST is no longer live — drop it, exactly like the
  // deposit above. That way un-marking returns the Balance column to "Not Sent"
  // instead of resurrecting the stale "Pending" request. A real
  // paid/part-paid/waived balance in the ledger is left untouched.
  if (key === 'invoice' && done) {
    try {
      const db = admin as unknown as { from: (t: string) => { delete: () => { eq: (c: string, v: unknown) => unknown } } };
      let q = db.from('booking_payments').delete() as unknown as {
        eq: (c: string, v: unknown) => typeof q; not: (c: string, o: string, v: string) => typeof q; lte: (c: string, v: number) => Promise<unknown>;
      };
      await q.eq('booking_id', bookingId).eq('kind', 'balance')
        .not('status', 'in', '("paid","waived","partial")')
        .lte('amount_paid', 0);
    } catch { /* non-fatal — the override already saved */ }
  }

  // Activity log — one line naming the step and whether it was set or undone.
  const stepLabel: Record<string, string> = {
    contract: 'Contract', deposit: 'Deposit', deposit_skipped: 'Deposit skip',
    invoice: 'Balance', song_list: 'Planner',
    deposit_refunded: 'Deposit refund', balance_refunded: 'Balance refund',
  };
  const label = stepLabel[key] || key;
  const verb = key === 'deposit_skipped'
    ? (done ? 'Skipped the deposit' : 'Un-skipped the deposit')
    : key === 'deposit_refunded'
      ? (done ? 'Marked the deposit refunded' : 'Un-marked the deposit refund')
      : key === 'balance_refunded'
        ? (done ? 'Marked the balance refunded' : 'Un-marked the balance refund')
        : (done ? `Marked ${label.toLowerCase()} complete` : `Undid ${label.toLowerCase()} completion`);
  await logActivity(acting, { action: `step.${key}.${done ? 'done' : 'undone'}`, summary: verb, bookingId });

  // When the DJ marks the DEPOSIT complete BY HAND (cash on the night, a bank
  // transfer that never touched the app), send the host a confirmation with the
  // booking-progress box — the manual counterpart to the auto-confirmation the
  // payments route sends when a real payment is confirmed.
  //
  // Only on 'deposit' → done. Skipping a deposit sends NOTHING: neither the
  // manual 'Skip deposit' (key 'deposit_skipped') nor the auto-skip a balance
  // request triggers reaches this branch, and un-marking (done:false) doesn't
  // either. The box in every following email labels a skipped deposit "Skipped".
  if (key === 'deposit' && done && process.env.RESEND_API_KEY) {
    try {
      const { data: bkData } = await admin
        .from('bookings')
        .select('id, host_email, requester_id, requester_name, event_date, dj_id, currency, deposit_amount, total_with_tax, counter_rate, quoted_rate, offer_amount')
        .eq('id', bookingId)
        .maybeSingle();
      const bk = bkData as { host_email?: string | null; requester_id?: string | null; requester_name?: string | null; event_date?: string | null; dj_id?: string | null; currency?: string | null; deposit_amount?: number | null; total_with_tax?: number | null; counter_rate?: number | null; quoted_rate?: number | null; offer_amount?: number | null } | null;
      if (bk) {
        let to = (bk.host_email || '').trim();
        if (!to && bk.requester_id) to = (await resolveUserEmail(bk.requester_id)) || '';
        if (to) {
          const progressBox = await bookingProgressBox(bookingId);
          // Greet the host by name. requester_name is often empty on the booking
          // (phone bookings, older rows), so fall back to the host account's name
          // via requester_id before settling on "there".
          let fullName = (bk.requester_name || '').trim();
          if (!fullName && bk.requester_id) {
            const { data: u } = await admin.from('users').select('name').eq('id', bk.requester_id).maybeSingle();
            fullName = (((u as { name?: string | null } | null)?.name) || '').trim();
          }
          const name = fullName ? fullName.split(' ')[0] : 'there';
          const dateStr = bk.event_date
            ? new Date(`${bk.event_date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
            : '';
          // Build the deposit RECEIPT PDF (same generator the online payment
          // confirmation uses), so a hand-marked deposit also gives the host a
          // receipt. Amounts derived the way the receipt actions derive them.
          let receiptAtt: { filename: string; content: string } | null = null;
          // "Auto-send receipt after deposit is paid" (default on). When the DJ
          // turns it OFF, this automatic deposit-receipt email is not sent at
          // all — the DJ sends it by hand from the booking icon instead.
          let autoDeposit = true;
          if (bk.dj_id) {
            const { data: djRow } = await admin.from('users').select('receipt_auto_deposit').eq('id', bk.dj_id).maybeSingle();
            autoDeposit = ((djRow as { receipt_auto_deposit?: boolean | null } | null)?.receipt_auto_deposit) !== false;
          }
          if (!autoDeposit) return NextResponse.json({ ok: true, status_overrides: overrides });
          if (bk.dj_id && autoDeposit) {
            const cur = bk.currency || 'USD';
            const agreed = Number(bk.total_with_tax ?? bk.counter_rate ?? bk.quoted_rate ?? bk.offer_amount ?? 0);
            // booking_payments isn't in the generated Supabase types — talk to it
            // through a generically-typed client, same as the payments route.
            const pdb = admin as unknown as import('@supabase/supabase-js').SupabaseClient;
            const { data: paidData } = await pdb
              .from('booking_payments').select('amount_paid').eq('booking_id', bookingId).eq('kind', 'deposit');
            const paidSoFar = ((paidData as { amount_paid?: number }[] | null) || [])
              .reduce((s, r) => s + Number(r.amount_paid || 0), 0);
            const received = bk.deposit_amount != null ? Number(bk.deposit_amount) : round2(agreed);
            const paidToDate = round2(paidSoFar > 0 ? paidSoFar : received);
            receiptAtt = await buildBookingDocAttachment(admin, {
              docKind: 'receipt', bookingId, djId: bk.dj_id, currency: cur,
              paymentKind: 'deposit', receivedNow: received, method: method || null, paidToDate, clientEmail: to,
            });
          }
          const attachLine = receiptAtt ? ' Your receipt for the deposit is attached.' : '';
          const content = `<h1 style="margin:0 0 10px;font-size:20px;color:#111;">Deposit received ✅</h1>
<p style="margin:0;color:#333;font-size:15px;line-height:1.6;">Hi ${escHtml(name)}, your deposit has been received${dateStr ? ` for ${escHtml(dateStr)}` : ''}.${attachLine} Thanks!</p>${progressBox ? `<div style="margin-top:24px;">${progressBox}</div>` : ''}`;
          const resend = new Resend(process.env.RESEND_API_KEY);
          await resend.emails.send({
            from: FROM,
            to,
            subject: `Deposit received${dateStr ? ` — ${dateStr}` : ''}`,
            html: shell(content),
            attachments: receiptAtt ? [receiptAtt] : undefined,
          });
          // Record that a deposit receipt has gone out (drives "Send" vs
          // "Re-send receipt" on the booking card).
          if (receiptAtt) { try { await admin.from('bookings').update({ deposit_receipt_sent_at: new Date().toISOString() } as unknown as never).eq('id', bookingId); } catch { /* non-fatal */ } }
        }
      }
    } catch { /* non-fatal — the override already saved */ }
  }

  // The BALANCE counterpart: when the DJ marks the balance complete BY HAND
  // (cash on the night, a transfer outside the app), send the host the paid-in-
  // full receipt + progress box — the same courtesy the deposit mark-paid gets.
  // Without this, a hand-marked balance settled the booking but the host never
  // received a balance receipt (only the deposit one ever auto-sent).
  if (key === 'invoice' && done && process.env.RESEND_API_KEY) {
    try {
      const { data: bkData } = await admin
        .from('bookings')
        .select('id, host_email, requester_id, requester_name, event_date, dj_id, currency, deposit_amount, total_with_tax, counter_rate, quoted_rate, offer_amount')
        .eq('id', bookingId)
        .maybeSingle();
      const bk = bkData as { host_email?: string | null; requester_id?: string | null; requester_name?: string | null; event_date?: string | null; dj_id?: string | null; currency?: string | null; deposit_amount?: number | null; total_with_tax?: number | null; counter_rate?: number | null; quoted_rate?: number | null; offer_amount?: number | null } | null;
      if (bk) {
        let to = (bk.host_email || '').trim();
        if (!to && bk.requester_id) to = (await resolveUserEmail(bk.requester_id)) || '';
        // "Auto-send receipt after balance is paid" (default on). Off → the DJ
        // sends it by hand from the booking icon instead.
        let autoBalance = true;
        if (bk.dj_id) {
          const { data: djRow } = await admin.from('users').select('receipt_auto_balance').eq('id', bk.dj_id).maybeSingle();
          autoBalance = ((djRow as { receipt_auto_balance?: boolean | null } | null)?.receipt_auto_balance) !== false;
        }
        if (to && autoBalance && bk.dj_id) {
          const progressBox = await bookingProgressBox(bookingId);
          let fullName = (bk.requester_name || '').trim();
          if (!fullName && bk.requester_id) {
            const { data: u } = await admin.from('users').select('name').eq('id', bk.requester_id).maybeSingle();
            fullName = (((u as { name?: string | null } | null)?.name) || '').trim();
          }
          const name = fullName ? fullName.split(' ')[0] : 'there';
          const dateStr = bk.event_date
            ? new Date(`${bk.event_date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
            : '';
          const cur = bk.currency || 'USD';
          const agreed = Number(bk.total_with_tax ?? bk.counter_rate ?? bk.quoted_rate ?? bk.offer_amount ?? 0);
          // Split the ledger by kind so the receipt shows the real deposit already
          // collected and the balance that just settled it (mirrors the payments
          // route's balance-receipt logic).
          const pdb = admin as unknown as import('@supabase/supabase-js').SupabaseClient;
          const { data: kindRows } = await pdb
            .from('booking_payments').select('kind, amount, amount_paid').eq('booking_id', bookingId);
          const rows2 = (kindRows as { kind?: string; amount?: number; amount_paid?: number }[] | null) || [];
          const depRows = rows2.filter((r) => r.kind === 'deposit');
          const depPaidLedger = round2(depRows.reduce((s, r) => s + Number(r.amount_paid || 0), 0));
          const depRequested = round2(depRows.reduce((s, r) => s + Number(r.amount || 0), 0));
          const depFieldPartial = (Number(bk.deposit_amount || 0) > 0 && Number(bk.deposit_amount) < agreed - 0.005)
            ? round2(Number(bk.deposit_amount)) : 0;
          // Deposit counts only if it was really collected: ledger money, or
          // hand-marked collected (overrides.deposit) and NOT skipped. A skipped
          // or merely-requested deposit shows nothing. Never the full total.
          const depositSkipped = overrides.deposit_skipped === true;
          const depositMarkedPaid = overrides.deposit === true;
          let depositPortion = 0;
          if (depPaidLedger > 0) depositPortion = depPaidLedger;
          else if (depositMarkedPaid && !depositSkipped) depositPortion = depRequested > 0 ? depRequested : depFieldPartial;
          if (depositPortion >= agreed - 0.005) depositPortion = 0;
          let received = round2(Math.max(0, agreed - depositPortion));
          if (!(received > 0)) received = round2(agreed);
          const paidToDate = round2(agreed);
          const receiptAtt = await buildBookingDocAttachment(admin, {
            docKind: 'receipt', bookingId, djId: bk.dj_id, currency: cur,
            paymentKind: 'balance', receivedNow: received, method: method || null, paidToDate, clientEmail: to,
          });
          const attachLine = receiptAtt ? ' Your receipt is attached.' : '';
          const content = `<h1 style="margin:0 0 10px;font-size:20px;color:#111;">Paid in full ✅</h1>
<p style="margin:0;color:#333;font-size:15px;line-height:1.6;">Hi ${escHtml(name)}, your balance has been received${dateStr ? ` for ${escHtml(dateStr)}` : ''} — you're all paid up.${attachLine} Thank you!</p>${progressBox ? `<div style="margin-top:24px;">${progressBox}</div>` : ''}`;
          const resend = new Resend(process.env.RESEND_API_KEY);
          await resend.emails.send({
            from: FROM,
            to,
            subject: `Payment received${dateStr ? ` — ${dateStr}` : ''}`,
            html: shell(content),
            attachments: receiptAtt ? [receiptAtt] : undefined,
          });
          if (receiptAtt) { try { await admin.from('bookings').update({ balance_receipt_sent_at: new Date().toISOString() } as unknown as never).eq('id', bookingId); } catch { /* non-fatal */ } }
        }
      }
    } catch { /* non-fatal — the override already saved */ }
  }

  return NextResponse.json({ ok: true, status_overrides: overrides });
}
