// lib/emails/bookingBoxes.ts
//
// DB-backed booking cards for emails: the itemized bill (read from the booking's
// frozen price snapshot) and the booking-progress tracker. Both read the
// booking row server-side and return HTML; they return '' on any miss so
// callers can drop them in unconditionally.

import { createAdminClient } from '@/lib/supabase/admin';
import { canUsePro, type AccessFields } from '@/lib/access';
import { currencySymbol } from './format';
import { billBreakdownBox } from './layout';
import { parseBookingAddons } from '@/lib/addons';

// Fetch a booking's frozen price snapshot and render the itemized bill. Used
// by every priced email that has a bookingId, so the breakdown always matches
// the stored row. Returns '' on any miss (no id, not found, nothing to itemize).
export async function billBreakdownForBooking(
  bookingId: string | undefined | null,
  currency: string,
  // A counter/quote sends a NEW flat price that isn't the stored quoted_rate.
  // Pass it here and the bill is computed FROM it — taxed at the booking's
  // stored tax %, deposit at its stored deposit % — instead of the stale
  // snapshot. (No add-on itemization: a counter is a single all-in number.)
  overrideRate?: number | null,
): Promise<string> {
  if (!bookingId || !/^[0-9a-f-]{36}$/i.test(bookingId)) return '';
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from('bookings')
      .select('quoted_rate, cocktail_price, ceremony_price, cocktail_needed, ceremony_needed, offer_discount_pct, offer_discount_amount, discount_pct, discount_amount, tax_pct, tax_amount, total_with_tax, deposit_pct, deposit_amount, currency, dj_id, booking_type, addons, package_title')
      .eq('id', bookingId)
      .maybeSingle<{
        quoted_rate: number | null; cocktail_price: number | null; ceremony_price: number | null;
        cocktail_needed: boolean | null; ceremony_needed: boolean | null;
        offer_discount_pct: number | null; offer_discount_amount: number | null;
        discount_pct: number | null; discount_amount: number | null;
        tax_pct: number | null; tax_amount: number | null; total_with_tax: number | null;
        deposit_pct: number | null; deposit_amount: number | null; currency: string | null;
        dj_id: string | null; booking_type: string | null; addons: unknown; package_title: string | null;
      }>();
    if (!data) return '';
    const cur = data.currency || currency || 'USD';
    // Only take the flat "new proposal" path for a GENUINE counter/offer — one
    // whose rate isn't the stored package quote. When the caller passes the
    // agreed price but it equals the frozen quoted_rate (an ordinary approved
    // package booking), fall through to the snapshot path so the bill stays
    // itemized (add-ons, cocktail, ceremony) and tax/deposit come from the
    // frozen snapshot rather than being recomputed from the DJ's live settings.
    const overrideDiffers =
      overrideRate != null && Number.isFinite(Number(overrideRate)) && Number(overrideRate) > 0
      && (data.quoted_rate == null || Math.abs(Number(overrideRate) - Number(data.quoted_rate)) > 0.01);
    if (overrideDiffers) {
      const rate = Number(overrideRate);
      // A counter/quote is a NEW proposal, so tax + deposit apply at the DJ's
      // CURRENT setting (fetched live), falling back to the booking's frozen
      // snapshot when the DJ has no live setting. This is what makes tax count
      // even when the DJ turned it on AFTER the original request arrived.
      let taxPct = data.tax_pct != null ? Number(data.tax_pct) : 0;
      let depPct = data.deposit_pct != null ? Number(data.deposit_pct) : 0;
      if (data.dj_id) {
        try {
          const { data: dj } = await admin
            .from('users').select('booking_settings, dj_type').eq('id', data.dj_id)
            .maybeSingle<{ booking_settings: string | null; dj_type: string | null }>();
          if (dj?.booking_settings) {
            const bs = typeof dj.booking_settings === 'string'
              ? JSON.parse(dj.booking_settings) : dj.booking_settings;
            if (bs?.tax_enabled === true) taxPct = Number(bs.tax_pct) || 0;
            const isClub = (data.booking_type || dj.dj_type) === 'club';
            const dp = Number(isClub ? bs?.club_deposit_pct : bs?.mob_deposit_pct);
            if (Number.isFinite(dp) && dp > 0) depPct = dp;
          }
        } catch { /* fall back to the frozen snapshot above */ }
      }
      const taxAmt = taxPct > 0 ? Number(((rate * taxPct) / 100).toFixed(2)) : 0;
      const total = Number((rate + taxAmt).toFixed(2));
      const depAmt = depPct > 0 ? Number(((total * depPct) / 100).toFixed(2)) : 0;
      return billBreakdownBox({
        quotedRate: rate,
        taxPct, taxAmount: taxAmt, totalWithTax: total,
        depositPct: depPct, depositAmount: depAmt,
        bundledCocktail: !!data.cocktail_needed,
        bundledCeremony: !!data.ceremony_needed,
      }, currencySymbol(cur), cur);
    }
    // Deposit for the Payment Schedule. Prefer the frozen snapshot; but when the
    // booking never froze one (a quote/counter that hadn't set a price yet), fall
    // back to the DJ's CURRENT deposit % so the schedule still shows — matching
    // what the booking-request email renders.
    let snapDepPct = data.deposit_pct != null ? Number(data.deposit_pct) : 0;
    let snapDepAmt = data.deposit_amount != null ? Number(data.deposit_amount) : 0;
    if (snapDepPct <= 0 && snapDepAmt <= 0 && data.dj_id) {
      try {
        const { data: dj } = await admin
          .from('users').select('booking_settings, dj_type').eq('id', data.dj_id)
          .maybeSingle<{ booking_settings: string | null; dj_type: string | null }>();
        const bs = dj?.booking_settings
          ? (typeof dj.booking_settings === 'string' ? JSON.parse(dj.booking_settings) : dj.booking_settings)
          : null;
        if (bs) {
          const isClub = (data.booking_type || dj?.dj_type) === 'club';
          const dp = Number(isClub ? bs.club_deposit_pct : bs.mob_deposit_pct);
          if (Number.isFinite(dp) && dp > 0) {
            snapDepPct = dp;
            const totalForDep = data.total_with_tax != null ? Number(data.total_with_tax) : Number(data.quoted_rate ?? 0);
            snapDepAmt = totalForDep > 0 ? Number(((totalForDep * dp) / 100).toFixed(2)) : 0;
          }
        }
      } catch { /* leave the frozen (possibly empty) values */ }
    }
    return billBreakdownBox({
      quotedRate: data.quoted_rate,
      packageTitle: data.package_title,
      cocktailPrice: data.cocktail_price,
      ceremonyPrice: data.ceremony_price,
      addons: parseBookingAddons(data.addons),
      bundledCocktail: !!data.cocktail_needed,
      bundledCeremony: !!data.ceremony_needed,
      // The sale/promo discount (discount_amount) or, failing that, a manual
      // counter/quote offer discount (offer_discount_amount).
      discountPct: data.discount_pct ?? data.offer_discount_pct,
      discountAmount: data.discount_amount ?? data.offer_discount_amount,
      taxPct: data.tax_pct,
      taxAmount: data.tax_amount,
      totalWithTax: data.total_with_tax,
      depositPct: snapDepPct || null,
      depositAmount: snapDepAmt || null,
    }, currencySymbol(cur), cur);
  } catch {
    return '';
  }
}

