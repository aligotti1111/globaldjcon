'use client';

// BookingRow — lifted out of UpcomingBookingsClient unchanged.
//
// One line in the month list: date, time, event, value, the four pipeline
// columns, the actions menu, and the chevron that expands BookingDetails
// underneath it. The request/payment-options modals live here too, because
// this is the component that already holds userId, payments and the
// onPaymentsChange callback.
//
// ColumnHeaders and PIPE_SLOTS ship alongside it on purpose: the header cells
// and the row cells share one track list, and separating them is how a column
// ends up existing in one and not the other.

import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import ShareBookingButton from './ShareBookingButton';
import { MOB_EVENT_TYPE_LABELS } from '../[slug]/mobileBookingForm';
import styles from './upcomingBookings.module.css';
import type { UpcomingBooking, BookingPayment, BookingPlannerSummary } from './page';
import dynamic from 'next/dynamic';
import { ConfirmDialog, PaymentMethodsModal } from './RowModals';
import { type PaymentMethod, usableMethods, METHOD_TYPES } from '@/lib/paymentMethods';
import { useSendActions } from './hooks/useSendActions';
import FlyerSlot from './FlyerSlot';
import BookingDetails from './BookingDetails';
// These modals only mount when the DJ opens them, so they're lazy-loaded to
// keep each booking row's chunk small on the Upcoming Bookings list.
const RequestPaymentModal = dynamic(() => import('./RequestPaymentModal'), { ssr: false });
const PlannerSendModal = dynamic(() => import('./PlannerSendModal'), { ssr: false });
const RiderSendModal = dynamic(() => import('./RiderSendModal'), { ssr: false });
const EditReceiptModal = dynamic(() => import('./EditReceiptModal'), { ssr: false });
import {
  MOBILE_EVENT_TYPES, NEON,
  fmtMoney, getDateParts, formatTimeRange,
  type ContractAction,
} from './shared';
import PipelineStrip from './pipeline/PipelineStrip';
import PipelineHero from './pipeline/PipelineHero';
import { buildBookingSteps } from './pipeline/buildSteps';

// Capitalize the first letter of each word for menu labels, WITHOUT lowercasing
// the rest — so acronyms like "DJ" survive. "Request balance" -> "Request Balance".

// The small brand glyph for each manual rail — the same marks the settings
// grid and the invoice use, so a DJ sees the exact icons the client will.
// ───────────────────────────────────────────────────────────────────────
// BookingRow — single-line summary for one booking in the month list.
// ───────────────────────────────────────────────────────────────────────


/**
 * What a booking is worth, tax included — the number the client actually owes.
 *
 * WHY THIS EXISTS RATHER THAN JUST READING total_with_tax:
 * total_with_tax is a FROZEN SNAPSHOT written when the booking was created. If
 * the price changed afterwards — an accepted counter, an edited manual rate —
 * the snapshot still describes the OLD price and is simply wrong.
 *
 * The expanded details panel already knows this and recomputes when the
 * snapshot has gone stale. The row header did not: it read total_with_tax
 * blindly, so a renegotiated booking would show one total on the row and a
 * different one in the panel that opens directly underneath it. Two numbers,
 * same booking, six pixels apart.
 *
 * This is that same logic, extracted, so the two cannot drift.
 *
 * The freeze rule still holds throughout: a stale snapshot is recomputed using
 * the booking's OWN frozen tax_pct, never the DJ's current tax settings.
 * Changing your tax rate today must never re-price a booking you agreed in
 * March. Only legacy rows with no snapshot at all (tax_pct null) fall back to
 * the live settings pct, with the old whole-dollar rounding they were made with.
 *
 * Returns null when there's no agreed price at all (a manual add with no rate).
 * Null renders as empty — zero is a price, "we never said" isn't.
 */
function bookingTotalWithTax(
  booking: UpcomingBooking,
  liveTaxPct: number,
): number | null {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const agreed = booking.counter_rate ?? booking.quoted_rate ?? booking.offer_amount ?? null;
  if (agreed == null) return null;

  const snapTaxPct = booking.tax_pct != null ? Number(booking.tax_pct) : null;
  const snapTaxAmount = booking.tax_amount != null ? Number(booking.tax_amount) : null;
  const snapTotal = booking.total_with_tax != null ? Number(booking.total_with_tax) : null;

  // The pre-tax base the snapshot was computed on. "Fresh" = it still matches
  // the current agreed price, so the stored amounts are the truth.
  const snapBase = (snapTaxAmount != null && snapTotal != null)
    ? round2(snapTotal - snapTaxAmount)
    : null;
  const snapshotFresh =
    snapBase != null && Math.abs(Number(agreed) - snapBase) < 0.005;
  if (snapshotFresh) return snapTotal;

  const effTaxPct = snapTaxPct ?? liveTaxPct;
  if (!(effTaxPct > 0)) return round2(Number(agreed));
  const tax = snapTaxPct != null
    ? round2((Number(agreed) * effTaxPct) / 100)
    : Math.round((Number(agreed) * effTaxPct) / 100);
  return round2(Number(agreed) + tax);
}

/**
 * The status columns, left to right — the order a booking actually moves
 * through, and the reason every row lines up with the one above it.
 *
 * This is the layout contract: the header cells and the row cells both read
 * it, so a column can't exist in one and not the other. Each key must match a
 * step key exactly; a typo here silently blanks that column for every booking
 * on the page, which reads as "no contracts exist" rather than as a bug.
 *
 * WHY 'accepted' IS GONE: it was the first column and it was green on every
 * single row, because a booking can't be on this page without being booked. A
 * column that never varies isn't information — it was spending a quarter of the
 * width to tell you nothing.
 *
 * WHY 'invoice' IS LAST: it's a receipt. It cannot do anything until money has
 * actually landed, so it can only ever react to the deposit column to its left.
 * Its position is the sequence.
 *
 * 'deposit' (not 'payment') and 'song_list' (not 'playlist') because
 * /api/bookings/status-override whitelists ['contract','deposit','song_list']
 * server-side and rejects anything else. The key is what the server already
 * trusts; the column header is what the DJ reads. They don't have to match.
 */
const PIPE_SLOTS = ['contract', 'deposit', 'song_list', 'invoice', 'guestlist'] as const;

/**
 * Column headings, in PIPE_SLOTS order. Rendered by ColumnHeaders.
 *
 * "Planner & Playlist" is 18 characters against a 96px track, so it wraps —
 * deliberately, and it breaks at the ampersand's space, which is the break you'd
 * choose anyway. No <br> needed: .colHeads is align-items:end, so the two-line
 * heading bottom-aligns with the single-line ones and the row of headings still
 * sits on one baseline.
 */
const PIPE_HEADS: Record<(typeof PIPE_SLOTS)[number], string> = {
  contract: 'Contract',
  deposit: 'Deposit',
  song_list: 'Planner & Playlist',
  invoice: 'Balance',
  guestlist: 'Guest List',
};


// Column order per DJ type. Club/bar puts the Rider (song_list slot) BEFORE
// Deposit; mobile keeps Planner & Playlist in its original position.
function pipeSlotsFor(djType: 'club' | 'mobile'): readonly (typeof PIPE_SLOTS)[number][] {
  return djType === 'club'
    ? (['contract', 'song_list', 'deposit', 'invoice', 'guestlist'] as const)
    : (['contract', 'deposit', 'song_list', 'invoice'] as const);
}

/**
 * The column headers, repeated under every month heading.
 *
 * Repeated, not rendered once at the top: a month of bookings is taller than a
 * viewport, and headers you've scrolled past are headers that aren't doing
 * their job. Costs one row per month.
 *
 * Shares .row's grid via the --row-cols custom property rather than repeating
 * the track list, because two copies of nine widths drift apart the first time
 * anyone touches one of them.
 */
export function ColumnHeaders({ djType }: { djType: 'club' | 'mobile' }) {
  return (
    <div className={styles.colHeads} aria-hidden="true">
      <span>Date</span>
      {djType === 'club' && <span />}
      <span>Time</span>
      <span>Event</span>
      {/* Status columns are labelled INSIDE each cell (Contract / Deposit / …),
          so the header leaves those tracks blank — no duplicate labels. The
          empty spans keep the header aligned to the row's track list. */}
      {pipeSlotsFor(djType).map((k) => <span key={k} />)}
      {/* Two empty cells: the actions track and the chevron track. Unlabelled
          on purpose — "Actions" over a column that's blank on most rows is
          noise — but they MUST be here. The header shares .row's track list,
          so a missing cell doesn't leave a gap at the end, it shifts every
          heading one column left and silently mislabels the whole table. */}
      <span />
      <span />
    </div>
  );
}

import { canSendContracts, canRequestDeposit as roleCanRequestDeposit, canSettings, type ActingRole } from '@/lib/acting';

