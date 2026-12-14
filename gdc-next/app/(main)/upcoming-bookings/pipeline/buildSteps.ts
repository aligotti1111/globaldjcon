// buildBookingSteps — the pipeline-steps builder lifted out of BookingRow
// (refactor phase 2). Pure function: given the booking's data, payment rows,
// overrides and the row's action handlers, it returns the ordered pipeline
// steps plus the row's computed value. No hooks, no JSX.

import { NEON, AMBER, MUTED, fmtMoney, type ContractAction } from '../shared';
import type { PipelineStep, StepState } from './types';
import type { UpcomingBooking, BookingPayment, BookingPlannerSummary } from '../page';
import type { NamedRider } from '@/lib/rider';

// When a host has CONFIRMED (via the pay page) they'll hand over cash or mail a
// check for a still-unpaid deposit/balance, this returns 'cash' | 'check' so the
// stage caption can read "Pending/Cash" or "Pending/Check". Null once the money
// actually settles, or when no cash/check intent was recorded.
export function confirmedRail(row: BookingPayment | null | undefined): 'cash' | 'check' | null {
  if (!row) return null;
  if (row.status === 'paid' || row.status === 'waived') return null;
  if (!row.client_intent) return null; // host hasn't confirmed an intent yet
  return row.method === 'cash' ? 'cash' : row.method === 'check' ? 'check' : null;
}

// Download the Planner & Playlist PDF WITHOUT the old throwaway tab that flashed
// open, saved, and closed itself. Instead we load the sheet in a hidden iframe
// (?download=1&embed=1 → it auto-builds the PDF and posts back when done) and
// drop the iframe once it signals. The user just gets the file, no page flash.
// Falls back to the visible tab if the iframe can't produce the PDF (blocked CDN
// / download restriction), so downloads never silently fail.
// Returns a promise that resolves once the PDF is built and the download is
// about to start (or we've fallen back / timed out) — so the caller can spin
// the Planner stage icon for exactly that window.
function downloadRunSheet(bookingId: string): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;border:0;opacity:0;';
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      try { iframe.remove(); } catch { /* ignore */ }
    };
    const fallbackTab = () => { try { window.open(`/sheet/${bookingId}?download=1`, '_blank'); } catch { /* ignore */ } };
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return;
      if (e.data === 'gdc:sheet-pdf-done') {
        finish();
        // A beat so the browser's download has fully kicked off before we yank
        // the iframe out from under it.
        setTimeout(cleanup, 1500);
      } else if (e.data === 'gdc:sheet-pdf-fail') {
        finish();
        cleanup();
        fallbackTab();
      }
    };
    window.addEventListener('message', onMsg);
    iframe.src = `/sheet/${bookingId}?download=1&embed=1`;
    document.body.appendChild(iframe);
    // Safety net: if the iframe never reports back (never loaded, script error),
    // fall back to the visible tab so the DJ still gets their PDF.
    setTimeout(() => { if (!settled) { finish(); cleanup(); fallbackTab(); } }, 9000);
  });
}

export interface BuildStepsCtx {
  booking: UpcomingBooking;
  taxPct: number;
  archive: boolean;
  payments: BookingPayment[];
  canPro: boolean;
  planner: BookingPlannerSummary | undefined;
  /** Days before the event the planner is due (users.planner_lead_days). Used
   *  to flag a sent-but-unfinished planner RED "Past Due" once that date passes.
   *  Optional — defaults to 14 for callers that don't compute it (admin view). */
  plannerLeadDays?: number;
  riderEnabled: boolean;
  guestlistEnabled: boolean;
  onAddHost: (() => void) | undefined;
  onEdit: (() => void) | undefined;
  overrides: Record<string, boolean>;
  signedOverride: boolean;
  isCancelled: boolean;
  depositRow: BookingPayment | null;
  cstatus: string | null;
  needsContract: boolean;
  hasHostContact: boolean;
  canRequestDeposit: boolean;
  everHadContract: boolean;
  runContract: (a: ContractAction) => void;
  openRequest: (kind?: 'deposit' | 'balance') => void;
  cancelRequest: (paymentId: string) => void;
  /** Mark a specific (new-balance) payment row paid in full. Optional so the
   *  module and BookingRow can land in either order without a red build. */
  markBalancePaid?: (paymentId: string) => void;
  // Re-email the host the pay link for an unpaid deposit/balance request. Capped
  // 3 per 24h server-side. Optional so this module and BookingRow can land in
  // either order without a red build.
  sendReminder?: (paymentId: string) => Promise<void> | void;
  sendReceipt: (kind: 'deposit' | 'balance') => Promise<void> | void;
  // Optional so this module and BookingRow can be committed in either order
  // without a red build (the site deploys only on green).
  downloadReceipt?: (kind: 'deposit' | 'balance') => Promise<void> | void;
  // Phase 2: open the Edit Receipt modal for a PAID deposit/balance. Optional for
  // the same land-in-either-order reason.
  editReceipt?: (kind: 'deposit' | 'balance') => void;
  // Whether a receipt has already been emailed for each kind — drives the menu
  // label ("Send receipt" first time, "Re-send receipt" afterwards).
  depositReceiptSent?: boolean;
  balanceReceiptSent?: boolean;
  toggleStep: (key: string, next: boolean) => Promise<void> | void;
  setMethodsOpen: (v: boolean) => void;
  plannerBusy: boolean;
  plannerErr: string | null;
  setPlannerErr: (v: string | null) => void;
  setSendOpen: (v: boolean) => void;
  setRiderChooserOpen: (v: boolean) => void;
  savedRiders: NamedRider[];
  riderSent: boolean;
  requestPlanner: () => Promise<void> | void;
  // Retract a sent planner (DELETE /api/planner/request). Owns its own confirm —
  // a stronger one once the host has started filling it out. Optional for
  // land-in-either-order safety with BookingRow.
  cancelPlanner?: () => Promise<void> | void;
  resendRider: () => Promise<void> | void;
  sendNamedRider: (r: NamedRider) => Promise<void> | void;
  bookingTotalWithTax: (b: UpcomingBooking, taxPct: number) => number | null;
  // Spin a stage circle for the duration of an async action (e.g. a download
  // building its PDF): the caller owns busyKey, so it sets the ring on `key`
  // until the promise settles. Optional for land-in-either-order safety.
  spinDownload?: (key: string, run: () => Promise<unknown>) => void;
}