// ── Booking progress tracker ── Paired step "capsules" showing where a booking
// stands: Booking requested → Accepted, Contract sent → Signed, Deposit → Paid,
// Balance → Paid, Event day. Each pair is done (green + ✓), current (outlined +
// NOW) or pending (grey), computed live from the booking row and its payments,
// so the host sees updated progress in every email after each step. Table-based
// for email-client safety. Returns '' if the booking can't be read.
export async function bookingProgressBox(bookingId: string | undefined | null): Promise<string> {
  if (!bookingId || !/^[0-9a-f-]{36}$/i.test(bookingId)) return '';
  try {
    const admin = createAdminClient();
    const { data: b } = await admin
      .from('bookings')
      .select('dj_id, booking_type, contract_status, requires_contract, event_date, deposit_amount, deposit_pct, status_overrides, total_with_tax, counter_rate, quoted_rate, offer_amount, planner_status, planner_sent_at')
      .eq('id', bookingId)
      .maybeSingle<{
        dj_id: string | null; booking_type: string | null; contract_status: string | null; requires_contract: boolean | null; event_date: string | null;
        deposit_amount: number | null; deposit_pct: number | null;
        status_overrides: Record<string, boolean> | null; total_with_tax: number | null;
        counter_rate: number | null; quoted_rate: number | null; offer_amount: number | null;
        planner_status: string | null; planner_sent_at: string | null;
      }>();
    if (!b) return '';
    // Mobile bookings only — club/bar DJs don't get the progress tracker.
    if (b.booking_type === 'club') return '';

    // Does this DJ use the Planner & Playlist? It's part of the paid pro suite,
    // so only show the step for DJs who actually have it — a free DJ never
    // sends one, and a perpetually-"next" step they can't complete would be
    // noise. Reads the DJ's live access the same way the rest of the app does.
    let usesPlanners = false;
    if (b.dj_id) {
      const { data: dj } = await admin
        .from('users')
        .select('sub_tier, sub_status, sub_period_end, comp_tier, comp_expires_at, comp_source')
        .eq('id', b.dj_id)
        .maybeSingle();
      if (dj) usesPlanners = canUsePro(dj as unknown as AccessFields);
    }
    // booking_payments isn't in this client's generated types — cast for the read.
    const payClient = admin as unknown as {
      from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => PromiseLike<{ data: unknown }> } };
    };
    const { data: payData } = await payClient.from('booking_payments').select('kind, status, amount_paid').eq('booking_id', bookingId);
    const pays = (payData as { kind: string; status: string; amount_paid: number | null }[] | null) || [];
    const ov = b.status_overrides || {};

    const paidOf = (kind: string) =>
      pays.some((p) => p.kind === kind && (p.status === 'paid' || p.status === 'waived' || Number(p.amount_paid || 0) > 0));
    const requestedOf = (kind: string) => pays.some((p) => p.kind === kind);
    const total = Number(b.total_with_tax ?? b.counter_rate ?? b.quoted_rate ?? b.offer_amount ?? 0);
    const totalPaid = pays.reduce((s, p) => s + Number(p.amount_paid || 0), 0);
    const paidInFull = total > 0 && totalPaid >= total - 0.01;

    type Step = { left: string; right: string; done: boolean };
    const steps: Step[] = [];
    steps.push({ left: 'Booking requested', right: 'Accepted', done: true });

    // Contract step — only when this DJ requires a contract on this booking
    // (frozen per-booking flag), or one already exists. A DJ who doesn't use
    // contracts never sees the step. Same rule for club/bar and mobile.
    const hasContract = b.contract_status != null && b.contract_status !== '';
    // A cancelled/voided contract is no longer "sent" — treat it like nothing's
    // gone out, so the step reads "Contract" (upcoming) rather than claiming a
    // dead one was sent. It still shows if the DJ requires a contract.
    const contractCancelled = b.contract_status === 'cancelled' || b.contract_status === 'voided';
    const contractSent = hasContract && !contractCancelled;
    if (b.requires_contract === true || contractSent) {
      steps.push({ left: contractSent ? 'Contract sent' : 'Contract', right: 'Signed', done: b.contract_status === 'signed' });
    }
    // Deposit step — only when a deposit is genuinely part of this booking: a
    // NON-ZERO percentage or amount was set at creation, or money's already
    // been requested. A DJ who doesn't take deposits (null OR 0) never sees it.
    // Skipped hides it — both the explicit "Skip deposit" override AND the
    // derived skip (a balance was billed with no deposit money collected, so
    // the DJ chose to take it in one payment). A settled deposit is never
    // skipped. Mirrors buildSteps' depositSkipped rule.
    const depositSkipped = !!ov.deposit_skipped || (requestedOf('balance') && !paidOf('deposit'));
    const includeDeposit = !depositSkipped
      && (requestedOf('deposit')
        || (b.deposit_amount != null && Number(b.deposit_amount) > 0)
        || (b.deposit_pct != null && Number(b.deposit_pct) > 0));
    if (includeDeposit) steps.push({ left: 'Deposit', right: 'Paid', done: paidOf('deposit') });

    // Planner & Playlist — the host fills out the run-of-show + song picks.
    // Only for DJs on the pro suite. "Planner sent" once it's gone out;
    // done when the host submits it (planner_status === 'submitted').
    const plannerActive = b.planner_status != null || b.planner_sent_at != null;
    if (usesPlanners || plannerActive) {
      steps.push({ left: plannerActive ? 'Planner sent' : 'Planner', right: 'Submitted', done: b.planner_status === 'submitted' });
    }

    steps.push({ left: 'Balance', right: 'Paid', done: paidOf('balance') || paidInFull });

    const today = new Date().toISOString().slice(0, 10);
    steps.push({ left: 'Event day', right: '', done: !!b.event_date && b.event_date < today });

    const currentIdx = steps.findIndex((s) => !s.done);

    const capsules = steps.map((s, i) => {
      const state = s.done ? 'done' : i === currentIdx ? 'current' : 'pending';
      const bg = state === 'done' ? '#eafaf4' : state === 'current' ? '#ffffff' : '#fafafa';
      const border = state === 'done' ? '1px solid #cdeae0' : state === 'current' ? '2px solid #0a6f61' : '1px solid #eeeeee';
      const pad = state === 'current' ? '11px 15px' : '12px 16px';
      const leftColor = state === 'pending' ? '#aaaaaa' : state === 'current' ? '#0a6f61' : '#1a1a2e';
      const leftWeight = state === 'pending' ? '400' : state === 'current' ? '700' : '600';
      const rightColor = state === 'done' ? '#1a1a2e' : '#999999';
      // A green ✓ chip after the status word on completed steps only.
      const check = state === 'done'
        ? '&nbsp;&nbsp;<span style="display:inline-block;width:18px;height:18px;border-radius:50%;background:#0a6f61;color:#ffffff;font-size:11px;line-height:18px;text-align:center;vertical-align:middle;">&#10003;</span>'
        : '';
      // "NEXT" is now a little tab that sits ABOVE the current step's box,
      // outside it — marking which step is up next. The negative bottom margin
      // nudges it to overlap the box's top edge; if a client ignores negative
      // margins it just sits in the gap above, which still reads fine.
      const nextTab = state === 'current'
        ? '<div style="margin:18px 0 -8px 14px;line-height:1;"><span style="display:inline-block;background:#0a6f61;color:#ffffff;font-size:9px;font-weight:700;letter-spacing:0.06em;padding:3px 8px;border-radius:6px;">NEXT</span></div>'
        : '';
      const wrapOpen = `<div style="background:${bg};border:${border};border-radius:10px;padding:${pad};margin:0 0 8px;">`;
      // Two columns: step name on the LEFT, its status word (+ ✓ on done)
      // right-aligned. Show the status word ONLY on a DONE step — a future step
      // must NOT preview "Paid"/"Submitted" in grey, or the host reads it as
      // already completed.
      const rightCell = (s.done && s.right) ? `<span style="color:${rightColor};">${s.right}</span>${check}` : check;
      // The reliable email trick for left/right on one line in iOS Gmail:
      // make the LEFT cell greedy (width:100%) so it expands and shoves the
      // status cell to the far RIGHT edge. The right cell has no width and
      // just nowraps, so "Signed / Paid / Submitted" all sit against the edge.
      const inner = (s.right || check)
        ? `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr><td align="left" width="100%" style="width:100%;font-size:13px;font-weight:${leftWeight};color:${leftColor};padding-right:12px;">${s.left}</td><td align="right" style="font-size:13px;white-space:nowrap;text-align:right;">${rightCell}</td></tr></table>`
        : `<span style="font-size:13px;font-weight:${leftWeight};color:${leftColor};">${s.left}</span>`;
      return `${nextTab}${wrapOpen}${inner}</div>`;
    }).join('');

    return `<div style="background:#fbfbfb;border:1px solid #ececec;border-radius:10px;padding:16px 18px 8px;margin:0 0 24px;"><p style="margin:0 0 12px;color:#888;font-size:11px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;">Booking Progress</p>${capsules}</div>`;
  } catch {
    return '';
  }
}
