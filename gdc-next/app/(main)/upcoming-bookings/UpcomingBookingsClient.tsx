'use client';

// UpcomingBookingsClient — DJ's own future schedule view.
//
// Renders the list grouped by month (most recent month first), shows each
// upcoming approved/manual booking as a single row, and provides an
// "+ Add Manual Booking" CTA that opens a modal with the right fields for
// the DJ's type.
//
// Form fields per role:
//   - Club/Bar DJ: date · start · end · venue name · address (Nominatim) ·
//     venue type (bar/club) · set type (opening/headliner/closing/opening+closing)
//   - Mobile DJ:   date · start · end · venue name (optional) · address ·
//     event type
//
// Daily-cap rule applied at form save:
//   - Club: max 1 booking per date (real + manual combined). Soft block.
//   - Mobile: max users.booking_settings.mob_bookings_per_day per date. Soft block.

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { type MobilePackage } from '../[slug]/bookingSettings';

import styles from './upcomingBookings.module.css';
import type { UpcomingBooking, BookingPayment, BookingPlannerSummary } from './page';
import { canUsePro, type AccessFields } from '@/lib/access';
import dynamic from 'next/dynamic';
import MonthlyStory from './MonthlyStory';
// Lazy-loaded: the ~2,000-line add/edit modal is only mounted when the DJ
// opens it, so it stays out of the initial Upcoming Bookings bundle.
const AddManualBookingModal = dynamic(() => import('./AddManualBookingModal'), { ssr: false });
import CalendarSyncButton from './CalendarSyncButton';
import BookingRow from './BookingRow';
import SampleBooking from '@/components/SampleBooking';
import { useConfirm } from '@/components/ConfirmModal';

import { canAcceptBookings, canSendContracts, canRequestDeposit, type ActingRole } from '@/lib/acting';

interface Props {
  userId: string;
  actingRole?: ActingRole;
  djType: 'club' | 'mobile';
  djCountry: string;
  djName: string;
  bookingsPerDay: number;
  initialBookings: UpcomingBooking[];
  // The DJ's saved mobile packages by category ('general' | 'wedding' |
  // 'mitzvah'), used to populate the manual-booking package dropdown.
  mobPackages: Record<string, MobilePackage[]> | null;
  // The DJ's global add-ons (booking_settings.mob_addons) — passed to the manual
  // booking form so extras can be attached by hand. Optional / loosely typed; the
  // modal filters to active ones itself.
  mobAddons?: unknown;
  // Archive mode — used by the dedicated /past-bookings page. Renders the same
  // rows read-only-ish (no add / schedule tools), newest-first, "Past Bookings".
  archive?: boolean;
  // booking_payments rows keyed by booking_id, loaded server-side by the page
  // (the generated Supabase types predate the table, so the page casts to an
  // untyped client for that one query). Purely informational — never gates.
  initialPayments?: Record<string, BookingPayment[]>;
  // booking_planners, reduced to a fraction server-side (the answers never come
  // to the browser). Keyed by booking_id; absent = never requested.
  initialPlanners?: Record<string, BookingPlannerSummary>;
  // Subscription- + settings-derived gating, computed server-side against the
  // OWNER's account (acting.djId) so a teammate inherits the owner's tier and
  // settings. The client can't read these itself: the owner's users row is
  // hidden from a teammate by RLS. All optional — the /past-bookings archive
  // mount doesn't pass them and doesn't gate on them.
  canPro?: boolean;
  plannerLeadDays?: number;
  isPaid?: boolean;
  // DJ's auto-send-receipt toggles — when on, a receipt is auto-sent on paid, so
  // the card menu reads "Re-send receipt" rather than "Send receipt".
  autoDepositReceipt?: boolean;
  autoBalanceReceipt?: boolean;
  settingsCurrency?: string;
  requireContract?: boolean;
  riderEnabled?: boolean;
  guestlistEnabled?: boolean;
  clubDepositPct?: number;
  mobDepositPct?: number;
  taxPct?: number;
  // DJ home base — used to show driving distance to each booking's venue.
  djZip?: string | null;
  djCity?: string | null;
  djState?: string | null;
  // SERVER-SIDE pagination (used by the Past page, whose archive grows without
  // bound). When set, the page has already sliced to this page's rows and the
  // pager navigates ?page= instead of slicing in the browser. serverPage is
  // 0-based; serverTotal is the full count across all pages.
  serverPaged?: boolean;
  serverPage?: number;
  serverTotal?: number;
  serverPageSize?: number;
  // Upcoming is server-paged too: the sort is URL-driven (?sort=), so the page
  // tells us which sort it fetched, and the New-activity badge count across ALL
  // upcoming bookings (not just this page's rows).
  initialSort?: 'date' | 'recent' | 'activity';
  activityTotal?: number;
  // One ISO timestamp per upcoming booking that has host activity (across the
  // FULL set, not just this page). The badge counts only the ones NEWER than
  // the last time the DJ reviewed the New-activity view, so it clears when seen.
  activityAts?: string[];
  // These are all computed over the FULL upcoming set server-side, because this
  // page's `bookings` is only one slice now. Used when serverPaged.
  upcomingTotal?: number;                       // count of all upcoming (non-activity)
  serverStats?: { upcoming: number; booked30: number; pendingPayments: number; pendingContracts: number };
  serverOverlapIds?: string[];                  // same-day time clashes (club only)
  serverLightBookings?: LightBooking[];         // id + a few fields for the add-cap + ?addManual lookup + schedule graphic
}

// Minimal shape of every upcoming booking (all pages), for whole-set checks.
type LightBooking = {
  id: string; event_date: string | null; start_time: string | null; end_time: string | null;
  is_manual: boolean | null; status: string | null; venue_name: string | null; venue_address: string | null; flyer_url: string | null;
};