export function buildBookingSteps(ctx: BuildStepsCtx): { steps: PipelineStep[]; rowValue: number | null } {
  const { booking, taxPct, archive, payments, canPro, plannerLeadDays = 14, planner, riderEnabled, guestlistEnabled, onAddHost, onEdit, overrides, signedOverride, isCancelled, depositRow, cstatus, needsContract, hasHostContact, canRequestDeposit, everHadContract, runContract, openRequest, cancelRequest, markBalancePaid, sendReminder, sendReceipt, downloadReceipt, editReceipt, depositReceiptSent, balanceReceiptSent, toggleStep, setMethodsOpen, plannerBusy, plannerErr, setPlannerErr, setSendOpen, setRiderChooserOpen, savedRiders, riderSent, requestPlanner, cancelPlanner, resendRider, sendNamedRider, bookingTotalWithTax, spinDownload } = ctx;
  // Download the Planner & Playlist, spinning the Planner stage circle (via the
  // row's busyKey) for the whole time the PDF is being built in the hidden
  // iframe — the ring clears the moment the download is about to start.
  const downloadPlanner = () => {
    if (spinDownload) spinDownload('song_list', () => downloadRunSheet(booking.id));
    else void downloadRunSheet(booking.id);
  };
  // Receipt menu label — first send says "Send receipt", later sends "Re-send".
  const depRcptLabel = depositReceiptSent ? 'Re-send receipt' : 'Send receipt';
  const balRcptLabel = balanceReceiptSent ? 'Re-send receipt' : 'Send receipt';
  const steps: PipelineStep[] = [];
  /*
    MANUAL BOOKINGS CAN HAVE A CONTRACT — this used to be `!booking.is_manual`,
    full stop, so the step never rendered for one no matter what.

    That wasn't a decision, it was a leftover. The expanded panel has offered
    "Review & Send Contract" on manual bookings this whole time (it gates on
    booking_type, which for a manual booking is the DJ's own type — always
    true). So you could send one; the strip just refused to ever say so. And
    because the exclusion ignored `cstatus` too, a manual booking's Contract
    column stayed a dash after sending, after signing, forever.

    NO hasHostContact GATE HERE, deliberately — I had one and it was wrong for
    the same reason the grayscale icon was wrong. A dash means "this stage does
    not apply to this booking". On a DJ who requires contracts, a contract very
    much applies; it's blocked, which is a different thing. Hiding the icon
    answered a question the DJ wasn't asking ("is there a contract stage?") and
    stayed silent on the one they were ("why can't I send it?").

    The step shows. The recipient gate lives in the caption and the dropdown —
    see `blockedNoHost` below — where it can name the problem and hand over the
    fix instead of just not being there.
  */
  const blockedNoHost = !!booking.is_manual && !hasHostContact;
  if (needsContract || !!cstatus || everHadContract || overrides.contract) {
    const trulySigned = cstatus === 'signed' || signedOverride;
    const isDone = trulySigned || !!overrides.contract;
    const cState: StepState =
      isDone ? 'done'
      : (cstatus === 'cancelled' || cstatus === 'voided' || cstatus === 'declined') ? 'void'
      : (cstatus === 'awaiting_client' || cstatus === 'awaiting_dj') ? 'pending'
      : 'todo';
    // Contract is the one step the DJ can ACT on, so its label is a verb until
    // it's done. Not a status readout competing with the check — an instruction
    // that disappears once there's nothing left to do:
    //
    //   nothing sent yet / cancelled -> "Send contract"    (yellow, actionable)
    //   sent, waiting on a signature -> "Contract pending" (yellow, in flight)
    //   signed or marked complete    -> "Contract"         (green + check)
    //
    // Cancelled deliberately reads "Send contract" rather than a red dead-end:
    // the next move is to send a new one, which is what the panel below says.
    // 'Pending' means SENT and waiting on the client — awaiting_client only.
    // awaiting_dj is the opposite situation: the contract exists but the DJ
    // hasn't signed it yet, so it has NOT gone out. Lumping the two together
    // put "Contract pending" on bookings where nothing had been sent and the
    // DJ was the one holding it up — telling them to wait for someone else.
    const awaiting = cstatus === 'awaiting_client';
    const cLabel = isDone ? 'Contract' : awaiting ? 'Contract pending' : 'Send contract';
    steps.push({
      key: 'contract',
      label: cLabel,
      state: cState,
      icon: 'doc',
      // Overridable only when it isn't genuinely signed (can't un-sign a real one).
      overridable: !trulySigned,
      done: isDone,
      // Done via the manual "Mark Complete" toggle rather than a real signature.
      manualComplete: !!overrides.contract && !trulySigned,
      color: isDone ? NEON : AMBER,
      // ONE vocabulary across all four columns — see PIPE_SLOTS:
      //   not sent -> "Not sent"
      //   sent     -> "Pending"
      //   done     -> no caption; the green check is the word.
      //
      // The captions used to be per-column verbs ("Send", "Request"), which
      // meant each column had its own dialect and you had to learn four. A
      // shared vocabulary means you read the row once and know every column.
      //
      // 'awaiting' is awaiting_client ONLY. awaiting_dj means the contract
      // exists but the DJ hasn't signed it — it has NOT gone out, so it reads
      // "Not sent" and must not claim to be pending on someone else.
      // Contract shows the word "Complete" under the icon once it's done (the
      // other columns let the green check speak for itself, but the DJ asked for
      // the contract to say it outright).
      // A declined contract reads "Declined" under the icon (not "Not Sent"),
      // until the DJ sends a new one — at which point contract_status moves to
      // awaiting_* and the caption follows.
      caption: isDone ? 'Complete' : cstatus === 'declined' ? 'Declined' : awaiting ? 'Pending' : 'Not Sent',
      // The dropdown offers what's actually possible RIGHT NOW:
      //
      //   signed        -> Download contract. Not "Review & send" — that
      //                    invited overwriting an agreement both sides signed.
      //   sent, pending -> Resend (client lost the email) or Cancel (void it
      //                    and start again). Sending a second contract behind
      //                    the first is how a client signs the wrong one.
      //   not sent yet  -> Review & send.
      //
      // Archive is read-only apart from downloading what was signed. Roles that
      // can't send contracts (assistants) get the same read-only treatment.
      actions: archive
        ? (trulySigned
            ? [
                { label: '\u2b07 Download contract', run: () => runContract('download') },
                { label: '\u2b07 Download audit log', run: () => runContract('download-audit') },
              ]
            : [])
        : trulySigned
          ? [
              { label: '\u2b07 Download contract', run: () => runContract('download') },
              // The audit log is the proof: who signed, from what IP, when.
              // It's the half of a signed contract that matters if the client
              // ever says "that wasn't me" — and it was buried in the panel.
              { label: '\u2b07 Download audit log', run: () => runContract('download-audit') },
            ]
          // Marked complete by hand: the DJ has said this stage is settled,
          // usually because it happened off-platform. Everything else here
          // contradicts that — cancelling a contract they've called done,
          // or handing out a sign-as-the-client link for an agreement that's
          // already agreed. The only honest option left is "Mark not
          // complete", which the override block below owns.
          : isDone
            ? []
            : awaiting
              ? [
                  { label: 'Re-send contract', run: () => runContract('resend') },
                  // The DocuSeal email is the single point of failure in this
                  // whole flow — spam folder, typo'd address, corporate filter
                  // — and the DJ finds out by the contract never coming back.
                  // The link works regardless of whether the email landed.
                  { label: 'Copy link to contract', run: () => runContract('copy-link') },
                  { label: 'Cancel contract', run: () => runContract('cancel'), danger: true },
                ]
              // Nobody to send it to — offer the fix, not the dead end.
              // "Review & send" here walks the DJ through picking a template
              // and signing it, and only then does prepare come back with
              // NO_CLIENT_EMAIL. All that work to be told there's no recipient.
              : !canPro
                // Subscription lapsed → no NEW contracts. Everything above this
                // branch (download, audit log, resend, copy link) still runs, so
                // a contract already sent stays fully obtainable — only creating
                // and sending a fresh one needs an active plan. Renewing restores
                // sending.
                ? [{ label: 'Renew to send contracts', run: () => { window.location.href = '/subscribe'; } }]
                : blockedNoHost
                  ? (onAddHost || onEdit
                      ? [{ label: 'Add host details…', run: (onAddHost || onEdit) as () => void }]
                      : [])
                  : [{ label: 'Review & send contract', run: () => runContract('open') }],
      // Named here rather than left to an absent button. The step is visible
      // precisely so it CAN say this.
      hint: (!canPro && !archive && !trulySigned && !isDone && !awaiting)
        ? 'Renew your subscription to send new contracts. Contracts already sent stay downloadable.'
        : blockedNoHost && !archive
          ? 'Add host email and name to send contract.'
          : undefined,
    });
  }
  // Payment step — shown when a deposit is part of THIS booking's pipeline,
  // greyed until it's settled. Two ways in:
  //
  //   1. the booking was created with a deposit (its own frozen snapshot), or
  //   2. money has already been requested on it.
  //
  // A DJ who doesn't take deposits never sees this icon at all — the pipeline
  // only shows the stages that booking actually has. And the gate reads the
  // BOOKING's snapshot, never the live setting: switching deposits on today
  // must not make last month's bookings sprout a step they never had. Same
  // freeze rule as requires_contract and tax_pct.
  //
  // Overridable, like the contract step — for money handled outside the app.
  //
  // The override marks the STAGE done; it never fabricates a payment row or an
  // amount. That distinction matters: the rails cap below a typical deposit
  // (unverified Venmo stops at $299.99/week), so partials are routine, and the
  // ledger below must keep showing what actually arrived — $299.99/$600 — even
  // while the strip says the stage is handled. Confirming an amount still
  // belongs to the details panel; this is only "stop asking me about it".
  /**
   * The Value column — what this booking is worth, tax included.
   *
   * Tax-INCLUSIVE on purpose: Value is what the client owes and what the
   * invoice will say. Bookings with no tax on them show the plain agreed rate,
   * because for those the rate IS the total — that's not an inconsistency in
   * the column, it's an accurate description of two different bookings.
   *
   * This was `booking.total_with_tax ?? counter_rate ?? ...`, which read the
   * frozen snapshot blind. See bookingTotalWithTax: on a renegotiated booking
   * that snapshot is stale, and the row would have quoted a different total
   * from the details panel opening directly beneath it.
   */
  const rowValue: number | null = bookingTotalWithTax(booking, taxPct);

  /*
    A booking that came through the app carries a frozen deposit snapshot
    (deposit_pct / deposit_amount) written at creation from the DJ's settings.
    That snapshot is what makes the Deposit step exist at all.

    A MANUAL booking has neither — the add form doesn't write a single deposit
    field (grep deposit_pct: / deposit_amount: — the insert payload has none).
    So `bookingHasDeposit` was false forever and the Deposit column was a dash
    on every manual booking, with no way to ask for money on a gig you'd typed
    in yourself.

    So: the step exists on every manual booking, host details or not. It was
    gated on hasHostContact and that was the same mistake as hiding the contract
    icon — a dash claims the stage doesn't apply, when really it's blocked. You
    can always ask for money on a gig you typed in yourself; you just need
    somewhere to send the request. That's the caption's job (see the hint and
    the "Add host details…" action below), not the column's.

    There's no snapshot to suggest an amount from — suggestedDeposit is null and
    the request modal opens blank — which is correct: nobody ever agreed a
    deposit percentage on this booking, so the DJ types what they actually want.
  */
  // A deposit is part of THIS booking only when one was actually configured at
  // booking time (a non-zero % or amount frozen from the DJ's booking settings).
  // If the DJ's settings took no deposit, deposit_pct/amount are null or 0 — so
  // the deposit column falls through to the "Not Required" placeholder rather
  // than showing Pending/Skipped. is_manual alone no longer forces a deposit:
  // a manual booking with no deposit configured isn't required to have one.
  const bookingHasDeposit =
    (booking.deposit_pct != null && Number(booking.deposit_pct) > 0)
    || (booking.deposit_amount != null && Number(booking.deposit_amount) > 0);
  // Only the DEPOSIT rows, not every payment on the booking.
  //
  // This step used to read `payments` whole. That was fine while deposit was
  // the only money column — but Invoice is its own column now, and an invoice
  // is a `kind: 'balance'` row sitting in the same array. Left as it was, a
  // sent-but-unpaid invoice would have dragged the DEPOSIT icon back out of
  // green: `payments.every(settled)` would go false because of a row that has
  // nothing to do with the deposit. The two columns have to read their own
  // rows or they lie about each other.
  const depositPays = payments.filter((p) => p.kind === 'deposit');
  // Render the deposit column only when a deposit is actually part of this
  // booking: a real deposit payment, a configured deposit, or a hand "mark
  // paid". NOT the auto-skip flag alone — on a booking that took no deposit,
  // requesting the balance sets deposit_skipped, which would otherwise show
  // "Skipped" instead of the correct "Not Required" placeholder.
  if (depositPays.length > 0 || bookingHasDeposit || overrides.deposit) {
    const settled = (p: BookingPayment) => p.status === 'paid' || p.status === 'waived';
    // .every() is true for an empty array — a deposit that exists on the
    // booking but has never been requested would read as PAID. Require a row
    // before anything can be "done".
    const reallySettled = depositPays.length > 0 && depositPays.every(settled);
    // Skipped: the DJ is going straight to the balance and won't collect a
    // deposit. Only meaningful while nothing was actually paid — a real payment
    // outranks a skip.
    const depositRealPaidNow = depositPays.reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);
    // Skipped is DERIVED, not only stored: once a balance has been requested
    // and no deposit money was collected, the deposit is effectively skipped —
    // the DJ billed the whole thing. Deriving it (rather than relying on the
    // stored flag) also covers bookings whose balance predates the flag. The
    // manual "Skip deposit" button still sets the override for the no-balance
    // case. A deposit with real money collected is never auto-skipped.
    // Balance is "in play" when a balance payment row exists (requested or paid)
    // OR the DJ manually marked the balance/invoice complete (overrides.invoice)
    // — e.g. paid in full in cash with no separate deposit. In both cases a
    // deposit that never went out is moot, so it reads as skipped rather than a
    // stuck "Not sent". (Previously only a real balance ROW triggered this, so a
    // manually-marked-paid balance left the deposit sitting on "Not sent".)
    const balanceRequested = payments.some((p) => p.kind === 'balance') || !!overrides.invoice;
    // The deposit's "skipped" state must NOT ride on the manual balance-complete
    // toggle (overrides.invoice): otherwise flipping the balance paid ↔ not paid
    // would silently flip the deposit too. Only an actual balance request row or
    // the explicit "Skip deposit" override skips it.
    // A balance that's been requested OR marked paid (manual "mark paid" sets
    // overrides.invoice, which records no balance row) means the DJ billed the
    // whole thing — so a deposit that was never collected reads as skipped, not
    // a stuck "Not sent". Only when no deposit money actually came in.
    // A deposit the DJ marked complete BY HAND (overrides.deposit — cash, etc.)
    // is NOT skipped: it was collected, just outside the app. Billing/marking the
    // balance must leave it reading "Paid", never flip it to "Skipped".
    const depositSkipped = !reallySettled && !overrides.deposit && depositRealPaidNow <= 0
      && (!!overrides.deposit_skipped || payments.some((p) => p.kind === 'balance') || !!overrides.invoice);
    // ...or the DJ marked it done by hand, for money that never went through
    // the app: cash on the night, a bank transfer, a client who paid before
    // any of this existed. The override says "this stage is handled" — it does
    // NOT invent a payment row or an amount, so the ledger stays honest about
    // what it actually saw.
    const allDone = reallySettled || !!overrides.deposit || depositSkipped;
    // Three states, same shape as Contract: a verb while there's something to
    // do, the stage's name once it's done.
    //
    //   nothing requested -> "Request deposit"   (amber — your move)
    //   requested, unpaid -> "Deposit requested" (amber — it's out there)
    //   settled           -> "Deposit"           (green + check)
    //
    // Note what's NOT here: 'Paid'. It reads as settled-in-full while
    // amount_paid might be $299.99 of $600 — the rails cap below a typical
    // deposit, so partials are routine. The real numbers live in the ledger
    // below, which is the only place with room to be accurate.
    // 'Partially paid' is its own state, not a rounding of 'requested'. The
    // rails force it — unverified Venmo caps at $299.99/week against a typical
    // $600 deposit — so a client sending it in two goes is the normal path, not
    // an edge case. A DJ seeing "Deposit requested" on money that's half in has
    // no idea anything arrived.
    const anyPartial = depositPays.some((p) => Number(p.amount_paid || 0) > 0 && !settled(p));
    const pLabel = depositSkipped
      ? 'Deposit skipped'
      : allDone
      ? 'Deposit'
      : anyPartial
        ? 'Partially paid'
        : depositRow
          ? 'Deposit requested'
          : 'Request deposit';

    // The numbers, for the dropdown. Deposit rows only — same reason as
    // depositPays above: totalling every payment would have this line report
    // the deposit and the invoice added together as if they were one ask.
    const paidSoFar = depositPays.reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);
    const askedFor = depositPays.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const currency = booking.currency || 'USD';
    steps.push({
      // 'deposit', not 'payment': /api/bookings/status-override whitelists
      // ['contract','deposit','song_list'] and rejects anything else, so the
      // step key has to be the one the server already trusts.
      key: 'deposit',
      label: pLabel,
      state: allDone ? 'done' : 'todo',
      icon: 'money',
      // Same rule as the contract step: you can't un-do something real. If the
      // rows genuinely settled, the dropdown is gone — otherwise a DJ could
      // "mark not complete" on money that actually arrived and the strip would
      // contradict the ledger sitting right beneath it.
      // Also: once a balance has been requested or marked paid, the deposit
      // stage is locked — a hand-marked deposit can't be "un-marked" while the
      // balance is in play (that would reopen a settled step mid-collection).
      // "Mark Not Paid" returns only after the balance request is cancelled or
      // the balance itself is marked not paid (both clear `balanceRequested`).
      overridable: !reallySettled && !depositSkipped && !(!!overrides.deposit && balanceRequested),
      done: allDone,
      // The rail the DJ recorded this deposit paid with (receipt_overrides), so
      // the strip can show that brand's logo beside "Paid".
      paidRail: allDone ? ((booking as { receipt_overrides?: Record<string, { method?: string } | null> }).receipt_overrides?.deposit?.method ?? null) : null,
      // Done via the manual "Mark Complete" toggle — not a real (or partial)
      // payment in the ledger, and not the skip state.
      manualComplete: !!overrides.deposit && !reallySettled && !depositSkipped,
      // Amber until settled. It was grey on the theory that an unpaid deposit
      // isn't the DJ's problem — but "Request deposit" plainly is their move,
      // and a request sitting unpaid is one they can chase. Grey said "nothing
      // to see here" about the money the booking exists to collect.
      color: depositSkipped ? MUTED : allDone ? NEON : AMBER,
      // Same problem the contract had: "asked for and waiting" looks exactly
      // like "never asked" if all you have is an icon. A partial says so
      // outright, because half the money arriving is the normal path here (an
      // unverified Venmo caps at $299.99/week against a typical deposit) and a
      // DJ reading "Requested" on money that's half in has been misled.
      // Deposit is the one column that shows a NUMBER instead of a word, the
      // moment there is a number to show:
      //
      //   nothing requested        -> "Not sent"      amber
      //   requested, nothing in    -> "Pending"       amber
      //   part of it landed        -> "$300/$600"     amber — not total
      //   all of it landed         -> "$600/$600"     neon  — total
      //
      // This replaces "Part paid", which was true but useless: it told a DJ
      // money had arrived without telling them how much, so they had to open
      // the dropdown to learn the one fact they wanted. The fraction says the
      // same thing and answers the question in the same glance. Partials are
      // routine here — an unverified Venmo caps at $299.99/week against a
      // typical deposit — so this is the normal case, not an edge case.
      //
      // The denominator is what was ASKED for, so "$600/$600" still reads as
      // settled-in-full rather than as an amount floating with no context.
      //
      // allDone IS CHECKED FIRST, and that ordering is the whole point.
      //
      // The bug it fixes: this used to branch on `depositRow` first and reach
      // 'Pending' whenever paidSoFar was 0 — but there are two settled states
      // where no money ever arrives:
      //   • WAIVED. `settled` counts 'waived', so the badge goes green while
      //     amount_paid stays 0.
      //   • marked complete by hand, for money that landed outside the app.
      // Both produced a green check AND the word "Pending" in the same cell.
      // The badge was reading the status, the caption was reading the payments,
      // and nothing was checking they agreed.
      //
      // Done means done. Show the fraction if there are real amounts to show,
      // otherwise say nothing and let the check carry it — "$0/$0" on a waived
      // deposit would be a lie about money that was never owed.
      // A STATE WORD, never a dollar amount — Not Sent / Pending / Paid /
      // Skipped. (The received/asked figures live in the dropdown's info line
      // below, where there's room to be precise.)
      caption: depositSkipped
        ? 'Skipped'
        : allDone
        ? 'Paid'
        : depositRow
          ? (confirmedRail(depositRow) === 'cash' ? 'Pending/Cash'
             : confirmedRail(depositRow) === 'check' ? 'Pending/Check'
             : 'Pending')
          : 'Not Sent',
      // Shown at the top of the dropdown, above the actions. When the deposit
      // was auto-skipped because the balance was requested for the whole amount,
      // the menu is otherwise empty (no actions) — so this note is the only thing
      // that explains WHY the stage says "Skipped". Otherwise, once money has
      // been asked for, report received/asked.
      // Payments are always whole-or-none, so the "$X of $Y received" figure
      // added nothing. Instead, when the host has confirmed a trackable rail,
      // name it ("Payment Method: Cash/Check"); otherwise show nothing.
      info: (depositSkipped && balanceRequested)
        ? 'Skipped — the full balance is being collected, so no separate deposit is taken.'
        : confirmedRail(depositRow) === 'cash' ? 'Payment Method: Cash'
        : confirmedRail(depositRow) === 'check' ? 'Payment Method: Check'
        : undefined,
      // The gate, said out loud — and there are TWO of them now, so it has to
      // say the right one. Telling a DJ to sign a contract on a manual booking
      // that has no contract is worse than saying nothing.
      //
      //   manual, no host contact -> nobody to send it to
      //   real booking, unsigned  -> no agreement yet
      //
      // Either way the menu used to enforce the rule by simply not rendering
      // the item, which tells the DJ nothing. They see "Not sent", open the menu
      // to send it, and find Payment options and Mark complete — no button, no
      // reason, no next step. An invisible rule reads as a broken app.
      // Same terse voice as the contract hint next to it — two blockers in the
      // same row shouldn't sound like they were written by different people.
      hint: (!depositRow && !canRequestDeposit && !archive)
        ? (blockedNoHost
            ? 'Add host email and name to request deposit.'
            : 'Contract must be signed to request deposit.')
        : undefined,
      // A deposit MARKED COMPLETE by hand offers only "Mark not complete" — the
      // way to undo it. Requesting/skipping/payment-options don't apply to a
      // stage the DJ has already declared handled; they come back the moment
      // it's un-marked.
      // A deposit MARKED COMPLETE by hand offers only "Mark not complete".
      // A SKIPPED deposit offers only "Undo skip" (and nothing if it was
      // skipped because a balance is already out — there's no undoing then).
      // Otherwise the normal request/skip/payment-options set.
      actions: archive
        ? []
        : !!overrides.deposit
        // Deposit HAND-marked complete (e.g. cash): no request workflow applies,
        // but a receipt was/can be sent for it, so offer the receipt actions
        // (Edit / Re-send / Download) alongside the "Mark Not Paid" toggle.
        ? [
            ...(editReceipt ? [{ label: 'Edit receipt', run: () => editReceipt('deposit') }] : []),
            { label: depRcptLabel, run: () => sendReceipt('deposit') },
            { label: 'Download receipt', run: () => downloadReceipt?.('deposit') },
          ]
        : depositSkipped
        ? (balanceRequested
            ? []
            : [{ label: 'Undo skip', run: () => toggleStep('deposit_skipped', false) }])
        : [
            // Only until it's been asked for. A second deposit request on the
            // same booking is two rows for one payment, and the ledger would
            // start double-counting what's owed.
            ...(!depositRow && canRequestDeposit && !payments.some((pp) => pp.kind === 'balance')
              ? [{ label: 'Request deposit', run: () => openRequest('deposit') }]
              : []),
            // Skip: go straight to the balance, no deposit collected. Only
            // before anything is requested, and (like Request) manager+ only.
            ...(!depositRow && canRequestDeposit && !payments.some((pp) => pp.kind === 'balance')
              ? [{ label: 'Skip deposit', run: () => toggleStep('deposit_skipped', true) }]
              : []),
            // Naming a problem without offering the fix just moves the dead end
            // one click later. This opens the Add/Edit Manual Booking modal.
            ...(blockedNoHost && (onAddHost || onEdit)
              ? [{ label: 'Add host details…', run: (onAddHost || onEdit) as () => void }]
              : []),
            // The rails the client will be offered — only before a request has
            // gone out (after that the request already carries them).
            ...(sendReminder && depositRow && depositRow.status !== 'paid' && depositRow.status !== 'waived' ? [{ label: 'Send reminder', run: () => { void sendReminder(depositRow.id); } }] : []), ...(depositRow && Number(depositRow.amount_paid || 0) <= 0 && depositRow.status !== 'paid' && depositRow.status !== 'waived' ? [{ label: 'Copy payment link', run: () => { navigator.clipboard?.writeText(`${window.location.origin}/pay/${depositRow.id}`).catch(() => {}); } }] : []), ...(depositRow && Number(depositRow.amount_paid || 0) <= 0 && depositRow.status !== 'paid' && depositRow.status !== 'waived' ? [{ label: 'Cancel request', run: () => cancelRequest(depositRow.id), danger: true }] : []), ...(!depositRow ? [{ label: 'Payment options', run: () => setMethodsOpen(true) }] : []),
            // A genuinely PAID deposit (real money settled) can have its receipt
            // re-sent, downloaded, or edited. Edit opens the receipt-only editor.
            ...(reallySettled && editReceipt ? [{ label: 'Edit receipt', run: () => editReceipt('deposit') }] : []),
            ...(reallySettled ? [{ label: depRcptLabel, run: () => sendReceipt('deposit') }, { label: 'Download receipt', run: () => downloadReceipt?.('deposit') }] : []),
          ],
    });
  }

  // ── DJ Rider (club/bar) ─ takes the song_list column for club. Opens the
  //   customize-and-send modal; only when the DJ turned the rider on.
  if (booking.booking_type === 'club' && riderEnabled && !archive) {
    steps.push({
      key: 'song_list',
      label: 'DJ Rider — customize & send to host',
      state: riderSent ? 'done' : 'todo',
      icon: 'music',
      overridable: false,
      done: riderSent,
      color: riderSent ? NEON : AMBER,
      // Status, not the rail's name: matches Contract/Deposit/Balance, which all
      // read Not Required / Not Sent / Sent rather than repeating their label.
      caption: riderSent ? 'Sent' : 'Not Sent',
      actions: [
        ...savedRiders.map((r) => ({ label: `Send "${r.name}"`, run: () => sendNamedRider(r) })),
        { label: 'Rider portal', run: () => setRiderChooserOpen(true) },
        ...(riderSent ? [{ label: 'Resend rider', run: () => resendRider() }] : []),
      ],
    });
  }

  // ── Guest List (club/bar) ─ the rightmost column, after Balance. ──
  if (booking.booking_type === 'club' && guestlistEnabled && !archive) {
    // The host confirming the guest list is the "it's out and settled" signal —
    // the only sent/back state we track for the list.
    const guestlistDone = !!booking.guestlist_confirmed_at;
    steps.push({
      key: 'guestlist',
      label: 'Guest List — add names & send to host',
      state: guestlistDone ? 'done' : 'todo',
      icon: 'doc',
      overridable: false,
      done: guestlistDone,
      color: guestlistDone ? NEON : AMBER,
      // Status, not the rail's name — matches the other columns.
      caption: guestlistDone ? 'Sent' : 'Not Sent',
      actions: [{ label: 'Open guest list', run: () => { window.location.href = `/guestlist-edit/${booking.id}`; } }],
    });
  }

  // ── Planner & Playlist ──────────────────────────────────────────────────
  //
  // MOBILE ONLY. A club booking has no first dance, no bridal party and no run
  // of show, so the step isn't pushed at all and the cell renders a dash —
  // which is the honest reading: not "nothing has happened yet", but "this
  // doesn't apply here". Club gets its own system (spec §1).
  //
  // The colour moved MUTED → AMBER the moment this shipped. It was grey
  // *because* there was nothing to do; now there is, and grey would make the
  // one column the DJ can act on look like the one they can't.
  if (booking.booking_type !== 'club') {
    const pstatus = planner?.status || booking.planner_status || null;
    const overridden = !!overrides.song_list;

    // The fraction and percent answered. total can be 0 if the snapshot has no
    // visible fields — then there's no meaningful percent to show.
    const frac = planner && planner.total > 0
      ? `${planner.answered}/${planner.total}`
      : null;
    const pct = planner && planner.total > 0
      ? Math.round((planner.answered / planner.total) * 100)
      : null;

    // "Done" (green check) means 100% answered, or a DJ manual override. A
    // SUBMITTED-but-partly-filled planner is NOT done: it stays AMBER — percent
    // and the yellow dot in yellow — right up until every question is answered,
    // so the DJ can see there's still info to chase even after the client hit
    // Send. Only at 100% does it flip to the green check.
    const done = pct === 100 || overridden;

    const state: StepState =
      done ? 'done'
      : (pct !== null || !!pstatus) ? 'pending'
      : 'todo';

    // PAST DUE: a planner that went out and isn't finished, now past its due
    // date (event date − the DJ's planner lead days). Turns the stage RED and
    // the caption reads "<pct>%/PAST DUE" (or just "PAST DUE" with no percent).
    let plannerPastDue = false;
    if (!done && (pstatus || pct !== null) && booking.event_date) {
      const due = new Date(`${booking.event_date}T12:00:00`);
      due.setDate(due.getDate() - plannerLeadDays);
      due.setHours(0, 0, 0, 0);
      const today = new Date(); today.setHours(0, 0, 0, 0);
      plannerPastDue = due.getTime() < today.getTime();
    }

    // Percent is the caption whenever a planner exists (amber until 100%). An
    // override with no planner behind it reads as 100%. Otherwise Not sent.
    // A sent planner shows its fill percent (amber circle) until it's finished —
    // 0% through 99% all read as in-progress/waiting on the host. Past due turns it
    // RED ("<pct>%/PAST DUE"). A DJ/host completion reads 100%.
    const caption =
      overridden ? '100%'
      : plannerPastDue ? (pct !== null ? `${pct}%/PAST DUE` : 'PAST DUE')
      : pct !== null ? `${pct}%`
      : pstatus === 'sent' ? 'Pending'
      : 'Not Sent';

    const plannerUrl = planner ? `/planner/${planner.id}` : null;

    steps.push({
      key: 'song_list',
      // Matches the column heading. `label` is the icon's title attribute — the
      // tooltip you get hovering it — so if it says "Playlist" while the header
      // above says "Planner & Playlist", they read as two different things.
      label:
        done ? 'Planner & Playlist'
        : pstatus ? 'Planner & Playlist sent, not finished'
        : 'Planner & Playlist not requested',
      state,
      icon: 'music',
      overridable: true,
      done,
      // Marked complete by hand rather than the host actually finishing it 100%.
      manualComplete: overridden && pct !== 100,
      color: done ? NEON : AMBER,
      caption,
      info: plannerErr
        ? undefined
        : (pct !== null && !done ? `${pct}% complete` : undefined),
      // plannerErr wins the hint when there is one — it's the newest thing that
      // happened and the only one the DJ hasn't read yet.
      //
      // The wording changes once a planner exists. "Add host email and name to
      // send planner" is false on a booking where the planner went out last
      // week and the DJ has since cleared the email — it's already sent; what's
      // blocked is sending it AGAIN.
      //
      // Pro is checked BEFORE the host gate: telling a free DJ to go and fill
      // in host details, and then refusing them anyway, wastes their time on
      // the wrong problem.
      hint: plannerErr
        ? plannerErr
        : blockedNoHost
          ? (planner
              ? 'Add host email and name to resend. The link still works.'
              : 'Add host email and name to send planner.')
          : undefined,
      // Two buttons, one name. It's the Planner & Playlist throughout — "Open"
      // to view/fill it, "Download" to get the PDF. No "run sheet" jargon.
      //
      //   · Open Planner & Playlist  — the live page, once one exists.
      //   · Download Planner & Playlist — ALWAYS here, at every stage. Even
      //     blank/not-sent, the sheet page renders from the template, so the DJ
      //     can download a blank to fill by hand or email. ?download=1 makes it
      //     download on open — one click, no dialog.
      actions: archive
        // Past Bookings: the night has happened, but the Planner & Playlist is a
        // record the DJ still needs — to open what the client filled in or to
        // download the run sheet as a PDF. Sending/resending is gone (the event
        // is over), but Open + Download stay. Download always works: /sheet
        // renders from the template even when no planner was ever sent.
        ? [
            ...(planner
              ? [{ label: 'Open Planner & Playlist', run: () => { if (plannerUrl) window.open(plannerUrl, '_blank', 'noopener,noreferrer'); } }]
              : []),
            { label: 'Download', run: () => { downloadPlanner(); } },
          ]
        : planner
          ? [
              { label: 'Open Planner & Playlist', run: () => { if (plannerUrl) window.open(plannerUrl, '_blank', 'noopener,noreferrer'); } },
              // Download only exists once a planner has been sent — before that
              // there's no specific planner to render. Builds the PDF in a hidden
              // iframe (no flashing tab) and spins the stage circle; see
              // downloadPlanner / downloadRunSheet.
              { label: 'Download', run: () => { downloadPlanner(); } },
              // Copy survives the host gate — the planner exists and the link is
              // live, and a DJ whose client lost it needs to hand it over by text.
              // Only Resend needs a recipient, so only Resend goes.
              {
                label: 'Copy link',
                run: () => {
                  if (!plannerUrl) return;
                  // The absolute url — the DJ is copying this to text it to a
                  // client, and "/planner/abc" pasted into Messages is not a link.
                  const abs = `${window.location.origin}${plannerUrl}`;
                  navigator.clipboard?.writeText(abs).catch(() => {});
                },
              },
              // Sending the planner stays available on an existing booking even
              // after the subscription lapses (alongside Open, Download and Copy)
              // — only NEW contracts are gated by an active plan.
              ...(blockedNoHost
                ? (onAddHost || onEdit
                    ? [{ label: 'Add host details…', run: (onAddHost || onEdit) as () => void }]
                    : [])
                : [{ label: plannerBusy ? 'Sending…' : 'Send reminder email', run: requestPlanner }]),
              // Retract the sent planner — back to "Not sent" so a different one
              // can go out. Destructive (the client's answers go with it), so the
              // handler confirms, and confirms harder once they've started.
              ...(cancelPlanner
                ? [{ label: 'Cancel Planner', run: () => { cancelPlanner(); }, danger: true }]
                : []),
            ]
          : blockedNoHost
              ? (onAddHost || onEdit
                  ? [{ label: 'Add host details…', run: (onAddHost || onEdit) as () => void }]
                  : [])
              // Opens the modal — the whole choose-a-planner, preview, customise
              // and send flow.
              : [{ label: 'Send Playlist/Planner', run: () => { setPlannerErr(null); setSendOpen(true); } }],
    });
  }

  // ── Invoice ─────────────────────────────────────────────────────────────
  //
  // A RECEIPT, not a demand. It confirms money that has already arrived, which
  // is why it's the last column and why it can't do anything on its own: it
  // reacts to the deposit column to its left.
  //
  // 'balance' is the existing payment kind for it — PaymentsBlock already
  // labels kind:'balance' as "Invoice" and already gates sending one on the
  // deposit being settled (canSendInvoice). This column reads the same rows so
  // the two can't disagree.
  //
  // Five states, and the gate is the interesting one: with no deposit settled
  // there is nothing to write a receipt about, so the cell is a dash rather
  // than a button that would open a menu offering nothing.
  {
    const settledP = (p: BookingPayment) => p.status === 'paid' || p.status === 'waived';
    const balancePays = payments.filter((p) => p.kind === 'balance');
    const depositSettled = !depositRow || settledP(depositRow);
    // A deposit that's out but unpaid blocks a balance request — the DJ must
    // settle it or cancel it first (server enforces this too). A deposit that
    // was never requested doesn't block; the balance just absorbs it.
    const depositPending = payments.some((p) => p.kind === 'deposit'
      && (p.status === 'requested' || p.status === 'pending_confirmation')
      && Number(p.amount_paid || 0) <= 0);
    const balanceRow = balancePays[0] || null;
    const balanceSettled = balancePays.length > 0 && balancePays.every(settledP);
    // At least one balance payment actually settled — stays true even after a
    // fresh unpaid "new balance" row is added alongside it (which would make the
    // every()-based balanceSettled flip to false).
    const anyBalanceSettled = balancePays.some(settledP);
    // Money has landed somewhere — a deposit that settled, or a balance that
    // did. Before that, a receipt has nothing to describe.
    const anyMoneyIn =
      (!!depositRow && settledP(depositRow)) || anyBalanceSettled || !!overrides.invoice;
    const doneRaw = balanceSettled || !!overrides.invoice;

    // ── NEW BALANCE AFTER A PRICE INCREASE ─────────────────────────────────
    // Once the balance is paid in full, a later price INCREASE leaves an
    // outstanding remainder (current total − everything collected). The step
    // reopens showing "Paid / New Balance" so the DJ can bill just the delta —
    // the payments route already computes a balance request as total − paid, so
    // Request New Balance asks for exactly the remainder. A price DECREASE never
    // creates a new balance: an overpaid booking simply stays paid (no refund).
    const currentTotal = bookingTotalWithTax(booking, taxPct) ?? Number(booking.total_with_tax ?? 0);
    // What was collected. Real payment rows are exact; a balance/deposit marked
    // paid BY HAND records no amount, so we fall back to balance_settled_total —
    // the total stamped when the balance last settled (payment, waive, or manual
    // "mark paid"). That snapshot is what a later price increase is diffed
    // against, so the new-balance delta is right for hand-paid bookings too.
    const settledSnap = (booking as { balance_settled_total?: number | null }).balance_settled_total;
    const rowCollected = payments.reduce((s, p) => s + Number(p.amount_paid || 0), 0);
    const collected = settledSnap != null ? Math.max(rowCollected, Number(settledSnap)) : rowCollected;
    // "Paid in full" = a real settled balance OR the balance was hand-marked paid
    // (invoice override / a settled-total snapshot exists).
    const wasPaidInFull = (anyBalanceSettled && collected > 0) || (!!overrides.invoice && collected > 0) || settledSnap != null;
    const newBalanceDue = Math.round((currentTotal - collected) * 100) / 100;
    // The fresh, still-unpaid balance request the DJ sent to collect the delta.
    const unpaidBalanceRow = balancePays.find((p) => !settledP(p) && Number(p.amount_paid || 0) <= 0) || null;
    const hasNewBalance = wasPaidInFull && newBalanceDue > 0.009;
    const newBalanceRequested = hasNewBalance && !!unpaidBalanceRow;
    // In the new-balance state the step is NOT done — money is still owed.
    const done = doneRaw && !hasNewBalance;
    if (!isCancelled || balanceRow || anyMoneyIn) {
      const currency = balanceRow ? (booking.currency || 'USD') : (booking.currency || 'USD');
      steps.push({
        key: 'invoice',
        label: hasNewBalance ? 'Paid / New Balance' : done ? 'Balance' : balanceRow ? 'Balance sent' : 'Send balance',
        state: done ? 'done' : 'todo',
        icon: 'money',
        overridable: !balanceSettled && !hasNewBalance,
        done,
        // Rail this balance was recorded paid with, for the "Paid" logo.
        paidRail: (done && !hasNewBalance) ? ((booking as { receipt_overrides?: Record<string, { method?: string } | null> }).receipt_overrides?.balance?.method ?? null) : null,
        newBalanceDue: hasNewBalance ? newBalanceDue : undefined,
        color: done ? NEON : AMBER,
        // Same vocabulary as the rest: Not sent / Pending / check.
        //
        // (This is the column that was briefly bare. That was right when the
        // icon greyed out until done — dim carried the state. Once the icon is
        // always full colour, a receipt with no check and no word looks
        // identical whether it's gone out or not, and invoice becomes the one
        // column you can't read.)
        // Same vocabulary as the rest: Not sent / Pending / check — plus the
        // new-balance states (a price rose after paid-in-full).
        caption: hasNewBalance
          ? (newBalanceRequested ? 'New balance sent' : 'New Balance')
          : done ? 'Paid'
          : balanceRow
            ? (confirmedRail(balanceRow) === 'cash' ? 'Pending/Cash'
               : confirmedRail(balanceRow) === 'check' ? 'Pending/Check'
               : 'Pending')
            : 'Not Sent',
        info: hasNewBalance
          ? `${fmtMoney(collected, currency)} paid · ${fmtMoney(newBalanceDue, currency)} new balance due`
          : confirmedRail(balanceRow) === 'cash' ? 'Payment Method: Cash'
          : confirmedRail(balanceRow) === 'check' ? 'Payment Method: Check'
          : undefined,
        // New balance takes over the whole action list when present: Request New
        // Balance → (once sent) Mark New Balance Paid + copy link + cancel. When
        // it's marked paid the payments route auto-sends a receipt reflecting the
        // NEW total. Past Bookings: no "Request balance" workflow — just send or
        // resend the invoice. If an invoice was NEVER sent (no balanceRow),
        // "Send invoice" stays available even after the balance is marked
        // complete — the DJ may have been paid in cash but still owes the client
        // a receipt. Once an invoice exists, "Resend invoice" only shows while
        // it's still unpaid. Once settled, the DJ can resend/download the receipt.
        actions: hasNewBalance
          ? (newBalanceRequested
              ? [
                  { label: 'Mark New Balance Paid', run: () => markBalancePaid?.(unpaidBalanceRow!.id) },
                  ...(sendReminder ? [{ label: 'Send reminder', run: () => { void sendReminder!(unpaidBalanceRow!.id); } }] : []),
                  ...(Number(unpaidBalanceRow!.amount_paid || 0) <= 0
                    ? [{ label: 'Copy payment link', run: () => { navigator.clipboard?.writeText(`${window.location.origin}/pay/${unpaidBalanceRow!.id}`).catch(() => {}); } }]
                    : []),
                  { label: 'Cancel request', run: () => cancelRequest(unpaidBalanceRow!.id), danger: true },
                ]
              : [{ label: 'Request New Balance', run: () => openRequest('balance') }])
          : archive
          ? [
              // Once the balance is marked paid, there is nothing left to bill
              // — only the receipt actions. The billing action appears only while
              // it's still unpaid: "Request balance" if none was ever sent (incl.
              // after a paid balance is marked NOT paid), "Resend invoice" if a
              // request exists but hasn't settled.
              ...(!done
                  ? (!balanceRow
                      ? [{ label: 'Request balance', run: () => openRequest('balance') }]
                      : [{ label: 'Resend invoice', run: () => openRequest('balance') }])
                  : []),
              // Cancel an unpaid balance request — same as the deposit's cancel:
              // clears the request, logs it, and emails the host a cancellation
              // notice (handled by /api/payments cancel-request for any kind).
              ...(!done && balanceRow && Number(balanceRow.amount_paid || 0) <= 0 && !balanceSettled
                  ? [{ label: 'Cancel request', run: () => cancelRequest(balanceRow.id), danger: true }]
                  : []),
              ...(done
                  ? [
                      ...(editReceipt ? [{ label: 'Edit receipt', run: () => editReceipt('balance') }] : []),
                      { label: balRcptLabel, run: () => sendReceipt('balance') },
                      { label: 'Download receipt', run: () => downloadReceipt?.('balance') },
                    ]
                  : []),
            ]
          : [...((balanceRow || done) ? [] : [{ label: 'Request balance', run: () => openRequest('balance'), disabled: depositPending, title: depositPending ? 'Settle or cancel the pending deposit first.' : undefined }]), ...(done ? [...(editReceipt ? [{ label: 'Edit receipt', run: () => editReceipt('balance') }] : []), { label: balRcptLabel, run: () => sendReceipt('balance') }, { label: 'Download receipt', run: () => downloadReceipt?.('balance') }] : []), ...(sendReminder && balanceRow && !done && !balanceSettled ? [{ label: 'Send reminder', run: () => { void sendReminder(balanceRow.id); } }] : []), ...(balanceRow && !done && Number(balanceRow.amount_paid || 0) <= 0 && !balanceSettled ? [{ label: 'Copy payment link', run: () => { navigator.clipboard?.writeText(`${window.location.origin}/pay/${balanceRow.id}`).catch(() => {}); } }] : []), ...(balanceRow && !done && Number(balanceRow.amount_paid || 0) <= 0 && !balanceSettled ? [{ label: 'Cancel request', run: () => cancelRequest(balanceRow.id), danger: true }] : []), ...(!balanceRow && !done ? [{ label: 'Payment options', run: () => setMethodsOpen(true) }] : [])],
        // Why "Request balance" is missing: a deposit is still out and unpaid.
        hint: (!hasNewBalance && !archive && !balanceRow && !done && depositPending)
          ? 'Settle or cancel the pending deposit first, then request the full balance.'
          : undefined,
      });
    }
  }

  /*
   * "NOT REQUIRED" PLACEHOLDERS.
   *
   * A stage the DJ turned OFF in their pipeline settings — no contract required,
   * no deposit, rider or guest list not enabled — used to leave a bare dash. A
   * dash reads as "doesn't apply / nothing here", but the DJ may still decide to
   * deploy that stage on a one-off booking. So instead of a dash the cell shows
   * the greyed stage icon with a "Not Required" caption and a dropdown whose
   * action opens that stage's normal setup/send flow. If they never touch it,
   * it just sits there quietly saying the stage isn't part of this pipeline.
   *
   * Live bookings only. On Past Bookings (archive) or a cancelled night there's
   * nothing to deploy, so those keep the plain dash.
   */
  if (!archive && !isCancelled) {
    const has = (k: string) => steps.some((s) => s.key === k);
    const isClub = booking.booking_type === 'club';
    const addHost = onAddHost || onEdit;

    // Contract — off when the DJ doesn't require one for this booking.
    if (!has('contract')) {
      steps.push({
        key: 'contract', label: 'Contract — not required for this booking',
        state: 'todo', icon: 'doc', overridable: false, done: false,
        color: MUTED, caption: 'Not Required',
        actions: !canPro
          ? [{ label: 'Renew to send contracts', run: () => { window.location.href = '/subscribe'; } }]
          : blockedNoHost
            ? (addHost ? [{ label: 'Add host details…', run: addHost as () => void }] : [])
            : [{ label: 'Review & send contract', run: () => runContract('open') }],
        hint: blockedNoHost ? 'Add host email and name to send a contract.' : undefined,
      });
    }

    // Deposit — off when the DJ takes no deposit on this booking.
    if (!has('deposit')) {
      // Once the balance has been requested, a deposit no longer makes sense —
      // drop the "Request deposit" action from the Not-Required dropdown.
      const balanceRequested = payments.some((p) => p.kind === 'balance') || !!overrides.invoice;
      // The balance is already SETTLED when a balance payment landed (paid /
      // waived) or the DJ marked it complete by hand. With no deposit required
      // and the balance fully paid there is nothing left to collect, so the
      // deposit dropdown offers NO actions — just a note saying so. Previously
      // it still showed "Payment options", inviting an action that can't apply.
      const balanceSettled = payments.some((p) => p.kind === 'balance' && (p.status === 'paid' || p.status === 'waived'))
        || !!overrides.invoice;
      steps.push({
        key: 'deposit', label: 'Deposit — not required for this booking',
        state: 'todo', icon: 'money', overridable: false, done: false,
        color: MUTED, caption: 'Not Required',
        actions: balanceSettled
          ? []
          : blockedNoHost
            ? (addHost ? [{ label: 'Add host details…', run: addHost as () => void }] : [])
            : (canRequestDeposit && !balanceRequested)
              ? [
                  { label: 'Request deposit', run: () => openRequest('deposit') },
                  { label: 'Payment options', run: () => setMethodsOpen(true) },
                ]
              : [{ label: 'Payment options', run: () => setMethodsOpen(true) }],
        hint: balanceSettled
          ? 'Balance paid in full — no deposit needed.'
          : blockedNoHost
            ? 'Add host email and name to request a deposit.'
            : balanceRequested
              ? undefined
              : !canRequestDeposit
                ? 'Contract must be signed to request a deposit.'
                : undefined,
      });
    }

    // DJ Rider (club/bar) — off when the DJ hasn't enabled the rider.
    if (isClub && !has('song_list')) {
      steps.push({
        key: 'song_list', label: 'DJ Rider — not enabled',
        state: 'todo', icon: 'music', overridable: false, done: false,
        color: MUTED, caption: 'Not Required',
        actions: [
          ...savedRiders.map((r) => ({ label: `Send "${r.name}"`, run: () => sendNamedRider(r) })),
          { label: 'Rider portal', run: () => setRiderChooserOpen(true) },
        ],
      });
    }

    // Guest list (club/bar) — off when the DJ hasn't enabled the guest list.
    if (isClub && !has('guestlist')) {
      steps.push({
        key: 'guestlist', label: 'Guest List — not enabled',
        state: 'todo', icon: 'doc', overridable: false, done: false,
        color: MUTED, caption: 'Not Required',
        actions: [{ label: 'Open guest list', run: () => { window.location.href = `/guestlist-edit/${booking.id}`; } }],
      });
    }
  }

  /**
   * Cancelled: strip every way to act on the row, in one place.
   *
   * Making a cancelled booking behave as `archive` emptied `actions`, but
   * `overridable` is decided per-step from the step's OWN state (is it signed,
   * is it settled) and never consulted archive at all — so "Mark complete"
   * survived, and with it the chevron, on a booking that isn't happening.
   *
   * Rather than thread the check through four step builders and hope the fifth
   * one remembers, the whole list is neutered here after it's built. `info` and
   * `hint` deliberately survive: the DJ can still open a cancelled row and read
   * what was paid or what stage it reached. Reading is not acting.
   */
  // Past Bookings (archive): the night has happened. Balance is the ONLY stage
  // still markable — the DJ may have been paid outside the app, so they can
  // mark the balance complete. Every other stage is read-only (no "Mark
  // complete"); its download / open / send-invoice actions still stand.
  if (archive) {
    for (const st of steps) { if (st.key !== 'invoice') st.overridable = false; }
  }

  if (isCancelled) {
    // Money ACTUALLY collected on a booking that was later cancelled. A kept
    // deposit/balance is still real income (Finance counts it) until the DJ
    // marks it refunded — so those two icons stay clickable with a refund toggle
    // even though every other action is stripped.
    const depositCollected = payments.some((p) => p.kind === 'deposit'
      && (p.status === 'paid' || p.status === 'waived' || Number(p.amount_paid || 0) > 0)) || !!overrides.deposit;
    const balanceCollected = payments.some((p) => p.kind === 'balance'
      && (p.status === 'paid' || p.status === 'waived' || Number(p.amount_paid || 0) > 0)) || !!overrides.invoice;
    const depositRefunded = !!overrides.deposit_refunded;
    const balanceRefunded = !!overrides.balance_refunded;
    for (const st of steps) {
      // DOWNLOADS SURVIVE. Everything else on a cancelled booking is an action
      // on a night that isn't happening — but a signed contract is a record,
      // not a plan. Both cancellation emails tell the parties that cancelling
      // does NOT void it, so the DJ has to be able to retrieve the thing we
      // just told them still stands. Same for the audit log, which is the
      // proof of who signed and when.
      //
      // My first version cleared actions wholesale and took Download with it,
      // which meant the app said "this contract still applies" and then hid it.
      st.actions = (st.actions ?? []).filter((a) => a.label.includes('Download'));
      st.overridable = false;

      // Refund toggle on a kept deposit — once refunded, Finance stops counting
      // it and the cell reads "Refunded".
      if (st.key === 'deposit' && depositCollected) {
        st.actions = [
          ...st.actions,
          depositRefunded
            ? { label: 'Mark deposit not refunded', run: () => toggleStep('deposit_refunded', false) }
            : { label: 'Mark deposit refunded', run: () => toggleStep('deposit_refunded', true) },
        ];
        if (depositRefunded) { st.caption = 'Refunded'; st.color = MUTED; }
      }
      // Same for a kept balance.
      if (st.key === 'invoice' && balanceCollected) {
        st.actions = [
          ...st.actions,
          balanceRefunded
            ? { label: 'Mark balance not refunded', run: () => toggleStep('balance_refunded', false) }
            : { label: 'Mark balance refunded', run: () => toggleStep('balance_refunded', true) },
        ];
        if (balanceRefunded) { st.caption = 'Refunded'; st.color = MUTED; }
      }
    }
  }
  return { steps, rowValue };
}