export default function BookingRow({
  booking, djType, userId, actingRole = 'owner', clubDepositPct, taxPct, djZip = null, djCity = null, djState = null, requireContract, archive: archiveProp, payments, onPaymentsChange, onMutated, canPro, plannerLeadDays = 14, autoDepositReceipt = true, autoBalanceReceipt = true, planner, onPlannerChange, overlaps, onDelete, onEdit, onAddHost, riderEnabled = false, guestlistEnabled = false, showNewActivity = false, defaultOpen = false,
}: {
  booking: UpcomingBooking;
  /** Only the "New activity" sort highlights the changed stage; By Date and
   *  Recently Booked show the row plainly. */
  showNewActivity?: boolean;
  /** Deep link (?open=<bookingId>) — expand this row and scroll to it on load.
   *  Used by the header notification bell when an item is clicked. */
  defaultOpen?: boolean;
  djType: 'club' | 'mobile';
  userId: string;
  actingRole?: ActingRole;
  clubDepositPct: number;
  taxPct: number;
  djZip?: string | null;
  djCity?: string | null;
  djState?: string | null;
  requireContract: boolean;
  archive?: boolean;
  payments: BookingPayment[];
  onPaymentsChange: (bookingId: string, rows: BookingPayment[]) => void;
  /** Ask the server page to re-read this booking so the booking LOG (derived
   *  from server-stamped timestamps) reflects the action just taken. Optimistic
   *  state updates the badges; only a refresh brings the new timestamps. */
  onMutated?: () => void;
  /** Tier 2. A courtesy so the row doesn't offer what the server will refuse. */
  canPro: boolean;
  plannerLeadDays?: number;
  autoDepositReceipt?: boolean;
  autoBalanceReceipt?: boolean;
  /** The booking's planner, or undefined if one was never requested. */
  planner?: BookingPlannerSummary;
  onPlannerChange: (bookingId: string, row: BookingPlannerSummary) => void;
  overlaps?: boolean;
  onDelete?: () => void;
  onEdit?: () => void;
  /**
   * Opens the SAME modal as onEdit, but scrolled to Host Details with the name
   * field focused and the block called out.
   *
   * A separate prop rather than a flag on onEdit because the two are different
   * intents that happen to share a form: the pencil means "change something",
   * this means "the thing blocking me is in there somewhere".
   */
  onAddHost?: () => void;
  /** Club/bar: the DJ has enabled the rider — show its pipeline step. */
  riderEnabled?: boolean;
  /** Club/bar: the DJ has enabled the guest list. */
  guestlistEnabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  // Deep link from the notification bell: open this booking's card and scroll
  // it into view when defaultOpen turns true (set once the ?open= param is read).
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!defaultOpen) return;
    setExpanded(true);
    const t = setTimeout(() => {
      wrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
    return () => clearTimeout(t);
  }, [defaultOpen]);
  // Set true when the details panel's live DocuSeal check confirms the contract
  // is actually signed (covers rows whose stored status is still 'awaiting').
  const [signedOverride, setSignedOverride] = useState(false);
  // Manual step overrides (booking.status_overrides) — DJ can mark a step done
  // when it was handled outside the app. Optimistic UI + persisted via the API.
  const [overrides, setOverrides] = useState<Record<string, boolean>>(() => {
    const o = (booking as { status_overrides?: unknown }).status_overrides;
    return o && typeof o === 'object' ? { ...(o as Record<string, boolean>) } : {};
  });
  // Which step's mark-complete dropdown is open (by key), or null — plus the
  // viewport position to render it at (fixed, so the card's overflow can't clip it).
  const [menuOpenKey, setMenuOpenKey] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  /**
   * The button the open menu belongs to.
   *
   * The menu is position:fixed — i.e. positioned in VIEWPORT coordinates — from
   * a getBoundingClientRect() taken at the moment of the click. That rect is a
   * photograph, not a subscription: scroll one pixel and the row moves while
   * the menu stays exactly where it was, until it's floating in the middle of
   * somebody else's booking with no visible relationship to the icon it
   * belongs to.
   *
   * Fixed IS the right choice here — the menu has to escape .rowWrap's
   * `overflow: hidden` — but it has to re-anchor. Keeping the element lets the
   * effect below recompute against the live rect. Same pattern HeaderDjMenu
   * already uses, and for the same reason.
   */
  const menuBtnRef = useRef<HTMLElement | null>(null);

  // ── Cancellation request ───────────────────────────────────────────
  // A booked date belongs to two people. Either can ASK to cancel; only the
  // other one can agree to it. Until they do, nothing about this booking
  // changes — which is why this state is separate from booking.status.
  const [cancelState, setCancelState] = useState<{
    status: string | null;
    requestedBy: string | null;
    reason: string | null;
  }>(() => ({
    status: (booking as { cancel_status?: string | null }).cancel_status ?? null,
    requestedBy: (booking as { cancel_requested_by?: string | null }).cancel_requested_by ?? null,
    reason: (booking as { cancel_reason?: string | null }).cancel_reason ?? null,
  }));
  const [cancelFormOpen, setCancelFormOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelErr, setCancelErr] = useState<string | null>(null);
  const [cancelConfirming, setCancelConfirming] = useState(false);
  // Set after declining, so the DJ is pointed at the phone rather than the app.
  const [declinedJustNow, setDeclinedJustNow] = useState(false);
  // A note the DJ can add when answering a host's cancellation request — it's
  // emailed to the host with the accept/decline notice.
  const [cancelNote, setCancelNote] = useState('');

  /**
   * Cancelled per the server row, OR cancelled by the DJ a moment ago in this
   * session. The second half matters: after accepting, `booking.status` is
   * still 'approved' until the next page load, and a row that keeps offering
   * "Send contract" on a booking you just cancelled is how you send one.
   */
  const isCancelled = booking.status === 'cancelled' || cancelState.status === 'accepted';

  /**
   * A cancelled booking is read-only, and "read-only" already exists in this
   * component: it's what `archive` means. Rather than add a second flag and
   * then chase every button that forgot to check it, a cancelled row simply IS
   * archive here — every `actions: archive ? [] : [...]`, every hint, every
   * override toggle goes quiet for free.
   *
   * There is nothing to do about a night that isn't happening. Sending a
   * contract for it, or chasing a deposit on it, is worse than useless.
   */
  const archive = archiveProp || isCancelled;

  // A manual booking that has actually been sent to a host email has a second
  // party now, so it behaves like an app booking for deletion: it can only be
  // CANCELLED (with host confirmation), never hard-deleted.
  const sentToHost = booking.is_manual
    && !!((booking as { host_email_sent_at?: string | null }).host_email_sent_at);

  // Does this manual booking have a host attached (an email we can notify)?
  const hasHostEmail = !!booking.host_email
    || !!((booking as { host_email_sent_at?: string | null }).host_email_sent_at);
  // An AGREED (signed) contract on the booking. Only then does cancelling a
  // manual booking require the host's approval — otherwise the DJ cancels it
  // directly and we just email the host that it was cancelled.
  const contractAgreed = booking.contract_status === 'signed'
    || booking.contract_status === 'completed'
    || !!booking.contract_signed_at
    || !!(booking.status_overrides && booking.status_overrides.contract);

  async function postCancel(payload: Record<string, unknown>) {
    setCancelBusy(true);
    setCancelErr(null);
    try {
      const res = await fetch('/api/bookings/cancel-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: booking.id, ...payload }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Something went wrong.');
      onMutated?.();
      return json as { cancel_status: string };
    } catch (e) {
      setCancelErr(e instanceof Error ? e.message : 'Something went wrong.');
      return null;
    } finally {
      setCancelBusy(false);
    }
  }

  // Re-anchor the open menu to its button on scroll and resize.
  // Capture phase (the `true`) matters: a scroll inside any ancestor container
  // doesn't bubble, so a listener on window without it never fires and the menu
  // silently detaches again in exactly the case that's hardest to notice.
  useEffect(() => {
    if (!menuOpenKey) return;
    function compute() {
      const el = menuBtnRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      {
          const MENU_W = 210;
          const left = Math.min(Math.max(8, r.left), window.innerWidth - MENU_W - 8);
          setMenuPos({ top: r.bottom + 6, left });
        }
    }
    compute();
    window.addEventListener('scroll', compute, true);
    window.addEventListener('resize', compute);
    return () => {
      window.removeEventListener('scroll', compute, true);
      window.removeEventListener('resize', compute);
    };
  }, [menuOpenKey]);
  // The pipeline's contract actions live here (BookingRow), but the portal and
  // the send/resend/cancel/download handlers are all owned by BookingDetails,
  // which only exists while the row is expanded.
  //
  // Rather than duplicate any of it up here — two copies of ContractPortal, or
  // a second cancelContract(), is two sources of truth and two places to fix a
  // bug — expand the row and hand Details a ONE-SHOT action. Details runs it
  // and clears the flag immediately, so closing the portal doesn't bounce it
  // straight back open.
  const [contractAction, setContractAction] = useState<ContractAction | null>(null);
  const roleCanContract = canSendContracts(actingRole);
  const roleCanMoney = roleCanRequestDeposit(actingRole); // request/cancel deposit
  // Editing the DJ's saved payment options (Venmo/Cash App/PayPal accounts) is
  // OWNER-ONLY \u2014 no teammate, not even admin/manager, may change where money
  // lands. Money ACTIONS (request/cancel) stay manager+.
  const roleCanEditPaymentOptions = actingRole === 'owner';
  // SENDING a cancellation request is OWNER-ONLY (it can end a committed
  // booking). Teammates never see the "Request cancellation" button; the server
  // also rejects the request action for non-owners.
  const roleCanRequestCancel = actingRole === 'owner';
  // Role-locking for the step dropdowns: show every option an admin would see,
  // but grey out (disable) the ones this role can't use, with a hover tooltip.
  // NB: these must match the exact labels buildSteps emits. If you rename a menu
  // label there, update it here too or the role lock silently stops applying.
  const MONEY_LOCK_LABELS = new Set(['Request deposit', 'Skip deposit', 'Undo skip', 'Request balance', 'Resend invoice', 'Request New Balance', 'Mark New Balance Paid', 'Cancel Request']);
  const CONTRACT_LOCK_LABELS = new Set(['Re-send contract', 'Cancel contract', 'Add host details\u2026', 'Review & send contract', '\u2b07 Download contract', '\u2b07 Download audit log']);
  function actionLocked(label: string): boolean {
    if (label === 'Payment options') return !roleCanEditPaymentOptions;
    if (MONEY_LOCK_LABELS.has(label)) return !roleCanMoney;
    // Copy link is a read-only convenience (it copies a URL, changes nothing),
    // so every role — including Assistant — may use it.
    if (CONTRACT_LOCK_LABELS.has(label)) return !roleCanContract;
    return false;
  }
  function overrideLockedFor(key: string): boolean {
    if (key === 'contract') return !roleCanContract;
    if (key === 'deposit' || key === 'invoice') {
      if (!roleCanMoney) return true;
      // Once a price change is submitted (awaiting the host), the deposit can't be
      // marked unpaid — the amounts are in flux until the host confirms the new
      // price. Unlocks again once there's no pending price change.
      if (key === 'deposit' && (booking.pending_change_cols || []).includes('price')) return true;
      return false;
    }
    return false;
  }
  function runContract(a: ContractAction) {
    if (!roleCanContract) return;
    setExpanded(true);
    setContractAction(a);
  }

  // ── Deposit dropdown ──────────────────────────────────────────────────
  // Both modals live here rather than in PaymentsBlock (two components down)
  // because BookingRow already holds userId, payments and onPaymentsChange —
  // everything needed to post the request and fold the new row into state.
  const [reqOpen, setReqOpen] = useState(false);
  // Themed confirm dialog (replaces window.confirm so it matches the site).
  const [confirmModal, setConfirmModal] = useState<{ title: string; body: string; okLabel: string; cancelLabel?: string; danger?: boolean; amountPrompt?: { label: string; initial?: string; currency?: string }; onOk: (amount?: number) => void } | null>(null);
  // Phase 2 — Edit Receipt modal target (which paid stage's receipt is open).
  const [editReceiptKind, setEditReceiptKind] = useState<'deposit' | 'balance' | null>(null);
  const [reqAmount, setReqAmount] = useState('');
  // What the receipt will actually show for the stage being requested, so the
  // modal can warn the DJ when they type a different Amount and show how the
  // receipt figure should read. { amount: the receipt figure, total, collected }.
  const [reqExpected, setReqExpected] = useState<{ amount: number; total: number; collected: number } | null>(null);
  const [reqBusy, setReqBusy] = useState(false);
  // Which pipeline cell is mid-flight right now (sending a request/receipt or
  // building a download). Purely a transient spinner-ring cue on that icon —
  // it does NOT touch the stage's real state, caption, or colors; when the call
  // settles this clears and the icon looks exactly as before. Money stages map
  // deposit→'deposit', balance→'invoice' (the balance slot's key).
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const moneySlot = (k: 'deposit' | 'balance') => (k === 'balance' ? 'invoice' : 'deposit');
  const [reqErr, setReqErr] = useState<string | null>(null);
  const [methodsOpen, setMethodsOpen] = useState(false); const [reqKind, setReqKind] = useState<'deposit' | 'balance'>('deposit');
  // The rails the client will actually be offered — shown as icons in the
  // request box so the DJ sees what they're sending before they send it.
  const [reqMethods, setReqMethods] = useState<PaymentMethod[]>([]);
  const [reqCardReady, setReqCardReady] = useState(false);
  const [reqPaypalReady, setReqPaypalReady] = useState(false);
  useEffect(() => {
    // Load when the box opens, and RELOAD whenever the payment-methods editor
    // closes on top of it — so hitting Edit, changing rails, and coming back
    // shows the updated icons without reopening the box.
    if (!reqOpen || methodsOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase
          .from('users')
          .select('payment_methods, stripe_connect_ready, paypal_connect_ready')
          .eq('id', userId)
          .maybeSingle();
        if (cancelled) return;
        const row = (data || {}) as { payment_methods?: unknown; stripe_connect_ready?: boolean; paypal_connect_ready?: boolean };
        setReqMethods(Array.isArray(row.payment_methods) ? (row.payment_methods as PaymentMethod[]) : []);
        setReqCardReady(!!row.stripe_connect_ready);
        setReqPaypalReady(!!row.paypal_connect_ready);
      } catch { /* icons are a courtesy — a failed fetch just shows none */ }
    })();
    return () => { cancelled = true; };
  }, [reqOpen, methodsOpen, userId]);

  // The DJ's accepted MANUAL payment rails (Venmo, Cash App, PayPal, Zelle,
  // Cash, Check, Other), as the "Mark Paid — <rail>" sub-options on a deposit/
  // balance stage menu. Card and the PayPal-connect rail are excluded (they
  // self-confirm, so there's nothing to hand-mark). Loaded once, lazily, the
  // first time any stage menu opens — the pipeline is always on screen, so we
  // don't want this fetch on every row up front.
  const [payMethods, setPayMethods] = useState<{ type: string; label: string }[] | null>(null);
  useEffect(() => {
    if (!menuOpenKey || payMethods) return;
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase
          .from('users').select('payment_methods').eq('id', userId).maybeSingle();
        if (cancelled) return;
        const pmRaw = (data as { payment_methods?: unknown } | null)?.payment_methods;
        const rows = Array.isArray(pmRaw) ? (pmRaw as PaymentMethod[]) : [];
        // usableMethods already drops 'card' and invalid rows and sorts by rail
        // order; dedupe to one entry per rail type for the menu.
        const seen = new Set<string>();
        const list: { type: string; label: string }[] = [];
        for (const m of usableMethods(rows)) {
          if (seen.has(m.type)) continue;
          seen.add(m.type);
          list.push({ type: m.type, label: METHOD_TYPES[m.type]?.label || m.type });
        }
        setPayMethods(list);
      } catch { setPayMethods([]); }
    })();
    return () => { cancelled = true; };
  }, [menuOpenKey, payMethods, userId]);

  // The booking's OWN frozen deposit — never recomputed from today's settings.
  const suggestedDeposit = booking.deposit_amount != null ? Number(booking.deposit_amount) : null;
  const depositRow = payments.find((p) => p.kind === 'deposit') || null;
  // OVERPAYMENT FLAG. The classic case: the DJ skipped an unpaid deposit and
  // billed the whole balance, the host paid that balance, THEN saw the older
  // deposit email and paid that too. Money collected now exceeds the event
  // total. We can't stop it (the deposit link is live in an email already
  // sent), but we surface it so the DJ refunds or credits the difference.
  const bookingTotalForFlag = Number(
    (booking as { total_with_tax?: number | null }).total_with_tax
    ?? (booking as { counter_rate?: number | null }).counter_rate
    ?? (booking as { quoted_rate?: number | null }).quoted_rate
    ?? 0,
  );
  const totalCollected = payments.reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);
  const overpaid = bookingTotalForFlag > 0 && totalCollected > bookingTotalForFlag + 0.01;
  const overpaidBy = overpaid ? Math.round((totalCollected - bookingTotalForFlag) * 100) / 100 : 0;

  // Email OPEN hints (soft signal — see the Resend webhook). Maps a pipeline
  // step's key to the stage its client email was tagged with, then shows when
  // that email was likely opened. song_list is the rider on club, planner on
  // mobile.
  const emailOpens = ((booking as { email_opens?: Record<string, string> | null }).email_opens) || {};
  // New-activity highlight. The server stamps last_activity_slot with the
  // pipeline cell of the booking's most recent HOST action (contract signed,
  // host paid, planner submitted, rider / guest list confirmed). That cell gets
  // a neon glow so the DJ sees WHAT changed, not just that something did.
  const newSlot = showNewActivity
    ? (((booking as { last_activity_slot?: string | null }).last_activity_slot) || null)
    : null;
  const stageForKey = (key: string): string | null => {
    // Only stages whose client email links to one of OUR pages, where we can
    // record a real page view with no email pixel. song_list is rider on club,
    // planner on mobile. (Contract will join via DocuSeal-viewed later.)
    if (key === 'contract') return 'contract';
    if (key === 'guestlist') return 'guestlist';
    if (key === 'song_list') return booking.booking_type === 'club' ? 'rider' : 'planner';
    return null;
  };
  const openedLabel = (key: string): string | null => {
    const stage = stageForKey(key);
    const iso = stage ? emailOpens[stage] : null;
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return `Viewed ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  };


  function openRequest(kind: 'deposit' | 'balance' = 'deposit') {
    setReqErr(null);
    setReqKind(kind);
    if (kind === 'balance') {
      const total = Number((booking as { total_with_tax?: number | null }).total_with_tax ?? (booking as { quoted_rate?: number | null }).quoted_rate ?? 0);
      // Everything actually confirmed through the app (amount_paid on any row).
      const paid = payments.reduce((s, p) => s + Number(p.amount_paid || 0), 0);
      // A deposit MARKED COMPLETE BY HAND (cash / off-app) records no payment
      // row, so it isn't in `paid` — but it IS money collected. Deduct the
      // deposit amount so the balance we ask for isn't the deposit all over
      // again. Guarded on the deposit having no real payment, so a deposit paid
      // through the app (already in `paid`) is never double-counted.
      const depositRealPaid = payments.filter((p) => p.kind === 'deposit').reduce((s, p) => s + Number(p.amount_paid || 0), 0);
      // The DJ requesting a balance is billing the WHOLE remaining amount —
      // when a deposit went unpaid, they're overriding it, not netting it out.
      // So the balance is the full total minus what actually came in. The only
      // deduction is a deposit collected OFF-APP (marked complete, no amount_paid
      // captured in-app) — that money is real, it just isn't in `paid`.
      //
      // The figure to deduct is the deposit that was actually REQUESTED, which
      // lives on the deposit payment row's `amount` — this is the only correct
      // source when the deposit was off in settings (booking.deposit_amount is
      // null/0) and the DJ typed a one-off amount into the Request Deposit modal.
      // Fall back to booking.deposit_amount for a deposit hand-marked complete
      // with no request row at all.
      const depositSettledOffApp = (!!overrides.deposit
        || (depositRow != null && (depositRow.status === 'paid' || depositRow.status === 'waived')))
        && depositRealPaid <= 0;
      // The deposit figure we can net out, if we know it: a requested deposit
      // row's amount, the booking's frozen deposit_amount, or one derived from
      // its deposit %. Zero means "marked paid but no amount on record".
      const knownDeposit = (depositRow != null && Number(depositRow.amount) > 0)
        ? Number(depositRow.amount)
        : (booking.deposit_amount != null && Number(booking.deposit_amount) > 0
          ? Number(booking.deposit_amount)
          : (booking.deposit_pct != null && Number(booking.deposit_pct) > 0 && total > 0
            ? Number((total * Number(booking.deposit_pct) / 100).toFixed(2))
            : 0));
      // A balance already settled BY HAND (mark-paid, no ledger row) records no
      // amount_paid either — the total it was paid-in-full at lives in
      // balance_settled_total. A "New Balance" after a price increase must bill
      // only the DIFFERENCE (new total − what was already collected), not the
      // whole thing again. Use the snapshot as the collected floor.
      const settledSnap = Number((booking as { balance_settled_total?: number | null }).balance_settled_total ?? 0);
      const openBal = (depMarked: number) => {
        const collected = Math.max(paid + depMarked, settledSnap);
        const remaining = Math.max(0, Math.round((total - collected) * 100) / 100);
        setReqAmount(remaining > 0 ? remaining.toFixed(2) : '');
        setReqExpected({ amount: remaining, total, collected });
        setReqOpen(true);
      };
      // Deposit was marked paid by hand but no amount is on record (deposits
      // were off, never requested) — so the balance has nothing to net out and
      // would double-bill the deposit. Ask for it now, store it on the booking,
      // then bill the net. This also fixes bookings marked paid before amounts
      // were captured at mark-paid time.
      if (depositSettledOffApp && knownDeposit <= 0 && total > 0) {
        setConfirmModal({
          title: 'Deposit amount needed',
          body: 'This deposit was marked paid but no amount was recorded. Enter what you collected so it can be deducted from the balance.',
          okLabel: 'Save & continue',
          amountPrompt: { label: 'Deposit collected', currency: booking.currency || 'USD' },
          onOk: async (amt?: number) => {
            const d = amt && amt > 0 ? amt : 0;
            if (d > 0) await persistDepositAmount(d);
            openBal(d);
          },
        });
        return;
      }
      openBal(depositSettledOffApp ? knownDeposit : 0);
      return;
    } else {
      const hasAgreedDeposit = suggestedDeposit != null && suggestedDeposit > 0;
      setReqAmount(hasAgreedDeposit ? String(suggestedDeposit) : '');
      // Same fallback chain the server + overpayment flag use, so a countered or
      // offer-only booking still derives a correct total for the deposit-% base.
      const total = Number(
        (booking as { total_with_tax?: number | null }).total_with_tax
        ?? (booking as { counter_rate?: number | null }).counter_rate
        ?? (booking as { quoted_rate?: number | null }).quoted_rate
        ?? (booking as { offer_amount?: number | null }).offer_amount
        ?? 0,
      );
      // Always carry the agreed total so the modal's deposit-% picker can derive
      // an amount even when NO deposit was ever set on this booking (deposit off
      // or skipped). amount:0 keeps expectedAmount falsy, so the mismatch warning
      // stays off until there's a real agreed deposit to compare against.
      setReqExpected(hasAgreedDeposit ? { amount: suggestedDeposit, total, collected: 0 } : { amount: 0, total, collected: 0 });
    }
    setReqOpen(true);
  }

  // Mark a specific balance payment row PAID IN FULL (used by "Mark New Balance
  // Paid" — the row created to collect a post-price-change remainder). Confirms
  // the outstanding amount, which settles the row and makes the payments route
  // auto-send a receipt reflecting the NEW total.
  function markBalancePaid(paymentId: string) {
    const row = payments.find((p) => p.id === paymentId);
    if (!row) return;
    const outstanding = Math.max(0, Math.round((Number(row.amount || 0) - Number(row.amount_paid || 0)) * 100) / 100);
    if (outstanding <= 0) return;
    setConfirmModal({
      title: 'Mark the new balance paid?',
      body: `This records ${fmtMoney(outstanding, booking.currency || 'USD')} as received and sends the client an updated receipt for the new total.`,
      okLabel: 'Mark paid',
      cancelLabel: 'Not yet',
      onOk: async () => {
        try {
          const res = await fetch('/api/payments', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'confirm', paymentId, amountReceived: outstanding }),
          });
          if (!res.ok) { alert(errMsg(await res.text(), 'Could not mark it paid.')); return; }
          onPaymentsChange(booking.id, payments.map((pp) => pp.id === paymentId ? { ...pp, amount_paid: Number(pp.amount || 0), status: 'paid' } : pp));
          onMutated?.();
        } catch { alert('Could not mark it paid.'); }
      },
    });
  }

  function cancelRequest(paymentId: string) {
    setConfirmModal({
      title: 'Cancel this payment request?',
      body: 'This removes the request from the booking. You can request it again later.',
      okLabel: 'Cancel Request',
      cancelLabel: 'Keep it',
      danger: true,
      onOk: async () => {
        try {
          const res = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel-request', paymentId }) });
          if (!res.ok) { alert(errMsg(await res.text(), 'Could not cancel the request.')); return; }
          onPaymentsChange(booking.id, payments.filter((pp) => pp.id !== paymentId));
          onMutated?.();
        } catch { alert('Could not cancel the request.'); }
      },
    });
  }
  // Re-email the host the pay link for an unpaid deposit/balance request.
  // Server caps it at 3 per 24h per row (429 carries the message to show) and
  // records the send, which also surfaces on the host's notification bell.
  // Pull a human message out of an API error body: prefer the JSON `error`
  // field, so the toast never shows a raw `{"error":"…"}` blob. Falls back to
  // plain non-JSON text, then a default.
  function errMsg(raw: string, fallback: string): string {
    try { const j = JSON.parse(raw); if (j?.error) return String(j.error); } catch { /* not JSON */ }
    const t = raw.trim();
    return t && !t.startsWith('{') ? t.slice(0, 160) : fallback;
  }

  async function sendReminder(paymentId: string) {
    // Spin the stage circle this reminder belongs to (deposit → 'deposit',
    // balance → 'invoice' slot) while it sends.
    const row = payments.find((p) => p.id === paymentId);
    const slot = row?.kind === 'balance' ? 'invoice' : 'deposit';
    setBusyKey(slot);
    try {
      const res = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send-reminder', paymentId }) });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { alert(j?.error || 'Could not send the reminder.'); return; }
      alert('Reminder sent to the host.');
      onMutated?.();
    } catch { alert('Could not send the reminder.'); }
    finally { setBusyKey(null); }
  }
  async function sendReceipt(kind: 'deposit' | 'balance', auto = false) { setBusyKey(moneySlot(kind)); try { const res = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send-receipt', bookingId: booking.id, kind, auto }) }); const raw = await res.text(); if (!res.ok) { if (!auto) alert(errMsg(raw, 'Could not send the receipt.')); } else { /* `auto` (fired when marking paid) stays silent and honours the DJ's auto-send toggle server-side; only a manual send alerts. */ if (!auto) alert('Receipt sent to the host.'); onMutated?.(); } } catch { if (!auto) alert('Could not send the receipt.'); } finally { setBusyKey(null); } }
  async function downloadReceipt(kind: 'deposit' | 'balance') {
    // Point an anchor at a GET that returns the PDF with Content-Disposition:
    // attachment. The `download` attribute on a SAME-ORIGIN url makes every
    // browser (Safari included) save the file in place and STAY on the page —
    // no navigation, and no blob: URL (which Safari refused to open).
    const url = `/api/payments?action=download-receipt&bookingId=${encodeURIComponent(booking.id)}&kind=${kind}`;
    // Spin the stage circle (green — it's a paid stage) for the WHOLE time the
    // PDF is being built, then save it the instant it's ready. We fetch the PDF
    // ONCE as a blob — that single fetch is the slow part (the server builds the
    // PDF), and the spinner stays on until it resolves. Then we save those exact
    // bytes via a blob: URL with a `download` attribute, which fires instantly
    // (no second server round-trip), so the download starts the same moment the
    // spinner stops. Safari note: the `download` attr IS honored (so it saves in
    // place and stays on the page), and we revoke the blob URL LATE so Safari has
    // time to read it — revoking early is what caused "WebKitBlobResource error 1".
    setBusyKey(moneySlot(kind));
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('receipt build failed');
      const blob = await res.blob();
      // Use the server's filename (Receipt_<EventType>_<Date>_<GDC-ref>.pdf) from
      // the Content-Disposition header, so a saved file is identifiable at a
      // glance instead of an opaque "Receipt-<id>.pdf".
      const cd = res.headers.get('Content-Disposition') || '';
      const m = /filename="?([^"]+)"?/.exec(cd);
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = m ? m[1] : `Receipt-${booking.id.slice(0, 6)}.pdf`;
      a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
    } catch {
      // Last resort: navigate the browser straight to the attachment endpoint.
      window.location.href = url;
    } finally {
      setBusyKey(null);
    }
  }
  // Phase 2 — just opens the editor; the modal owns the form + submit.
  function editReceipt(kind: 'deposit' | 'balance') { setEditReceiptKind(kind); }
  async function submitRequest() {
    const amount = Number(reqAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setReqErr('Enter an amount greater than zero.');
      return;
    }
    setReqBusy(true);
    setBusyKey(moneySlot(reqKind));
    setReqErr(null);
    let ok = false;
    try {
      const res = await fetch('/api/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'request',
          bookingId: booking.id,
          kind: reqKind,
          amount: Math.round(amount * 100) / 100,
        }),
      });
      // .text() first: a non-JSON body (a platform error page) would otherwise
      // become {} and surface as a shrug. Same lesson as the Stripe 502.
      const raw = await res.text();
      let json: { payment?: BookingPayment; error?: string } = {};
      try { json = JSON.parse(raw); } catch { /* handled below */ }
      if (!res.ok || !json.payment) {
        throw new Error(json.error || `HTTP ${res.status} — ${raw.slice(0, 120) || 'no response'}`);
      }
      onPaymentsChange(booking.id, [...payments, json.payment]);
      // Requesting the balance auto-skips the deposit stage (the server also
      // persists this). Only when no deposit was actually collected.
      if (reqKind === 'balance' && !overrides.deposit_skipped) {
        // Billing the whole balance means the deposit is being skipped — even
        // if a deposit request went out unpaid (the DJ is overriding it). Only
        // when NOTHING was actually collected: a paid or part-paid deposit
        // stays, since the balance already nets out real payments.
        const depPaid = payments.filter((p) => p.kind === 'deposit').reduce((sum, p) => sum + Number(p.amount_paid || 0), 0);
        const depSettled = payments.some((p) => p.kind === 'deposit' && (p.status === 'paid' || p.status === 'waived'));
        // A deposit hand-marked complete (overrides.deposit) counts as collected —
        // don't skip it, or its receipt actions disappear after billing the balance.
        if (depPaid <= 0 && !depSettled && !overrides.deposit) {
          setOverrides((prev) => ({ ...prev, deposit_skipped: true }));
        }
      }
      setReqOpen(false);
      ok = true;
    } catch (e) {
      setReqErr(e instanceof Error ? e.message : 'Could not request the deposit.');
    } finally {
      setReqBusy(false);
      // The request runs while the modal still covers the screen, so hold the
      // sending-ring a beat AFTER the modal closes so the DJ actually sees the
      // cue land on the dashboard icon. Cleared immediately on error (modal
      // stays open to show it).
      if (ok) setTimeout(() => setBusyKey(null), 1100);
      else setBusyKey(null);
    }
  }
  async function toggleStep(key: string, next: boolean, method?: string | null) {
    setMenuOpenKey(null);
    setOverrides((prev) => { const n = { ...prev }; if (next) n[key] = true; else delete n[key]; return n; });
    try {
      const res = await fetch('/api/bookings/status-override', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // `method` records HOW a deposit/balance was paid (a manual rail), so it
        // prints on the receipt's received line; omitted = "no method".
        body: JSON.stringify({ bookingId: booking.id, key, done: next, method: method ?? undefined }),
      });
      // Refresh so the booking LOG picks up the timestamp the server just
      // stamped (contract/deposit complete, skip, etc.).
      if (res.ok) onMutated?.();
    } catch { /* keep optimistic UI; will reconcile on next load */ }
  }
  // Persist a hand-entered deposit figure onto the booking (deposit_amount) when
  // one was marked paid but no amount was ever recorded (deposits off, never
  // requested). The balance's deduction reads booking.deposit_amount as its
  // fallback, so storing it here is what lets the balance net the deposit out.
  async function persistDepositAmount(amount: number) {
    try {
      const res = await fetch('/api/bookings/manual', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: booking.id, payload: { deposit_amount: Number(amount.toFixed(2)) } }),
      });
      if (res.ok) onMutated?.();
    } catch { /* best effort — the mark-paid still proceeds */ }
  }
  // "Mark complete" on a MONEY step has downstream impact, so confirm it and
  // spell out what happens next — a deposit gets deducted from the balance you
  // later bill; a balance send the client their final receipt. `done` is the
  // new state (true = marking complete). Only the deposit/balance steps carry
  // a warning; contract/playlist just toggle.
  function confirmAndToggleStep(key: string, done: boolean, method?: string | null) {
    const proceed = async () => {
      // Await the override write so the method (stored in receipt_overrides) is
      // in place BEFORE the balance receipt below is generated from it.
      await toggleStep(key, done, method);
      // Marking the balance paid fires the balance receipt, but as an AUTO send
      // (auto=true) so it honours the DJ's "Auto-send receipt after balance is
      // paid" toggle and stays silent — exactly like the deposit path, which
      // gates on receipt_auto_deposit in status-override. Toggle off → no send;
      // the DJ sends it by hand from the balance icon instead.
      if (done && key === 'invoice') { sendReceipt('balance', true); }
    };
    if (done && key === 'deposit') {
      // What deposit figure do we already know for this booking? The amount on a
      // requested deposit row, the booking's own frozen deposit_amount, or a %
      // we can derive from the agreed total. If NONE — deposits were off and one
      // was never requested — marking it paid records no dollar figure anywhere,
      // so the balance later has nothing to net out. In that case, capture the
      // amount now and store it as the booking's deposit_amount.
      const totalForDep = Number(
        (booking as { total_with_tax?: number | null }).total_with_tax
        ?? (booking as { counter_rate?: number | null }).counter_rate
        ?? (booking as { quoted_rate?: number | null }).quoted_rate
        ?? (booking as { offer_amount?: number | null }).offer_amount
        ?? 0,
      );
      const rowDepAmt = payments.filter((p) => p.kind === 'deposit').reduce((mx, p) => Math.max(mx, Number(p.amount || 0)), 0);
      const knownDeposit = rowDepAmt > 0
        ? rowDepAmt
        : (booking.deposit_amount != null && Number(booking.deposit_amount) > 0
          ? Number(booking.deposit_amount)
          : (booking.deposit_pct != null && Number(booking.deposit_pct) > 0 && totalForDep > 0
            ? Number((totalForDep * Number(booking.deposit_pct) / 100).toFixed(2))
            : 0));
      if (knownDeposit > 0) {
        setConfirmModal({
          title: 'Mark deposit as paid?',
          body: 'Marking this deposit paid will deduct it from the balance owed when you request the balance.',
          okLabel: 'Mark deposit paid',
          onOk: proceed,
        });
      } else {
        setConfirmModal({
          title: 'Mark deposit as paid?',
          body: 'This booking has no deposit amount on record. Enter the deposit you collected so it can be deducted from the balance when you bill it.',
          okLabel: 'Mark deposit paid',
          amountPrompt: { label: 'Deposit collected', currency: booking.currency || 'USD' },
          onOk: async (amount?: number) => {
            if (amount && amount > 0) await persistDepositAmount(amount);
            await proceed();
          },
        });
      }
      return;
    }
    // Balance: no confirmation step — marking it paid runs straight through
    // (and sends the final receipt via proceed()).
    proceed();
  }
  // Flyer URL owned here so the row slot and the in-card thumbnail
  // (both rendered for the same booking) stay in sync.
  const [flyerUrl, setFlyerUrl] = useState<string | null>(booking.flyer_url ?? null);
  const { day, dow, mo } = getDateParts(booking.event_date);
  // Edit status of the DATE, surfaced on the collapsed row near the date pill:
  // amber while the host hasn't approved yet, teal once they have.
  const dateChangePending = (booking.pending_change_cols || []).includes('event_date');
  const dateEditMark = booking.field_edits?.event_date;
  const dateChangeApproved = typeof dateEditMark === 'string' && dateEditMark.startsWith('approved');
  // Header time range. When the booker added a cocktail hour, the row's
  // start reflects the cocktail-hour start (the DJ is engaged from then),
  // running through the event end. Otherwise it's the plain event window.
  // Ceremony music, when present, starts earlier still and takes precedence.
  const headerStart =
    booking.ceremony_needed && booking.ceremony_start_time
      ? booking.ceremony_start_time
      : booking.cocktail_needed && booking.cocktail_start_time
      ? booking.cocktail_start_time
      : booking.start_time;
  const timeRange = formatTimeRange(headerStart, booking.end_time);

  let context = '';
  if (djType === 'club') {
    // Club DJ rows: show the venue name next to the time (falls back to the
    // custom venue-type description, then blank).
    context = booking.venue_name || booking.venue_type_desc || '';
  } else {
    // Mobile DJ rows: show the event type only (e.g. "Wedding"). Venue
    // is shown in the expanded details panel.
    const ev = booking.event_type || '';
    const label = MOB_EVENT_TYPE_LABELS[ev] || MOBILE_EVENT_TYPES.find((e) => e.value === ev)?.label;
    context = label || (ev || 'Event');
  }

  // Booking readiness pipeline — compact icon steps driven by the DJ's settings.
  // Accepted always shows; Contract shows when the DJ requires it (or a contract
  // already exists). Deposit / Song-list steps slot in here later. Manual
  // add-ins (no counterparty) only ever show Accepted.
  const cstatus = (booking.contract_status as string | null | undefined) || null;
  // Use the booking's OWN snapshot of the requirement (frozen at creation) so
  // changing the DJ's setting later never re-shapes existing bookings. Falls
  // back to the live setting only for rows created before the snapshot existed.
  const needsContract = (booking as { requires_contract?: boolean | null }).requires_contract ?? requireContract;
  // Belt-and-braces for the disappearing contract stage. /api/contracts/cancel
  // now records 'cancelled' rather than nulling contract_status, so cstatus
  // stays truthy and the gate below passes on its own — but bookings cancelled
  // BEFORE that fix already have null in the column, and this keeps their stage
  // visible for the session rather than silently swallowing "Send contract".
  const [everHadContract, setEverHadContract] = useState(!!cstatus);
  useEffect(() => {
    if (cstatus) setEverHadContract(true);
  }, [cstatus]);
  // Contract-step completeness — the SAME rule the status strip uses:
  // genuinely signed (stored status or the panel's live DocuSeal check) OR
  // manually overridden via status_overrides (DJs often paper contracts
  // off-platform; never trap them behind a step the system can't observe).
  // Gates the Request Deposit action in the details panel below.
  const contractStepComplete = cstatus === 'signed' || signedOverride || !!overrides.contract;
  /**
   * Does this booking have somebody to send things TO?
   *
   * A booking that came through the app has a requester — an account, an email,
   * a name. A MANUAL booking has whatever the DJ typed, which may be nothing:
   * Host Name and Host Email are marked "(optional)" on the add form, and a DJ
   * adding a gig they already agreed over the phone has no reason to fill them.
   *
   * Both fields, not just the email. The email is who it goes to; the name is
   * who the contract is made out to. `prepare` falls back to the part of the
   * address before the @ when there's no name, so a contract with no host name
   * gets addressed to "jordan91" — which is nobody.
   */
  const hasHostContact =
    !!String((booking as { host_email?: string | null }).host_email || '').trim() &&
    !!String((booking as { requester_name?: string | null }).requester_name || '').trim();

  // Defined once, used by BOTH the pipeline's Request-deposit item and the
  // panel's Request Deposit button — they must never disagree about whether
  // asking for money is allowed yet.
  //
  // `is_manual` used to be the first clause on its own, which meant a manual
  // booking could ALWAYS request a deposit — gated on nothing. Including the
  // ones with no host email, where the request had no recipient and went
  // nowhere. The DJ clicked Request deposit, the UI said it was requested, and
  // nothing was ever sent.
  //
  // Manual bookings now need host contact instead of the contract gate (they
  // have no contract requirement to satisfy). The other two clauses are
  // untouched, so a real booking's path through here is exactly what it was.
  const canRequestDeposit = booking.is_manual
    ? hasHostContact
    : (!needsContract || contractStepComplete);
  // `color` is per-step, not derived from state alone: Contract goes YELLOW
  // when it's waiting on someone (an action the DJ can take), while Deposit
  // stays grey until it lands. Same state, different urgency — one shared
  // stepColor() couldn't say that.
  // `actions` are the dropdown's items for that step, in its current state.
  // `actions` are the dropdown's real options, and they change with the state:
  // an unsent contract offers "Review & send", a sent one offers resend/cancel,
  // a signed one offers download. Offering "Review & send" on a signed contract
  // — as it did — invites a DJ to overwrite an agreement both parties signed.
  // ── Planner: request / resend ─────────────────────────────────────────────
  //
  // One call for both. The server decides which it is — a planner that already
  // exists is never rebuilt, only re-emailed, because `fields` is a snapshot
  // and `responses` is keyed to it. Resending is most likely exactly when the
  // client is halfway through, and recomposing would orphan their answers.
  const {
    plannerBusy, plannerErr, setPlannerErr,
    sendOpen, setSendOpen,
    riderChooserOpen, setRiderChooserOpen,
    savedRiders, riderSent,
    requestPlanner, cancelPlanner, resendRider, sendNamedRider,
  } = useSendActions({ booking, riderEnabled, archive, planner, onPlannerChange });

  // Cancel (retract) a sent planner. Always confirms; confirms HARDER once the
  // host has started filling it in, because that's exactly the work this throws
  // away. On success, refresh so the stage drops back to "Not sent".
  async function runCancelPlanner() {
    const ok = await cancelPlanner();
    if (ok) { setBusyKey(null); onMutated?.(); }
  }
  function confirmCancelPlanner() {
    const started = (planner?.answered ?? 0) > 0;
    setConfirmModal({
      title: started ? 'Cancel this planner?' : 'Cancel this planner?',
      body: started
        ? 'The host has already started filling this out. Cancelling deletes the Planner & Playlist and everything they’ve entered so far — this can’t be undone. Confirm cancel?'
        : 'This removes the sent Planner & Playlist so you can send a different one. This can’t be undone.',
      okLabel: started ? 'Confirm cancel' : 'Cancel planner',
      cancelLabel: 'Keep it',
      danger: true,
      onOk: () => { void runCancelPlanner(); },
    });
  }

  // Spin the Planner stage circle while its reminder email sends (requestPlanner
  // already owns `plannerBusy` for the menu's "Sending…" label; this also drives
  // the pipeline icon's busy ring on the song_list slot).
  const requestPlannerSpin = async () => {
    setBusyKey('song_list');
    try { await requestPlanner(); } finally { setBusyKey(null); }
  };

  // Spin a stage circle for the duration of an async action (e.g. a download
  // building its PDF). Clears when the promise settles, whatever the outcome.
  const spinDownload = (key: string, run: () => Promise<unknown>) => {
    setBusyKey(key);
    Promise.resolve(run()).finally(() => setBusyKey(null));
  };

  const { steps, rowValue } = buildBookingSteps({ booking, taxPct, archive, payments, canPro, plannerLeadDays, planner, riderEnabled, guestlistEnabled, onAddHost, onEdit, overrides, signedOverride, isCancelled, depositRow, cstatus, needsContract, hasHostContact, canRequestDeposit, everHadContract, runContract, openRequest, cancelRequest, markBalancePaid, sendReminder, sendReceipt, downloadReceipt, editReceipt, depositReceiptSent: !!booking.deposit_receipt_sent_at || autoDepositReceipt, balanceReceiptSent: !!booking.balance_receipt_sent_at || autoBalanceReceipt, toggleStep, setMethodsOpen, plannerBusy, plannerErr, setPlannerErr, setSendOpen, setRiderChooserOpen, savedRiders, riderSent, requestPlanner: requestPlannerSpin, cancelPlanner: confirmCancelPlanner, resendRider, sendNamedRider, bookingTotalWithTax, spinDownload });

  // The type-mismatch info is now shown only in the expanded details
  // panel's callout banner (see BookingDetails below) — keeping the row
  // header clean. The row no longer renders a CLUB/BAR pill.

  // Direct-cancel a manual booking with no signed contract: the DJ owns it, so
  // it just flips to cancelled. The host is NOT auto-notified — the DJ handles
  // that and any refund per whatever they agreed.
  async function directCancel() {
    const res = await postCancel({ action: 'cancel-direct' });
    if (res) { setExpanded(false); onMutated?.(); }
  }

  // The confirm shown before a direct cancel — shared by the row's X and the
  // "Cancel event" button in the expanded panel so the wording stays identical.
  function confirmDirectCancel() {
    const hostLine = hasHostEmail
      ? ' The host on file will not be notified of the cancellation.'
      : '';
    setConfirmModal({
      title: 'Cancel this event?',
      body: `This is a manual booking, so it will be cancelled immediately.${hostLine} Any deposit or balance to be refunded is subject to any agreement you made with the host.`,
      okLabel: 'Cancel event',
      cancelLabel: 'Keep it',
      danger: true,
      onOk: () => { directCancel(); },
    });
  }

  return (
    <div
      ref={wrapRef} data-booking-id={booking.id}
      className={`${styles.rowWrap} ${expanded ? styles.rowWrapExpanded : ''} ${isCancelled ? styles.rowCancelled : ''}`}
      // A cancelled row is LIT, not dimmed. Fading it treats the news as less
      // important than the rows around it, when it's the one thing on this
      // screen the DJ most needs to notice — a night they'd otherwise still be
      // planning for. Red wash + a red edge, at full opacity.
      style={
        isCancelled
          ? { position: 'relative', background: 'rgba(192,57,43,.14)' }
          : { position: 'relative' }
      }
    >
      {/*
        THE ROW IS A GRID, AND EVERY CHILD MUST OWN A TRACK.
        There are exactly as many direct children here as there are tracks in
        --row-cols. Anything extra doesn't overflow — it gets auto-placed into
        an implicit SECOND row, silently, under the date. That's why the manual
        pill and the edit/delete buttons now live inside the event cell rather
        than floating as siblings the way they did when this was a flex row.

        A click anywhere toggles expand; interactive children stopPropagation so
        they run their own action instead.
      */}
      {/* A cancelled row's inner .row paints an opaque background over the
          wrapper's red wash, so the tint has to go HERE to be visible on the
          collapsed card — same as the host card. The Total Value band below is
          left untinted, so the red reads as "above the value". */}
      <div className={styles.row} onClick={() => setExpanded((v) => !v)} style={{ cursor: 'pointer', ...(isCancelled && !expanded ? { background: 'rgba(192,57,43,.14)' } : null) }}>
        {/* 1 — Date pill. Kept as-is: it's what you look for first. The
            date-change badge only shows when the card is EXPANDED, so a collapsed
            row stays clean. */}
        <div className={styles.rowDate} style={(expanded && (dateChangePending || dateChangeApproved)) ? { flexDirection: 'column', alignItems: 'flex-start', gap: 4 } : undefined}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <div className={styles.dayNum}>{day}</div>
            <div className={styles.dayMeta}>
              <div className={styles.dow}>{dow}</div>
              <div className={styles.mo}>{mo}</div>
            </div>
          </div>
          {expanded && (dateChangePending || dateChangeApproved) && (
            <div
              title={dateChangePending ? 'A new date is pending the host’s approval' : 'The host approved a date change'}
              style={{
                whiteSpace: 'nowrap', lineHeight: 1,
                fontFamily: "'Space Mono', ui-monospace, monospace", fontSize: '.5rem', fontWeight: 700,
                letterSpacing: '.05em', textTransform: 'uppercase', padding: '3px 6px', borderRadius: 5,
                color: dateChangePending ? '#f5e642' : NEON,
                background: dateChangePending ? 'rgba(245,230,66,.12)' : 'rgba(0,245,196,.12)',
                border: `1px solid ${dateChangePending ? 'rgba(245,230,66,.4)' : 'rgba(0,245,196,.4)'}`,
              }}
            >
              {dateChangePending ? 'Pending host approval' : 'Host approved change'}
            </div>
          )}
        </div>
        {/* 2 — Flyer. Club/bar only, which is why --row-cols has a club
            variant with an extra track rather than a 0-width column that would
            still eat a gap. display:contents on the wrapper so FlyerSlot itself
            is the grid item. */}
        {djType === 'club' && (
          archive && !flyerUrl ? (
            /* Archive with no flyer: FlyerSlot renders null. Without a stand-in,
               the flyer grid item disappears and every column shifts one track
               left — the venue slides under the time and the status headers stop
               sitting over their icons. An empty cell keeps the flyer track
               reserved so the row stays aligned. */
            <span className={styles.flyerInline} aria-hidden="true" />
          ) : (
            <span style={{ display: 'contents' }} onClick={(e) => e.stopPropagation()}>
              <FlyerSlot
                bookingId={booking.id}
                userId={userId}
                flyerUrl={flyerUrl}
                onChange={setFlyerUrl}
                size="row"
                readOnly={archive}
              />
            </span>
          )
        )}
        {/* 3 — Time. Its own track now; it used to be half of a nested grid
            that ate the whole row's spare width. */}
        <button
          type="button"
          className={styles.rowToggle}
          onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
          aria-expanded={expanded}
        >
          {/* Ceremony comes before cocktail hour in the evening, so it leads
              when both are present. */}
          {booking.ceremony_needed && (
            <div className={styles.rowCocktailNote}>Includes ceremony music</div>
          )}
          {booking.cocktail_needed && (
            <div className={styles.rowCocktailNote}>Includes cocktail hour</div>
          )}
          <div className={styles.rowTime}>{timeRange}</div>
        </button>
        {/* 4 — Event. minmax(0,1fr): takes what's left and ellipsizes, so a
            long name can never push the status columns out of alignment.
            The manual pill and edit/delete USED to ride along in here, which is
            exactly why "Birthday party" was rendering as "Birthday …" — this is
            the only track that flexes, so they ate it. They have their own
            track now. */}
        <div className={styles.rowContext}>
          {/* Mobile rows show the event type; put the venue name under it (club
              rows already lead with the venue, so no second line there). */}
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
            {context && <span className={styles.rowEventType} style={djType !== 'club' ? { textTransform: 'uppercase' } : undefined}>{context}</span>}
            {djType !== 'club' && (booking.venue_name || booking.venue_type_desc) && (
              <span style={{ fontFamily: 'inherit', fontSize: '.82rem', fontWeight: 500, letterSpacing: 0, color: '#9b9baa', textTransform: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 3 }}>
                {booking.venue_name || booking.venue_type_desc}
              </span>
            )}
          </div>
          {overlaps && !archive && (
            <span
              className={styles.overlapPill}
              title="This booking's time overlaps another booking on the same day"
            >
              ⚠
            </span>
          )}
          {overpaid && (
            <span
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                border: '1px solid #ff6b6b', color: '#ff6b6b', borderRadius: 999,
                padding: '.08rem .5rem', fontSize: '.66rem', fontWeight: 800,
                letterSpacing: '.03em', whiteSpace: 'nowrap',
              }}
              title={`Overpaid by ${fmtMoney(overpaidBy, booking.currency || 'USD')} — collected ${fmtMoney(totalCollected, booking.currency || 'USD')} of a ${fmtMoney(bookingTotalForFlag, booking.currency || 'USD')} total. A deposit was likely paid after the full balance. Refund or credit the client.`}
            >
              ⚠ Overpaid {fmtMoney(overpaidBy, booking.currency || 'USD')}
            </span>
          )}
        </div>
        {/* 5 — Value. The agreed total, right-aligned on tabular figures.
            Same fallback chain the details panel uses, so the row and the panel
            can't quote different numbers. */}
        <div className={styles.rowValue}>
          {rowValue != null ? fmtMoney(rowValue, booking.currency || 'USD') : ''}
        </div>
        {/*
          6–9 — THE STATUS COLUMNS: contract · deposit · playlist · invoice.

          display:contents on this wrapper — it generates no box, so the four
          cells below become direct grid items of .row and land in tracks 6–9.
          On mobile it becomes a real grid and claims a full-width band. One
          element, two layouts, no duplicated markup. See .statusStrip.

          FIXED SLOTS, NOT steps.map. `steps` is variable-length — contract only
          if one is required, deposit only if one exists, invoice only once
          money has landed. Mapping it laid icons out in whatever order they
          happened to exist, so a booking with no contract put its DEPOSIT icon
          exactly where the row above put its CONTRACT icon: same emoji column,
          different meaning. Nothing lined up down the page.

          Now each stage owns a column whether or not this booking has it. A
          missing one leaves a dash. That's information too — "no deposit
          requested" is a real state, and the gap says it.
        */}
        {/*
          NO stopPropagation ON THIS WRAPPER.

          It had one, and `display: contents` is why that was a bug rather than
          a convenience: contents removes the element's BOX, not the element.
          It's still in the DOM and clicks still bubble through it — so the
          handler swallowed every click landing anywhere in the four status
          columns. Roughly 400px of row: the gaps around the icons, the space
          under the captions, and every dash. All of it dead.

          The things that genuinely must not toggle the row — the icon buttons —
          stop their own clicks now, which is where that belongs. Everything
          else in these columns is inert and should toggle like the rest of the
          row does.
        */}
        <PipelineStrip
          steps={steps}
          slots={pipeSlotsFor(djType)}
          djType={djType}
          newSlot={newSlot}
          menuOpenKey={menuOpenKey}
          setMenuOpenKey={setMenuOpenKey}
          menuPos={menuPos}
          setMenuPos={setMenuPos}
          menuBtnRef={menuBtnRef}
          openedLabel={openedLabel}
          actionLocked={actionLocked}
          overrideLockedFor={overrideLockedFor}
          onToggleOverride={confirmAndToggleStep}
          payMethods={payMethods ?? undefined}
          busyKey={busyKey}
        />
        {/* 10 — Actions. Right corner, its own track, so nothing it contains
            can squeeze the event name.
            The pill and the buttons occupy the SAME space: pill at rest,
            buttons on hover. You don't need telling it's a manual booking at
            the moment you've reached over to edit it — and showing all three
            at once cost ~106px and gave the event cell nothing back.
            Empty on non-manual rows, which is what keeps every chevron on the
            same x. */}
        {/* No stopPropagation here either — handleEdit and handleDelete already
            stop their own, so this only ever blocked the empty part of the
            cell (and, on a non-manual booking, the entire 84px of it). */}
        <div className={styles.rowActionsCell}>
          {/* Share a view-only link to this booking's card — top-right, visible
              even when the row is collapsed. On desktop it's pinned to the
              card's top-right corner (see .shareCorner). The sheet shows a
              preview and offers Copy link / Email / Text, plus — for a mobile
              DJ booking with a planner — a link to the read-only planner. */}
          <span className={styles.shareCorner} onClick={(e) => e.stopPropagation()}>
            <ShareBookingButton
              shareToken={(booking as { share_token?: string | null }).share_token}
              djType={djType}
              plannerId={djType !== 'club' ? planner?.id : null}
              phone={booking.phone}
              eventLabel={booking.requester_name || booking.venue_name || null}
              eventType={context || booking.event_type || null}
              eventDate={booking.event_date}
            />
          </span>
          {/* A cancelled date stays on the list — it's still a fact about this
              night — but it says so, loudly, before anything else in the cell. */}
          {isCancelled && (
            <span
              className={styles.cancelledInline}
              title="This booking was cancelled"
              style={{
                background: '#c0392b',
                border: '1px solid #ff7676',
                color: '#fff',
                fontWeight: 800,
                fontSize: '.58rem',
                letterSpacing: '.06em',
                padding: '.15rem .4rem',
                borderRadius: 4,
                whiteSpace: 'nowrap',
              }}
            >
              CANCELLED
            </span>
          )}
          {/* The MANUAL pill stays put — no hover swap to an X. Cancelling or
              deleting a manual booking now lives in the expanded card (the
              "Cancel event" / "Delete booking" / "Request cancellation" button at
              the bottom of the panel), so there's no control up here. */}
          {booking.is_manual && !isCancelled && (
            <span className={styles.manualPill} title="Added manually by you">MANUAL</span>
          )}
        </div>
        {/* 11 — Chevron. Last track, last thing on the row. */}
        <button
          type="button"
          className={styles.rowChevronBtn}
          onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
          aria-label={expanded ? 'Collapse' : 'Expand'}
        >
          <svg
            className={`${styles.rowChevron} ${expanded ? styles.rowChevronOpen : ''}`}
            width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>
      {/* Request deposit — the amount, before it goes out, in something you can
          read. It replaced a window.prompt(), which showed the number with no
          currency, no context, and no way to see what it was a deposit ON. */}
      {confirmModal && (
        <ConfirmDialog confirm={confirmModal} onClose={() => setConfirmModal(null)} />
      )}
      {editReceiptKind && (
        <EditReceiptModal
          kind={editReceiptKind}
          booking={booking}
          payments={payments}
          currency={booking.currency || 'USD'}
          onClose={() => setEditReceiptKind(null)}
          onSaved={() => { onMutated?.(); }}
        />
      )}
      {reqOpen && (
        <RequestPaymentModal
          reqKind={reqKind}
          reqAmount={reqAmount}
          setReqAmount={setReqAmount}
          reqErr={reqErr}
          setReqErr={setReqErr}
          reqBusy={reqBusy}
          reqMethods={reqMethods}
          reqCardReady={reqCardReady}
          reqPaypalReady={reqPaypalReady}
          suggestedDeposit={suggestedDeposit}
          currency={booking.currency || 'USD'}
          depositPct={booking.deposit_pct ?? null}
          expectedAmount={reqExpected?.amount ?? null}
          expectedTotal={reqExpected?.total ?? 0}
          expectedCollected={reqExpected?.collected ?? 0}
          taxPct={(booking as { tax_pct?: number | null }).tax_pct ?? null}
          taxAmount={(booking as { tax_amount?: number | null }).tax_amount ?? null}
          onClose={() => setReqOpen(false)}
          onEditMethods={roleCanEditPaymentOptions ? () => setMethodsOpen(true) : undefined}
          onSubmit={() => void submitRequest()}
        />
      )}

      {/* Payment options — the real editor, not a copy of it. Same component
          as Booking Settings, so a rail added here is added everywhere and
          there's one place for this logic to be wrong. */}
      {methodsOpen && (
        <PaymentMethodsModal userId={userId} ownerHint={roleCanEditPaymentOptions} onClose={() => setMethodsOpen(false)} />
      )}

      {expanded && (
        <div className={styles.detailsPanelTop}>
          <PipelineHero
            steps={steps}
            slots={pipeSlotsFor(djType)}
            djType={djType}
            openedLabel={openedLabel}
            actionLocked={actionLocked}
            overrideLockedFor={overrideLockedFor}
            onToggleOverride={confirmAndToggleStep}
            payMethods={payMethods ?? undefined}
          />
        </div>
      )}
      {expanded && (
        <BookingDetails
          booking={booking}
          djType={djType}
          userId={userId}
          clubDepositPct={clubDepositPct}
          taxPct={taxPct}
          djZip={djZip} djCity={djCity} djState={djState}
          flyerUrl={flyerUrl}
          onFlyerChange={setFlyerUrl}
          onContractSigned={() => setSignedOverride(true)}
          archive={archive}
          contractAction={contractAction}
          onContractActionHandled={() => setContractAction(null)}
          onContractBusy={(b) => setBusyKey(b ? 'contract' : null)}
          payments={payments}
          onPaymentsChange={onPaymentsChange}
          onMutated={onMutated}
          canRequestDeposit={canRequestDeposit && roleCanMoney}
          canManageMoney={roleCanMoney}
          canManageContract={roleCanContract}
          hasHostContact={hasHostContact}
          onEdit={onEdit}
          onEditHost={onAddHost}
          isOwner={actingRole === 'owner'}
        />
      )}

      {/* ── Cancellation ────────────────────────────────────────────────
          Only inside an expanded row, never in the archive (a night that
          already happened can't be called off), never on a booking that's
          already cancelled, and never on a manual add-in — there's no second
          party to ask. Deliberately the last thing in the panel and styled
          quietly: it should be findable, not tempting. */}
      {expanded && !archive && (!booking.is_manual || sentToHost) && booking.status !== 'cancelled' && (
        <div
          style={{
            padding: '.9rem 1.1rem',
            borderTop: '1px solid rgba(255,255,255,.08)',
            background: 'rgba(255,255,255,.015)',
          }}
        >
          {cancelErr && (
            <div style={{ color: '#ff7676', fontSize: '.75rem', fontWeight: 600, marginBottom: '.5rem' }}>
              {cancelErr}
            </div>
          )}

          {/* Someone asked, and it's still open. Who asked decides what the DJ
              sees: their own request is a waiting room, the other side's is a
              decision. */}
          {cancelState.status === 'requested' ? (
            cancelState.requestedBy === 'dj' ? (
              <div style={{ fontSize: '.78rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.5 }}>
                <strong style={{ color: '#ffb020' }}>Cancellation requested by you.</strong>{' '}
                Waiting on {booking.requester_name || 'the host'} to accept or decline.
                This booking is still on until they answer.
                {cancelState.reason && (
                  <div style={{ marginTop: '.4rem', whiteSpace: 'pre-wrap' }}>
                    Your reason: {cancelState.reason}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div style={{ fontSize: '.78rem', color: 'var(--white,#fff)', fontWeight: 700, marginBottom: '.3rem' }}>
                  {booking.requester_name || 'The host'} has asked to cancel this booking.
                </div>
                <div style={{ fontSize: '.75rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.5, marginBottom: '.6rem' }}>
                  {cancelState.reason ? (
                    <>Reason given: <span style={{ whiteSpace: 'pre-wrap' }}>{cancelState.reason}</span></>
                  ) : (
                    <>
                      No reason was given.
                      {/* Only offer the phone when we actually have one. */}
                      {booking.phone
                        ? <> If you&apos;re unsure why, call them on <a href={`tel:${String(booking.phone).replace(/[^\d+]/g, '')}`} style={{ color: NEON, fontWeight: 700 }}>{booking.phone}</a> before you answer.</>
                        : <> If you&apos;re unsure why, reach out before you answer.</>}
                    </>
                  )}
                </div>
                {/* Optional note the DJ sends back to the host with their answer. */}
                <div style={{ marginBottom: '.6rem' }}>
                  <label style={{ fontSize: '.7rem', color: 'var(--muted,#8a8aa0)', display: 'block', marginBottom: 4 }}>
                    Add a note for {booking.requester_name || 'the host'} (optional) — sent with your answer
                  </label>
                  <textarea
                    value={cancelNote}
                    onChange={(e) => setCancelNote(e.target.value)}
                    placeholder="e.g. Sorry it didn't work out — happy to help with a future date."
                    rows={2}
                    style={{ width: '100%', boxSizing: 'border-box', background: '#0c0c11', border: '1px solid rgba(255,255,255,.18)', borderRadius: 7, padding: '8px 10px', color: '#fff', fontSize: '.82rem', resize: 'vertical' }}
                  />
                </div>
                {!cancelConfirming ? (
                  <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      disabled={cancelBusy}
                      onClick={() => setCancelConfirming(true)}
                      style={{ background: 'transparent', border: '1px solid rgba(255,118,118,.5)', color: '#ff7676', fontWeight: 700, fontSize: '.75rem', padding: '.45rem .8rem', borderRadius: 6, cursor: 'pointer' }}
                    >
                      Accept — cancel booking
                    </button>
                    <button
                      type="button"
                      disabled={cancelBusy}
                      onClick={async () => {
                        const r = await postCancel({ action: 'decline', note: cancelNote.trim() || undefined });
                        if (r) {
                          setCancelState((s) => ({ ...s, status: 'declined' }));
                          setDeclinedJustNow(true);
                        }
                      }}
                      style={{ background: 'transparent', border: `1px solid ${NEON}`, color: NEON, fontWeight: 700, fontSize: '.75rem', padding: '.45rem .8rem', borderRadius: 6, cursor: 'pointer' }}
                    >
                      {cancelBusy ? 'Saving…' : 'Decline — keep booking'}
                    </button>
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: '.75rem', color: 'var(--white,#fff)', fontWeight: 700, marginBottom: '.5rem' }}>
                      Are you sure? This cancels the booking.
                    </div>
                    <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={cancelBusy}
                        onClick={async () => {
                          const r = await postCancel({ action: 'accept', note: cancelNote.trim() || undefined });
                          if (r) setCancelState((s) => ({ ...s, status: 'accepted' }));
                        }}
                        style={{ background: '#c0392b', border: 'none', color: '#fff', fontWeight: 700, fontSize: '.75rem', padding: '.45rem .8rem', borderRadius: 6, cursor: 'pointer' }}
                      >
                        {cancelBusy ? 'Cancelling…' : 'Yes, cancel it'}
                      </button>
                      <button
                        type="button"
                        disabled={cancelBusy}
                        onClick={() => setCancelConfirming(false)}
                        style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.2)', color: 'var(--muted,#8a8aa0)', fontWeight: 700, fontSize: '.75rem', padding: '.45rem .8rem', borderRadius: 6, cursor: 'pointer' }}
                      >
                        Go back
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          ) : cancelState.status === 'accepted' ? (
            <div style={{ fontSize: '.78rem', color: '#ff7676', fontWeight: 700 }}>
              This booking has been cancelled.
            </div>
          ) : declinedJustNow || cancelState.status === 'declined' ? (
            <div style={{ fontSize: '.78rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.5 }}>
              <strong style={{ color: NEON }}>Cancellation declined — this booking still stands.</strong>
              {booking.phone ? (
                <> The next step is a conversation, not the app. Call {booking.requester_name || 'the host'} on{' '}
                  <a href={`tel:${String(booking.phone).replace(/[^\d+]/g, '')}`} style={{ color: NEON, fontWeight: 700 }}>{booking.phone}</a>.
                </>
              ) : (
                <> The next step is a conversation, not the app — reach out to {booking.requester_name || 'the host'} directly.</>
              )}
            </div>
          ) : (
            /* Bottom-right of the panel, in an outlined box rather than a bare
               underlined link — findable, but sitting apart from the actions
               a DJ actually wants to click. OWNER-ONLY: teammates don't get to
               start a cancellation. The reason form opens as a centered popup. */
            roleCanRequestCancel ? (
              // A manual booking with no signed contract is the DJ's to end:
              // "Cancel event" cancels it immediately (confirmDirectCancel).
              // Everything else — online bookings, or a manual booking with a
              // signed contract — goes through "Request cancellation" (the host
              // must confirm).
              (booking.is_manual && !contractAgreed) ? (
                <button
                  type="button"
                  onClick={confirmDirectCancel}
                  style={{
                    display: 'block', marginLeft: 'auto', background: 'transparent',
                    border: '1px solid rgba(255,118,118,.5)', borderRadius: 6,
                    padding: '.4rem .7rem', color: '#ff7676', fontSize: '.72rem',
                    fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  Cancel event
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setCancelFormOpen(true)}
                    style={{
                      display: 'block',
                      marginLeft: 'auto',
                      background: 'transparent',
                      border: '1px solid rgba(255,255,255,.18)',
                      borderRadius: 6,
                      padding: '.4rem .7rem',
                      color: 'var(--muted,#8a8aa0)',
                      fontSize: '.72rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Request cancellation
                  </button>

                  {/* Reason popup — a centered modal instead of an inline form. */}
                  {cancelFormOpen && (
                    <div
                      onClick={() => { setCancelFormOpen(false); setCancelReason(''); setCancelErr(null); }}
                      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}
                    >
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{ width: '100%', maxWidth: 440, background: 'var(--card,#15151f)', border: '1px solid rgba(255,255,255,.12)', borderRadius: 12, padding: '1.1rem 1.2rem', boxShadow: '0 20px 60px rgba(0,0,0,.5)' }}
                      >
                        <div style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--white,#fff)', marginBottom: '.5rem' }}>Request cancellation</div>
                        <div style={{ fontSize: '.8rem', color: 'var(--muted,#8a8aa0)', lineHeight: 1.5, marginBottom: '.75rem' }}>
                          {booking.requester_name || 'The host'} will be emailed and can accept or decline. The booking stays on until they answer.
                        </div>
                        <textarea
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          placeholder="Reason (optional) — telling them why saves a phone call"
                          rows={3}
                          autoFocus
                          style={{ width: '100%', background: 'rgba(0,0,0,.25)', border: '1px solid rgba(255,255,255,.15)', borderRadius: 6, color: 'var(--white,#fff)', fontSize: '.82rem', padding: '.55rem .65rem', marginBottom: '.75rem', resize: 'vertical', fontFamily: 'inherit', boxSizing: 'border-box' }}
                        />
                        {cancelErr && <div style={{ color: '#ff6b6b', fontSize: '.78rem', marginBottom: '.6rem' }}>{cancelErr}</div>}
                        <div style={{ display: 'flex', gap: '.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            disabled={cancelBusy}
                            onClick={() => { setCancelFormOpen(false); setCancelReason(''); setCancelErr(null); }}
                            style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.2)', color: 'var(--muted,#8a8aa0)', fontWeight: 700, fontSize: '.8rem', padding: '.5rem .9rem', borderRadius: 7, cursor: 'pointer' }}
                          >
                            Never mind
                          </button>
                          <button
                            type="button"
                            disabled={cancelBusy}
                            onClick={async () => {
                              const r = await postCancel({ action: 'request', reason: cancelReason });
                              if (r) {
                                setCancelState({ status: 'requested', requestedBy: 'dj', reason: cancelReason.trim() || null });
                                setCancelFormOpen(false);
                              }
                            }}
                            style={{ background: 'transparent', border: '1px solid rgba(255,118,118,.5)', color: '#ff7676', fontWeight: 700, fontSize: '.8rem', padding: '.5rem .9rem', borderRadius: 7, cursor: 'pointer' }}
                          >
                            {cancelBusy ? 'Sending…' : 'Send cancellation request'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )
            ) : null
          )}
        </div>
      )}
      {riderChooserOpen && (
        <RiderSendModal bookingId={booking.id} onClose={() => setRiderChooserOpen(false)} />
      )}
      {sendOpen && (
        <PlannerSendModal
          bookingId={booking.id}
          canEditTemplate={canSettings(actingRole)}
          onClose={() => setSendOpen(false)}
          onSent={(r) => {
            setSendOpen(false);
            onPlannerChange(booking.id, {
              id: r.id,
              status: r.status,
              // A fresh planner is prefilled, so it is NOT 0 answered — but the
              // count lives on the server. 0/0 makes the fraction fall back to
              // "Pending" (see the caption), which is honest until the next
              // load rather than a number invented here.
              answered: 0,
              total: 0,
            });
            // Created but not emailed (dead Resend key). The link works; say so.
            if (r.warning) setPlannerErr(r.warning);
            // Refresh so the log's "Planner & Playlist sent" entry appears now.
            onMutated?.();
          }}
        />
      )}
    </div>
  );
}