export default function UpcomingBookingsClient({
  userId, actingRole = 'owner', djType, djCountry, djName, bookingsPerDay, initialBookings, mobPackages, mobAddons, archive = false,
  initialPayments, initialPlanners,
  canPro: canProProp, isPaid: isPaidProp, plannerLeadDays = 14, autoDepositReceipt = true, autoBalanceReceipt = true, settingsCurrency: settingsCurrencyProp,
  requireContract: requireContractProp, riderEnabled: riderEnabledProp,
  guestlistEnabled: guestlistEnabledProp, clubDepositPct: clubDepositPctProp,
  mobDepositPct: mobDepositPctProp, taxPct: taxPctProp,
  djZip = null, djCity = null, djState = null,
  serverPaged = false, serverPage = 0, serverTotal = 0, serverPageSize = 50,
  initialSort = 'date', activityTotal, activityAts,
  upcomingTotal, serverStats, serverOverlapIds, serverLightBookings,
}: Props) {
  const [bookings, setBookings] = useState<UpcomingBooking[]>(initialBookings);
  // Payment ledger rows per booking (booking_payments). Owned at the top so a
  // row's expanded panel can update after request/confirm/waive without a
  // refetch, and so collapse/expand doesn't lose the fresh state.
  const [paymentsMap, setPaymentsMap] = useState<Record<string, BookingPayment[]>>(initialPayments || {});
  function handlePaymentsChange(bookingId: string, rows: BookingPayment[]) {
    setPaymentsMap((prev) => ({ ...prev, [bookingId]: rows }));
  }
  // Planner summaries per booking. Owned at the top for the same reason as the
  // payments: after a Request the row must go amber immediately, and collapsing
  // it must not throw that away.
  //
  // Also mirrored onto booking.planner_status below — the row reads BOTH (the
  // column via this map, and `planner_status` elsewhere), and one updating
  // without the other is how a strip starts contradicting itself.
  const [plannerMap, setPlannerMap] = useState<Record<string, BookingPlannerSummary>>(initialPlanners || {});
  function handlePlannerChange(bookingId: string, row: BookingPlannerSummary) {
    setPlannerMap((prev) => ({ ...prev, [bookingId]: row }));
    setBookings((prev) => prev.map((b) => (
      b.id === bookingId ? { ...b, planner_status: row.status } : b
    )));
  }

  // Re-sync the top-level state with fresh SERVER data whenever it arrives.
  // The booking log is derived from timestamp columns the server stamps (accept,
  // contract, deposit, planner, overtime, cancellation…). Optimistic local
  // updates change status badges but NOT those timestamps, so a log entry never
  // showed until a full reload. Actions now call `refresh()` (router.refresh),
  // which re-runs the server page; these effects then flow the fresh
  // bookings/payments/planner rows — timestamps and all — into state, so the log
  // updates in place. (Server data is authoritative; it supersedes the optimistic
  // copy the instant the refresh lands.)
  const router = useRouter();
  // Fetch fresh server data WITHOUT the page appearing to reload. Wrapping the
  // router.refresh() in a transition keeps the current UI on screen and fully
  // interactive while the new data streams in the background, then swaps it in —
  // so an action (mark paid, cancel, request…) updates the log/timestamps in
  // place instead of flashing a refresh. The optimistic local update already
  // reflected the change instantly; this just reconciles quietly.
  const [, startRefresh] = useTransition();
  const refresh = () => startRefresh(() => router.refresh());
  useEffect(() => { setBookings(initialBookings); }, [initialBookings]);
  useEffect(() => { setPaymentsMap(initialPayments || {}); }, [initialPayments]);
  useEffect(() => { setPlannerMap(initialPlanners || {}); }, [initialPlanners]);
  // The DJ's standing club deposit % (from booking_settings). Lets club
  // booking cards show the deposit even when it wasn't stored per-booking —
  // matching what the contract applies.
  // NOTE on initial values: these are seeded from SERVER-computed props (the
  // owner's account, via acting.djId + admin). The effect below still refreshes
  // them from a live users read for OWNERS, but a TEAMMATE can't read the
  // owner's users row (RLS), so the props are the only correct source there.
  const [clubDepositPct, setClubDepositPct] = useState<number>(clubDepositPctProp ?? 0);
  const [riderEnabled, setRiderEnabled] = useState<boolean>(riderEnabledProp ?? false);
  const [guestlistEnabled, setGuestlistEnabled] = useState<boolean>(guestlistEnabledProp ?? false);
  const [canAddonSettings, setCanAddonSettings] = useState(false);
  // Mobile equivalent. Was never read: nothing on this page needed it until
  // the manual-booking form started seeding its deposit toggle from settings.
  const [mobDepositPct, setMobDepositPct] = useState<number>(mobDepositPctProp ?? 0);
  // booking_settings.rate_currency. Club already had this; mobile never did,
  // so mobile money has been printed with a hardcoded "$" everywhere.
  const [settingsCurrency, setSettingsCurrency] = useState<string>(settingsCurrencyProp ?? 'USD');
  // The DJ's sales-tax % (only when they've turned tax ON) — shows a Tax line
  // on cards for both DJ types.
  const [taxPct, setTaxPct] = useState<number>(taxPctProp ?? 0);
  // Paid-subscriber flag — the Schedule Graphic tool is premium-only. Uses the
  // app's standard access check: sub_status 'active' or 'grace'.
  const [isPaid, setIsPaid] = useState(isPaidProp ?? false);
  /**
   * Pro (tier 2) — the suite lib/access calls "contracts / deposits / event
   * info sheet". The Planner & Playlist IS the event info sheet.
   *
   * Deliberately NOT `isPaid`. isPaid is sub_status active|grace, which a
   * tier-1 DJ satisfies — they're paying, just not for this. Gating the
   * planner on isPaid would offer Request to someone the server is about to
   * refuse, so the button would work exactly until it didn't.
   *
   * This is a courtesy, not the paywall. The paywall is in
   * /api/planner/request, because anyone can POST there directly.
   */
  const [canPro, setCanPro] = useState(canProProp ?? false);
  // Whether the DJ requires a signed contract per booking — drives the Contract
  // segment in each row's status strip.
  const [requireContract, setRequireContract] = useState(requireContractProp ?? false);
  // Show the Rider & Guest List settings link only for Admin/Manager teammates.
  useEffect(() => {
    let on = true;
    (async () => {
      try {
        const res = await fetch('/api/me');
        const d = (await res.json().catch(() => ({}))) as { isMember?: boolean; role?: string };
        if (on && d.isMember && (d.role === 'admin' || d.role === 'manager')) setCanAddonSettings(true);
      } catch { /* ignore */ }
    })();
    return () => { on = false; };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.from('users').select('booking_settings, sub_status, sub_tier, sub_period_end, comp_tier, comp_expires_at, comp_source').eq('id', userId).maybeSingle();
        const row = data as (AccessFields & { booking_settings?: string | null; sub_status?: string | null }) | null;
        if (!active) return;
        // A TEAMMATE can't read the owner's users row (RLS) — `row` is null.
        // Do NOT fall through: that would reset canPro/deposit/tax/currency to
        // defaults and clobber the correct SERVER-computed props. The props are
        // the source of truth for teammates; only OWNERS get a live refresh here.
        if (!row) return;
        const raw = row?.booking_settings;
        const bs = (typeof raw === 'string' ? JSON.parse(raw) : (raw || {})) as { club_deposit_pct?: number; tax_enabled?: boolean; tax_pct?: number; require_contract?: boolean; rider_enabled?: boolean; guestlist_enabled?: boolean };
        // "Can create a booking" is the same access question as pro: active,
        // grace, comp, or trial all qualify. Checking only sub_status
        // active|grace missed comped and trialing DJs — for them the "Add
        // Booking Manually" button was hidden and the header-dropdown open was
        // silently dropped. canUsePro() is the one helper the server gate uses.
        const paid = !!row && canUsePro(row);
        setIsPaid(paid);
        setCanPro(paid);
        setRequireContract(!!bs?.require_contract);
        setRiderEnabled(!!bs?.rider_enabled);
        setGuestlistEnabled(!!bs?.guestlist_enabled);
        {
          const c = (bs as { rate_currency?: string })?.rate_currency;
          if (c) setSettingsCurrency(c);
        }
        if (djType === 'club') {
          const v = Number(bs?.club_deposit_pct);
          if (Number.isFinite(v) && v > 0) setClubDepositPct(v);
        } else {
          const v = Number((bs as { mob_deposit_pct?: number })?.mob_deposit_pct);
          if (Number.isFinite(v) && v > 0) setMobDepositPct(v);
        }
        if (bs?.tax_enabled) {
          const t = Number(bs?.tax_pct);
          if (Number.isFinite(t) && t > 0) setTaxPct(t);
        }
      } catch { /* ignore — no deposit/tax shown */ }
    })();
    return () => { active = false; };
  }, [djType, userId]);
  // Sort mode for the list: 'date' (default — soonest event first, grouped by
  // month), 'recent' (most recently booked first, flat list), or 'activity'
  // (most recent HOST action first — see last_activity_at from the server).
  // Upcoming is server-paged with a URL-driven sort, so the initial value comes
  // from the page (which read ?sort). The Past archive has no sort bar and stays
  // on 'date'. changeSort() below navigates ?sort= in server-paged mode so the
  // server returns the correctly-ordered page.
  const [sortMode, setSortMode] = useState<'date' | 'recent' | 'activity'>(initialSort);
  // Keep sortMode in step with the URL after a server-paged navigation.
  useEffect(() => { if (serverPaged) setSortMode(initialSort); }, [serverPaged, initialSort]);
  const changeSort = (mode: 'date' | 'recent' | 'activity') => {
    // Opening the New-activity view IS reviewing it — clear the badge. Anything
    // up to now counts as seen; newer host activity bumps it again.
    if (mode === 'activity') markActivitySeen();
    if (serverPaged) {
      setSortMode(mode); // optimistic: flip the active button before the round-trip
      const params = new URLSearchParams(searchParams ? searchParams.toString() : '');
      params.set('sort', mode);
      // A new sort starts at page 1 and drops any focused/opened deep-link so it
      // doesn't stick a stray card onto the fresh list.
      params.delete('page');
      params.delete('open');
      params.delete('card');
      setOpenId(null);
      router.push(`?${params.toString()}`);
    } else {
      setSortMode(mode);
    }
  };
  // Deep link: /upcoming-bookings?filter=activity opens straight into the New
  // activity view — handled by a searchParams-watching effect below so it fires
  // on every URL change (including re-taps while already on this page).
  // Deep link: /upcoming-bookings?open=<bookingId> expands that booking's card
  // and scrolls to it (from the header notification bell). Read after mount to
  // avoid an SSR/client mismatch; the matching row opens once this is set.
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOpenId(new URLSearchParams(window.location.search).get('open'));
    }
  }, []);
  // "New activity" badge: last time the DJ reviewed the New-activity view,
  // persisted in localStorage. The badge counts activity newer than this, so it
  // clears on review and only returns on genuinely newer host activity.
  const ACTIVITY_SEEN_KEY = 'gdc_upcoming_activity_seen';
  const [activitySeen, setActivitySeen] = useState<string | null>(null);
  useEffect(() => {
    try { setActivitySeen(localStorage.getItem(ACTIVITY_SEEN_KEY)); } catch { /* ignore */ }
  }, []);
  const markActivitySeen = () => {
    const now = new Date().toISOString();
    setActivitySeen(now);
    try { localStorage.setItem(ACTIVITY_SEEN_KEY, now); } catch { /* ignore */ }
  };
  // Landing already in the New-activity view (a ?sort=activity load or refresh)
  // also counts as reviewing it.
  useEffect(() => {
    if (initialSort === 'activity') markActivitySeen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const canBookings = canAcceptBookings(actingRole);
  const canContract = canSendContracts(actingRole);
  const canDeposit = canRequestDeposit(actingRole);
  const roleBlockedTitle = 'Your account level doesn\u2019t have access to this. Ask an owner or manager.';
  const [roleMsg, setRoleMsg] = useState<string | null>(null);
  const roleMsgTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function blockRole() {
    setRoleMsg(roleBlockedTitle);
    if (roleMsgTimer.current) clearTimeout(roleMsgTimer.current);
    roleMsgTimer.current = setTimeout(() => setRoleMsg(null), 4000);
  }

  const [showAddModal, setShowAddModal] = useState(false);
  const [showStory, setShowStory] = useState(false);
  // Site-uniform confirm dialog — replaces window.confirm() for delete.
  const { confirm, confirmDialog } = useConfirm();
  // When set, the modal opens in edit mode prefilled with this booking's data.
  // Mutually exclusive with showAddModal — opening one closes the other.
  const [editing, setEditing] = useState<UpcomingBooking | null>(null);
  /**
   * The edit modal was opened by "Add host details…", not by the pencil.
   *
   * Same modal either way, but the intent is different and the modal opens
   * scrolled to the top with Host Details below the fold — so arriving from
   * "Add host details" landed you on a form that looked exactly like the one
   * you'd have got from the pencil, with no sign of the thing you came for.
   *
   * Not derived from "host details are missing": that's true when you click the
   * pencil to fix a typo in the date too, and yanking the scroll position to a
   * block you didn't ask about is its own annoyance. The flag records that you
   * asked.
   */
  const [focusHost, setFocusHost] = useState(false);
  // Optional date to prefill into the add modal when it opens. Set when the
  // page is loaded with `?addManual=YYYY-MM-DD` (used by the public profile
  // calendar's "Add Booking Details" button so the date is already populated).
  const [prefillDate, setPrefillDate] = useState<string>('');
  // When set, after the modal saves successfully we redirect to this URL
  // (typically the profile calendar that opened the modal). Lets the owner
  // edit a booking inline without losing their place on the public profile.
  const [returnToUrl, setReturnToUrl] = useState<string>('');

  // Read URL params on mount: ?addManual=YYYY-MM-DD opens the add modal with
  // that date already populated. If a booking already exists on that date,
  // we open the EDIT modal for it instead so the owner sees their previously
  // entered details. ?returnTo=/path sends them back to that URL after save.
  // Existing mount-only flow: ?addManual=<date> + ?returnTo=. Kept as a
  // one-shot effect because it depends on `initialBookings` snapshot.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const addManual = params.get('addManual');
    const returnTo = params.get('returnTo');
    if (returnTo) setReturnToUrl(returnTo);
    if (addManual) {
      // A manual booking already on this date (full loaded row = edit it here).
      const existing = initialBookings.find(
        (b) => b.event_date === addManual && b.is_manual,
      );
      // Server-paged: the existing manual booking may be on ANOTHER page, so
      // consult the full light list before opening Add — otherwise we'd create
      // a duplicate. If it exists but isn't loaded, open its card to edit there.
      const existsAnywhere = existing || (serverPaged && (serverLightBookings || []).some(
        (b) => b.event_date === addManual && b.is_manual,
      ));
      if (existing) {
        setEditing(existing);
      } else if (existsAnywhere) {
        const url = new URL(window.location.href);
        url.searchParams.delete('addManual');
        const hit = (serverLightBookings || []).find((b) => b.event_date === addManual && b.is_manual);
        if (hit) url.searchParams.set('card', hit.id);
        router.replace(`${url.pathname}${url.search}`);
        return;
      } else {
        setPrefillDate(addManual);
        setShowAddModal(true);
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('addManual');
      url.searchParams.delete('returnTo');
      window.history.replaceState(null, '', url.toString());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?add=1 — fired from the header DJ-menu's "Add Booking Manually" option.
  // Watches the URL via Next's useSearchParams so it fires on EVERY URL
  // change, including when the user is already on /upcoming-bookings and
  // taps the dropdown again (which doesn't remount the component).
  //
  // isPaid loads ASYNCHRONOUSLY (a users row fetch). Navigating here fresh —
  // e.g. from the burger menu on another page — lands with isPaid still false,
  // so checking it right here would drop the request and the modal would never
  // open even for a subscriber. Instead we record the intent, strip the param,
  // and let the effect below open the modal the moment isPaid resolves true.
  const [pendingAdd, setPendingAdd] = useState(false);
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams?.get('add') === '1') {
      setPendingAdd(true);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('add');
        window.history.replaceState(null, '', url.toString());
      }
    }
  }, [searchParams]);

  // Switch to the New activity view whenever ?filter=activity appears — fires on
  // EVERY URL change (via useSearchParams), so the bell's "View more" works even
  // when the DJ is already on /upcoming-bookings (no remount). The param is then
  // stripped so re-sorting by date later isn't overridden on the next render.
  useEffect(() => {
    if (searchParams?.get('filter') !== 'activity') return;
    // Arriving on the activity view (e.g. from the header bell's "View more")
    // counts as reviewing it — clear the badge.
    markActivitySeen();
    if (serverPaged) {
      // Server-paged: the activity view is a different server query, so navigate
      // ?sort=activity (dropping ?filter and ?page) rather than just flipping
      // local state.
      const params = new URLSearchParams(searchParams ? searchParams.toString() : '');
      params.delete('filter');
      params.delete('page');
      params.set('sort', 'activity');
      router.replace(`?${params.toString()}`);
    } else {
      setSortMode('activity');
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('filter');
        window.history.replaceState(null, '', url.toString());
      }
    }
  }, [searchParams, serverPaged, router]);

  // Open the add modal once we KNOW the DJ is a subscriber. Kept subscriber-only
  // on purpose — a lapsed DJ can't create new bookings, so the request simply
  // waits (and never fires) rather than opening a form that can't save.
  useEffect(() => {
    if (pendingAdd && isPaid) {
      setShowAddModal(true);
      setPendingAdd(false);
    }
  }, [pendingAdd, isPaid]);

  // Group by month (YYYY-MM). Upcoming: soonest month first, ascending dates.
  // Archive (Past): most-recent month first, most-recent date first.
  const grouped = useMemo(() => {
    const map = new Map<string, UpcomingBooking[]>();
    for (const b of bookings) {
      if (!b.event_date) continue;
      const key = b.event_date.slice(0, 7);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(b);
    }
    for (const arr of map.values()) arr.sort((a, b) => (a.event_date || '').localeCompare(b.event_date || ''));
    const entries = Array.from(map.entries());
    if (archive) {
      entries.sort((a, b) => b[0].localeCompare(a[0]));
      for (const [, arr] of entries) arr.reverse();
      return entries;
    }
    return entries.sort((a, b) => a[0].localeCompare(b[0]));
  }, [bookings, archive]);

  // Flat list sorted by most recently booked first (created_at desc). Used
  // when the sort toggle is set to "Recently booked".
  const recentList = useMemo(() => {
    return [...bookings]
      .filter((b) => b.event_date)
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  }, [bookings]);

  // Flat list of ONLY the bookings a host has recently acted on, most recent
  // first. This is a FILTER, not just a sort: a booking with no host activity
  // doesn't belong in the "New activity" view at all, so every row shown here
  // has a highlighted stage.
  const activityList = useMemo(() => {
    return [...bookings]
      .filter((b) => b.event_date && b.last_activity_at)
      .sort((a, b) => Date.parse(b.last_activity_at || '') - Date.parse(a.last_activity_at || ''));
  }, [bookings]);
  // The badge counts only the activity the DJ hasn't reviewed yet. We stamp a
  // "last seen" time in localStorage when they open the New-activity view; the
  // badge then counts activity NEWER than that — the same seen-key model the
  // header bell uses, so the number clears when reviewed and reappears only on
  // genuinely newer host activity. activityAts carries one timestamp per
  // upcoming booking with activity across the FULL set (server-computed); we
  // fall back to the loaded rows if it's absent.
  const seenT = activitySeen ? Date.parse(activitySeen) : Number.NEGATIVE_INFINITY;
  const activityCount = useMemo(() => {
    if (Array.isArray(activityAts)) {
      return activityAts.reduce((n, t) => (Date.parse(t) > seenT ? n + 1 : n), 0);
    }
    return bookings.reduce(
      (n, b) => (b.last_activity_at && Date.parse(b.last_activity_at) > seenT ? n + 1 : n),
      0,
    );
  }, [activityAts, bookings, seenT]);

  // ── Pagination ──────────────────────────────────────────────────────────
  // Each booking row is a heavy component (pipeline, payments, effects), so
  // rendering the whole list (up to the server's 200-row cap) at once bogs the
  // page down. We render a safe number per page and page through the rest.
  const PAGE_SIZE = 50;
  const [page, setPage] = useState(0);
  // The full ordered list for the current view, BEFORE paging. The date view
  // flattens the month groups in display order so paging is consistent.
  const orderedList = useMemo(() => {
    if (sortMode === 'activity') return activityList;
    if (sortMode === 'recent') return recentList;
    return grouped.flatMap(([, items]) => items);
  }, [sortMode, activityList, recentList, grouped]);
  const loadedCount = orderedList.length;
  // When the SERVER paginates (Past archive), the loaded rows are exactly one
  // page and the pager navigates ?page=; otherwise we slice in the browser.
  const totalCount = serverPaged ? serverTotal : loadedCount;
  const pageCount = serverPaged
    ? Math.max(1, Math.ceil(serverTotal / (serverPageSize || PAGE_SIZE)))
    : Math.max(1, Math.ceil(loadedCount / PAGE_SIZE));
  const safePage = serverPaged ? serverPage : Math.min(page, pageCount - 1);
  // Switching view (or the Past/Upcoming tab) resets client paging.
  useEffect(() => { setPage(0); }, [sortMode, archive]);
  // Deep link (?open=) may point at a booking on a later page — jump to it.
  // (Client paging only; server-paged archive isn't deep-linked this way.)
  useEffect(() => {
    if (serverPaged || !openId) return;
    const i = orderedList.findIndex((b) => b.id === openId);
    if (i >= 0) setPage(Math.floor(i / PAGE_SIZE));
  }, [serverPaged, openId, orderedList]);
  const pagedList = useMemo(
    () => (serverPaged ? orderedList : orderedList.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)),
    [serverPaged, orderedList, safePage],
  );
  // Re-group the current page's rows by month (date view), preserving order.
  const pagedGrouped = useMemo(() => {
    const out: [string, UpcomingBooking[]][] = [];
    const idx = new Map<string, number>();
    for (const b of pagedList) {
      const key = (b.event_date || '').slice(0, 7);
      if (!idx.has(key)) { idx.set(key, out.length); out.push([key, []]); }
      out[idx.get(key)!][1].push(b);
    }
    return out;
  }, [pagedList]);
  // Go to a 0-based page. Server-paged mode navigates the URL (?page=, 1-based);
  // client mode updates local state. Both scroll back to the top.
  const goToPage = (p: number) => {
    const target = Math.max(0, Math.min(pageCount - 1, p));
    if (serverPaged) {
      const params = new URLSearchParams(searchParams ? searchParams.toString() : '');
      params.set('page', String(target + 1));
      // Paging away drops any deep-linked card/open so it doesn't get re-appended
      // to every page and auto-open on each one.
      params.delete('open');
      params.delete('card');
      setOpenId(null);
      router.push(`?${params.toString()}`);
    } else {
      setPage(target);
    }
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // One booking row, with its full prop set — shared by the list views and the
  // focused single-card view so they never drift apart.
  const renderRow = (b: UpcomingBooking, showNewActivity: boolean, forceOpen = false) => (
    <BookingRow
      key={b.id}
      booking={b}
      showNewActivity={showNewActivity}
      defaultOpen={forceOpen || (!!openId && b.id === openId)}
      djType={djType}
      userId={userId}
      actingRole={actingRole}
      clubDepositPct={clubDepositPct} riderEnabled={riderEnabled} guestlistEnabled={guestlistEnabled}
      taxPct={taxPct}
      djZip={djZip} djCity={djCity} djState={djState}
      requireContract={requireContract}
      archive={archive}
      payments={paymentsMap[b.id] || []}
      onPaymentsChange={handlePaymentsChange}
      onMutated={refresh}
      canPro={canPro}
      plannerLeadDays={plannerLeadDays}
      autoDepositReceipt={autoDepositReceipt}
      autoBalanceReceipt={autoBalanceReceipt}
      planner={plannerMap[b.id]}
      onPlannerChange={handlePlannerChange}
      overlaps={overlapIds.has(b.id)}
      onDelete={canBookings && b.is_manual ? () => handleDelete(b.id) : undefined}
      onEdit={canBookings && !archive && b.is_manual ? () => setEditing(b) : undefined}
      onAddHost={canBookings && !archive && b.is_manual ? () => { setEditing(b); setFocusHost(true); } : undefined}
    />
  );

  // Focused single-card view — the bell links here (?card=<id>) so a tap opens
  // that one booking, interactive, instead of the whole list.
  const focusId = searchParams?.get('card') || null;
  const focusedBooking = focusId ? bookings.find((b) => b.id === focusId) || null : null;

  // Dashboard summary stats (desktop only). Cancelled bookings are excluded.
  // Server-paged: the page computed these over ALL upcoming bookings (this
  // page's `bookings` is only one slice), so prefer that. Fall back to the
  // local computation for the non-paged path.
  const localDashStats = useMemo(() => {
    const d30 = new Date(); d30.setDate(d30.getDate() - 30);
    const d30iso = d30.toISOString();
    const isCancelled = (b: UpcomingBooking) => b.status === 'cancelled' || b.cancel_status === 'accepted';
    const outstanding = (s: string) => s === 'requested' || s === 'pending_confirmation' || s === 'partial';
    let upcoming = 0, booked30 = 0, pendingPayments = 0, pendingContracts = 0;
    for (const b of bookings) {
      // Cancelled bookings are not "upcoming" and their contracts are not
      // "pending", so they drop out of every count here. (Cancelled rows still
      // RENDER in the list below with a CANCELLED badge — they just don't tally.)
      if (isCancelled(b)) continue;
      // Total Upcoming Bookings: every remaining booking with an event date.
      // The server already limits this view to upcoming events, so no date
      // cutoff is needed — and avoiding one keeps today's bookings included
      // regardless of the UTC/local date boundary.
      if (b.event_date) upcoming++;
      const when = b.accepted_at || b.created_at || '';
      if (when && when >= d30iso) booked30++;
      // "Pending" contract means SENT and waiting on the client
      // (awaiting_client) — the SAME rule the row's contract column uses to
      // print "Pending". Two carve-outs match that column exactly:
      //   • awaiting_dj is the DJ's own unsigned draft (shown "Not Sent") — not pending.
      //   • a contract manually marked complete (status_overrides.contract)
      //     shows "Complete" on the row even while its status is still
      //     awaiting_client, so it must NOT be counted as pending here.
      if (b.contract_status === 'awaiting_client' && !b.status_overrides?.contract) {
        pendingContracts++;
      }
      for (const r of (paymentsMap[b.id] || [])) {
        if (outstanding(r.status)) pendingPayments++;
      }
    }
    return { upcoming, booked30, pendingPayments, pendingContracts };
  }, [bookings, paymentsMap]);
  const dashStats = serverPaged && serverStats ? serverStats : localDashStats;

  // IDs of bookings whose time range overlaps another booking on the SAME
  // date — CLUB/BAR DJs only (a club DJ can't be in two places at once).
  // Mobile DJs can accept multiple same-day bookings, so this is empty for
  // them. Times are "HH:MM"; an end at/before start wraps past midnight.
  const overlapIds = useMemo(() => {
    // Server-paged: overlaps were computed over the full set (a same-day clash
    // can straddle a page boundary), so use that list.
    if (serverPaged && serverOverlapIds) return new Set(serverOverlapIds);
    if (djType !== 'club') return new Set<string>();
    const toRange = (b: UpcomingBooking): [number, number] | null => {
      if (!b.start_time || !b.end_time) return null;
      const [sh, sm] = b.start_time.split(':').map(Number);
      const [eh, em] = b.end_time.split(':').map(Number);
      if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return null;
      const start = sh * 60 + sm;
      let end = eh * 60 + em;
      if (end <= start) end += 24 * 60; // wraps past midnight
      return [start, end];
    };
    const byDate = new Map<string, UpcomingBooking[]>();
    for (const b of bookings) {
      if (!b.event_date) continue;
      if (!byDate.has(b.event_date)) byDate.set(b.event_date, []);
      byDate.get(b.event_date)!.push(b);
    }
    const ids = new Set<string>();
    for (const sameDay of byDate.values()) {
      if (sameDay.length < 2) continue;
      for (let i = 0; i < sameDay.length; i++) {
        for (let j = i + 1; j < sameDay.length; j++) {
          const r1 = toRange(sameDay[i]);
          const r2 = toRange(sameDay[j]);
          if (!r1 || !r2) continue;
          // Overlap when one starts before the other ends, both ways.
          if (r1[0] < r2[1] && r2[0] < r1[1]) {
            ids.add(sameDay[i].id);
            ids.add(sameDay[j].id);
          }
        }
      }
    }
    return ids;
  }, [bookings, djType, serverPaged, serverOverlapIds]);

  // Whether the DJ has ANY upcoming bookings at all. Server-paged: the current
  // page's `bookings` can be empty (e.g. New-activity view with none, or a page
  // past the end) while the DJ still has bookings — so trust the full total, not
  // this slice. Keeps the sort bar visible and shows the right empty-state.
  // Past (archive) is server-paged too but doesn't send upcomingTotal; its
  // serverTotal is the full past count, so fall back to that.
  const hasAnyUpcoming = serverPaged ? ((upcomingTotal ?? serverTotal) > 0) : (bookings.length > 0);
  // Full-set booking list for whole-set checks (add-cap, ?addManual lookup, the
  // schedule graphic). Server-paged uses the light list the page computed over
  // every upcoming booking; otherwise the loaded rows are the full set.
  const fullBookings = (serverPaged && serverLightBookings ? serverLightBookings : bookings) as UpcomingBooking[];

  function monthLabel(key: string): string {
    const [y, m] = key.split('-').map((s) => parseInt(s, 10));
    const date = new Date(y, m - 1, 1);
    return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase();
  }

  async function handleAdded(newBooking: UpcomingBooking) {
    setBookings((prev) => {
      const next = [...prev, newBooking];
      next.sort((a, b) => {
        const da = (a.event_date || '') + ' ' + (a.start_time || '');
        const db = (b.event_date || '') + ' ' + (b.start_time || '');
        return da.localeCompare(db);
      });
      return next;
    });
    setShowAddModal(false);
    // If we were opened via ?returnTo (typically from the public calendar),
    // bounce back so the owner doesn't lose context.
    if (returnToUrl && typeof window !== 'undefined') {
      window.location.href = returnToUrl;
    }
  }

  // Replace an existing booking in local state with the updated row. Re-sorts
  // in case the date/time changed and the row needs to move months.
  async function handleUpdated(updated: UpcomingBooking) {
    setBookings((prev) => {
      const next = prev.map((b) => (b.id === updated.id ? updated : b));
      next.sort((a, b) => {
        const da = (a.event_date || '') + ' ' + (a.start_time || '');
        const db = (b.event_date || '') + ' ' + (b.start_time || '');
        return da.localeCompare(db);
      });
      return next;
    });
    setEditing(null);
    if (returnToUrl && typeof window !== 'undefined') {
      window.location.href = returnToUrl;
    }
  }

  async function handleDelete(id: string) {
    const ok = await confirm({
      title: 'Delete this manual booking?',
      message: 'This cannot be undone.',
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      variant: 'danger',
    });
    if (!ok) return;
    // Route through the gated server endpoint (manager+ only, scoped to the
    // owner). A browser DELETE is silently dropped by RLS for a teammate, which
    // left the booking in the DB while the UI removed it.
    const res = await fetch('/api/bookings/manual', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      alert('Delete failed: ' + (j?.error || 'Could not delete.'));
      return;
    }
    setBookings((prev) => prev.filter((b) => b.id !== id));
  }

  const roleToast = roleMsg ? (
    <div role="status" style={{ position: 'fixed', left: '50%', bottom: 24, transform: 'translateX(-50%)', zIndex: 100000, background: 'rgba(20,20,28,.98)', border: '1px solid rgba(255,95,95,.5)', color: '#ffd9d9', borderRadius: 10, padding: '.7rem 1.1rem', fontSize: '.82rem', maxWidth: 360, textAlign: 'center', boxShadow: '0 8px 30px rgba(0,0,0,.6)' }} onClick={() => setRoleMsg(null)}>{roleMsg}</div>
  ) : null;

  return (
    <div className={styles.page}>
      {confirmDialog}
      {roleToast}
      {focusedBooking ? (
        /* Focused single-card view (from a notification). The whole list, stats
           and pager are hidden; just this one card, open, with a way back. */
        <>
          <div style={{ padding: '1rem 0 .5rem' }}>
            <Link href={archive ? '/past-bookings' : '/upcoming-bookings'} className={styles.backLink} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>← All bookings</Link>
          </div>
          <div className={`${styles.monthList} ${djType === 'club' ? styles.monthListClub : ''}`}>
            <div className={styles.monthItems}>
              {renderRow(focusedBooking, false, true)}
            </div>
          </div>
        </>
      ) : (
      <>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>{archive ? 'Past Bookings' : 'Upcoming Bookings'}</h1>
          {/* Past Bookings keeps its "Back to upcoming bookings" link; the main
              Upcoming Bookings page no longer shows the "Back to booking
              requests" link. */}
          {archive && (
            <Link href="/upcoming-bookings" className={styles.backLink}>
              ← Back to upcoming bookings
            </Link>
          )}
        </div>
        <div style={{ display: 'flex', gap: '.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {canAddonSettings && djType === 'club' && (
            <Link href="/team-settings" className={styles.addBtn} style={{ textDecoration: 'none' }}>
              Rider &amp; Guest List settings
            </Link>
          )}
          {/* Manual add is a NEW booking — a paid action. A DJ whose
              subscription lapsed can still see and manage their existing
              bookings, but can't create new ones, so the button is hidden
              once they're no longer active/grace (isPaid === false). */}
          {!archive && isPaid && (
            <button type="button" onClick={() => { if (!canBookings) { blockRole(); return; } setShowAddModal(true); }} title={!canBookings ? roleBlockedTitle : undefined} className={styles.addBtn} style={!canBookings ? { opacity: 0.5 } : undefined}>
              + Add Booking Manually
            </button>
          )}
        </div>
      </div>

      {/* Sample booking — a dismissable demo card for new DJs so they can see
          what a booking looks like and tour its parts. Owner view only (a
          teammate's dashboard isn't their onboarding), Upcoming page only. */}
      {!archive && actingRole === 'owner' && (
        <SampleBooking djType={djType} userId={userId} />
      )}

      {/* Summary stat boxes — desktop only (hidden on mobile via CSS). */}
      {!archive && (
        <div className={styles.statBoxes}>
          {([
            // "Upcoming" is every booking dated today or later — there's no day
            // window, so the muted note says so rather than naming a number of
            // days.
            ['Total Upcoming Bookings', dashStats.upcoming, 'Today onward'],
            ['Total Booked — Last 30 Days', dashStats.booked30],
            ['Pending Payment Requests', dashStats.pendingPayments],
            ['Pending Contracts', dashStats.pendingContracts],
          ] as [string, number, string?][]).map(([label, value, note]) => (
            <div key={label} className={styles.statBox}>
              <div className={styles.statBoxNum}>{value}</div>
              <div className={styles.statBoxLabel}>{label}</div>
              {note && <div className={styles.statBoxNote}>{note}</div>}
            </div>
          ))}
        </div>
      )}

      {!archive && hasAnyUpcoming && (
        <div className={styles.sortBar} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap' }}>
          <span className={styles.sortLabel}>Sort:</span>
          {/* Desktop: the three sort options as a button group. */}
          <div className={styles.sortBtns}>
            <button
              type="button"
              className={`${styles.sortBtn} ${sortMode === 'date' ? styles.sortBtnActive : ''}`}
              onClick={() => changeSort('date')}
            >
              By date
            </button>
            <button
              type="button"
              className={`${styles.sortBtn} ${sortMode === 'recent' ? styles.sortBtnActive : ''}`}
              onClick={() => changeSort('recent')}
            >
              Recently booked
            </button>
            <button
              type="button"
              className={`${styles.sortBtn} ${sortMode === 'activity' ? styles.sortBtnActive : ''}`}
              onClick={() => changeSort('activity')}
              title="Bookings where the host recently did something — signed, paid, submitted or confirmed"
            >
              New activity
              {activityCount > 0 && <span className={styles.sortCount}>{activityCount}</span>}
            </button>
          </div>
          {/* Mobile: the same three options collapse into a native dropdown so
              they don't wrap onto two rows on a narrow screen. */}
          <select
            className={styles.sortSelect}
            value={sortMode}
            onChange={(e) => changeSort(e.target.value as 'date' | 'recent' | 'activity')}
            aria-label="Sort bookings"
          >
            <option value="date">By date</option>
            <option value="recent">Recently booked</option>
            <option value="activity">
              {activityCount > 0 ? `New activity (${activityCount})` : 'New activity'}
            </option>
          </select>
          {!archive && djType === 'club' && isPaid && (
            <button
              type="button"
              onClick={() => setShowStory(true)}
              style={{ order: 1, marginLeft: 'auto', background: 'transparent', border: 'none', color: 'var(--neon,#00e0a4)', fontWeight: 700, fontSize: '.8rem', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3, padding: 0, letterSpacing: '.03em' }}
            >
              📅 Generate graphic of schedule
            </button>
          )}
        </div>
      )}

      {!hasAnyUpcoming ? (
        <div className={styles.empty}>
          {archive ? (
            <>
              <p>No past bookings yet.</p>
              <p className={styles.emptyHint}>Once an event date passes, the booking moves here so you keep a record of it.</p>
            </>
          ) : (
            <>
              <p>No upcoming bookings yet.</p>
              <p className={styles.emptyHint}>
                Approved booking requests show up here automatically. You can also add bookings
                manually using the button above.
              </p>
              {/* Not subscribed → point them to turn the booking engine on. */}
              {!isPaid && (
                <p className={styles.emptyHint} style={{ marginTop: '1rem' }}>
                  <Link href="/subscribe" style={{ color: 'var(--neon,#00f5c4)', fontWeight: 700, textDecoration: 'none' }}>
                    Subscribe to turn on your booking engine →
                  </Link>
                </p>
              )}
            </>
          )}
        </div>
      ) : sortMode === 'activity' && activityList.length === 0 ? (
        <div className={styles.empty}>
          <p>No new activity.</p>
          <p className={styles.emptyHint}>
            When a host signs a contract, pays a deposit or balance, submits their
            planner, or confirms a rider or guest list, that booking shows up here.
          </p>
        </div>
      ) : (sortMode === 'recent' || sortMode === 'activity') ? (
        <div className={`${styles.monthList} ${djType === 'club' ? styles.monthListClub : ''}`}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '.4rem' }}>
            <CalendarSyncButton />
          </div>
          <div className={styles.monthItems}>
            {pagedList.map((b) => renderRow(b, sortMode === 'activity'))}
          </div>
        </div>
      ) : (
        <div className={`${styles.monthList} ${djType === 'club' ? styles.monthListClub : ''}`}>
          {pagedGrouped.map(([monthKey, items], mi) => (
            <section key={monthKey} className={styles.month}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '.6rem', flexWrap: 'nowrap' }}>
                <h2 className={styles.monthLabel} style={{ minWidth: 0 }}>{monthLabel(monthKey)}</h2>
                {mi === 0 && <CalendarSyncButton />}
              </div>
              <div className={styles.monthItems}>
                {items.map((b) => renderRow(b, false))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Pagination — only when there's more than one page. Keeps the number of
          heavy booking rows on screen bounded so the page stays responsive. */}
      {sortMode !== 'activity' || activityList.length > 0 ? (
        pageCount > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '.6rem', margin: '1.4rem 0 .6rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => goToPage(safePage - 1)}
              disabled={safePage === 0}
              style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.2)', color: safePage === 0 ? 'var(--muted,#8a8aa0)' : 'var(--white,#fff)', borderRadius: 7, padding: '.45rem .9rem', fontSize: '.78rem', fontWeight: 700, cursor: safePage === 0 ? 'default' : 'pointer', opacity: safePage === 0 ? .5 : 1 }}
            >
              ← Prev
            </button>
            <span style={{ fontFamily: "'Space Mono', monospace", fontSize: '.72rem', color: 'var(--muted,#8a8aa0)', letterSpacing: '.03em' }}>
              Page {safePage + 1} of {pageCount} · {totalCount} booking{totalCount === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              onClick={() => goToPage(safePage + 1)}
              disabled={safePage >= pageCount - 1}
              style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.2)', color: safePage >= pageCount - 1 ? 'var(--muted,#8a8aa0)' : 'var(--white,#fff)', borderRadius: 7, padding: '.45rem .9rem', fontSize: '.78rem', fontWeight: 700, cursor: safePage >= pageCount - 1 ? 'default' : 'pointer', opacity: safePage >= pageCount - 1 ? .5 : 1 }}
            >
              Next →
            </button>
          </div>
        )
      ) : null}
      </>
      )}

      {showStory && isPaid && (
        <MonthlyStory
          bookings={fullBookings}
          djName={djName}
          userId={userId}
          onClose={() => setShowStory(false)}
        />
      )}

      {(showAddModal || editing) && (
        <AddManualBookingModal
          userId={userId}
          djType={djType}
          djCountry={djCountry}
          djName={djName}
          bookingsPerDay={bookingsPerDay}
          mobPackages={mobPackages}
          addons={mobAddons as never}
          existingBookings={fullBookings}
          existing={editing}
          focusHost={focusHost}
          prefillDate={prefillDate}
          taxEnabledDefault={taxPct > 0}
          taxPctDefault={taxPct}
          depositPctDefault={djType === 'club' ? clubDepositPct : mobDepositPct}
          settingsCurrency={settingsCurrency}
          onClose={() => { setShowAddModal(false); setEditing(null); setPrefillDate(''); setFocusHost(false); }}
          onAdded={handleAdded}
          onUpdated={handleUpdated}
        />
      )}
    </div>
  );
}
