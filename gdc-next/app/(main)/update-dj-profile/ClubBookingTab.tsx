'use client';

// ClubBookingTab — the Booking tab content shown when DJ type is 'club'.
// Mirror of BookingTab.tsx (which is mobile-only) but tailored to the
// club-DJ flow.
//
// Sections (vanilla parity):
//   1. Equipment — autosaves on change. Three mutually-exclusive
//      options + free-text detail fields for two of them.
//   2. Rates — manual save. Global rate type (flat/hourly/offers)
//      + currency + per-equipment pricing.
//   3. Availability — autosaves on change. 3-month calendar with the
//      click a cell to edit.
//
// Master Save All is rendered by the parent (UpdateDjProfileClient) at
// the bottom of the page; this tab reports its dirty state up via
// onDirtyChange so the master button knows when to enable.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from './updateDjProfile.module.css';
import SectionBanner from './SectionBanner';
import {
  type BookingSettings,
} from '@/app/(main)/[slug]/bookingSettings';
import PaymentMethodsSection from './PaymentMethodsSection';
import RiderLibrarySection from '@/components/RiderLibrarySection';
import { normalizeNamedRiders, type NamedRider } from '@/lib/rider';
import DiscountsSection from './DiscountsSection';
import { useConfirm } from '@/components/ConfirmModal';
import { createClient } from '@/lib/supabase/client';
import { guessStateTaxRate } from '@/lib/salesTax';

// Currency options matching vanilla's <select> dropdown
const CURRENCIES: { code: string; symbol: string; label: string }[] = [
  { code: 'USD', symbol: '$', label: 'USD ($)' },
  { code: 'EUR', symbol: '€', label: 'EUR (€)' },
  { code: 'GBP', symbol: '£', label: 'GBP (£)' },
  { code: 'CAD', symbol: '$', label: 'CAD ($)' },
  { code: 'AUD', symbol: '$', label: 'AUD ($)' },
  { code: 'JPY', symbol: '¥', label: 'JPY (¥)' },
  { code: 'KRW', symbol: '₩', label: 'KRW (₩)' },
  { code: 'CNY', symbol: '¥', label: 'CNY (¥)' },
  { code: 'INR', symbol: '₹', label: 'INR (₹)' },
  { code: 'BRL', symbol: 'R$', label: 'BRL (R$)' },
  { code: 'MXN', symbol: '$', label: 'MXN ($)' },
];

interface Props {
  bookingSettings: BookingSettings;
  onChange: (next: BookingSettings) => void;
  autosaveStatus: 'idle' | 'saving' | 'saved' | 'error';
  // Auth user ID — PaymentMethodsSection loads/saves users.payment_methods
  // directly (self-contained, outside the master save).
  userId: string;
  // Aggregate dirty signal — true whenever the manual-save Rates section
  // has unsaved drafts. Bubbles up to UpdateDjProfileClient which combines
  // it with general-fields-dirty + mobile-package-drafts-dirty for the
  // page-leave warning.
  onDirtyChange?: (dirty: boolean) => void;
  // Trigger from the master Save All button — bumps when user clicks it.
  // The Rates section listens via useEffect and saves itself if dirty.
  masterSaveTrigger: number;
  // Reports the "booking is toggled on but no equipment selected" state
  // up to the parent so it can include it in the leave-page warning.
  // When this is true, the toggle is on but booking won't actually go
  // live publicly until the DJ picks an equipment option.
  onActivationIncompleteChange?: (incomplete: boolean) => void;
  // Which section pane to show when the page uses top tabs. Undefined = show
  // every section stacked (legacy behavior).
  activeSection?: 'rates' | 'settings' | 'discounts' | 'rider' | 'guests' | 'payments';
  // Manual save for the Settings section (parent suspends autosave on that
  // tab). When provided, the Settings box shows its own Save button.
  onSaveSettings?: () => void;
  settingsDirty?: boolean;
  // Reports whether the Payments section has unsaved rail changes, so the parent
  // can light the "unsaved" dot on the Payments tab.
  onPaymentsDirtyChange?: (dirty: boolean) => void;
}

export default function ClubBookingTab({
  bookingSettings, onChange, autosaveStatus, userId, onDirtyChange, masterSaveTrigger,
  onActivationIncompleteChange, activeSection, onSaveSettings, settingsDirty,
  onPaymentsDirtyChange,
}: Props) {
  const router = useRouter();
  // Patch helper — preserves other fields in booking_settings
  function patch(p: Partial<BookingSettings>) {
    onChange({ ...bookingSettings, ...p });
  }

  // ── Per-section last-changed tracking (for inline saved hints) ──
  const [lastChangedField, setLastChangedField] = useState<string | null>(null);
  const [showBpdTip, setShowBpdTip] = useState(false);

  // Confirm modal — used to require explicit acknowledgement before
  // disabling booking. The Confirm hook returns the confirm() async fn
  // plus a JSX element to render once at the top of the component tree.
  const { confirmDialog } = useConfirm();

  // ── Booking config (subscription-gated; no manual toggle) ────────
  // Always render the config; whether booking goes live publicly is decided
  // by the DJ's subscription + equipment completeness on the profile side.
  const enabled = true;

  // ── Equipment section (MANUAL — committed together with Rates) ──────
  // Buffer edits locally; they persist only when the Rates "Save" button is
  // clicked (equipment and rates work off each other, so they save together).
  const [equipDraft, setEquipDraft] = useState(() => ({
    equip_full: !!bookingSettings.equip_full,
    equip_decks: !!bookingSettings.equip_decks,
    equip_none: !!bookingSettings.equip_none,
    equip_full_detail: bookingSettings.equip_full_detail || '',
    equip_decks_detail: bookingSettings.equip_decks_detail || '',
    equip_none_detail: bookingSettings.equip_none_detail || '',
  }));
  const equipFull = equipDraft.equip_full;
  const equipFullDetail = equipDraft.equip_full_detail;
  const equipDecks = equipDraft.equip_decks;
  const equipDecksDetail = equipDraft.equip_decks_detail;
  const equipNone = equipDraft.equip_none;
  const equipNoneDetail = equipDraft.equip_none_detail;
  const hasEquipSelected = equipFull || equipDecks || equipNone;
  const equipDirty =
    equipDraft.equip_full !== !!bookingSettings.equip_full ||
    equipDraft.equip_decks !== !!bookingSettings.equip_decks ||
    equipDraft.equip_none !== !!bookingSettings.equip_none ||
    equipDraft.equip_full_detail !== (bookingSettings.equip_full_detail || '') ||
    equipDraft.equip_decks_detail !== (bookingSettings.equip_decks_detail || '') ||
    equipDraft.equip_none_detail !== (bookingSettings.equip_none_detail || '');

  // Mutually-exclusive selection — pick one, clear the others (draft only).
  function selectEquip(which: 'full' | 'decks' | 'none') {
    setLastChangedField('equipment');
    setEquipDraft((d) => ({
      ...d,
      equip_full: which === 'full',
      equip_decks: which === 'decks',
      equip_none: which === 'none',
      equip_full_detail: which === 'full' ? d.equip_full_detail : '',
      equip_decks_detail: which === 'decks' ? d.equip_decks_detail : '',
      equip_none_detail: which === 'none' ? d.equip_none_detail : '',
    }));
  }
  function setEquipFullDetail(v: string) {
    setLastChangedField('equipment');
    setEquipDraft((d) => ({ ...d, equip_full_detail: v }));
  }
  function setEquipDecksDetail(v: string) {
    setLastChangedField('equipment');
    setEquipDraft((d) => ({ ...d, equip_decks_detail: v }));
  }
  function setEquipNoneDetail(v: string) {
    setLastChangedField('equipment');
    setEquipDraft((d) => ({ ...d, equip_none_detail: v }));
  }

  // ── Rates section (MANUAL save) ────────────────────────────────────
  // Local draft state keyed off the saved values. Edits update drafts
  // only; nothing flows back to bookingSettings until Save is clicked.
  // Dirty = drafts !== saved.
  type RatesDraft = {
    global_rate_type: 'flat' | 'hourly' | 'offers';
    rate_currency: string;
    base_rate: string;
    // Flat-mode rates
    rate_with_system: string;
    rate_with_decks: string;
    rate_no_equip: string;
    // Hourly-mode rates — stored independently so switching rate types
    // doesn't overwrite either set. Each acts dormant when its type
    // isn't active.
    rate_hourly_with_system: string;
    rate_hourly_with_decks: string;
    rate_hourly_no_equip: string;
  };

  function snapshotRates(bs: BookingSettings): RatesDraft {
    const t = bs.global_rate_type;
    const rateType: 'flat' | 'hourly' | 'offers' =
      t === 'hourly' ? 'hourly' : t === 'offers' ? 'offers' : 'flat';
    return {
      global_rate_type: rateType,
      rate_currency: bs.rate_currency || 'USD',
      base_rate: bs.base_rate != null ? String(bs.base_rate) : '',
      rate_with_system: bs.rate_with_system != null ? String(bs.rate_with_system) : '',
      rate_with_decks: bs.rate_with_decks != null ? String(bs.rate_with_decks) : '',
      rate_no_equip: bs.rate_no_equip != null ? String(bs.rate_no_equip) : '',
      rate_hourly_with_system: bs.rate_hourly_with_system != null ? String(bs.rate_hourly_with_system) : '',
      rate_hourly_with_decks: bs.rate_hourly_with_decks != null ? String(bs.rate_hourly_with_decks) : '',
      rate_hourly_no_equip: bs.rate_hourly_no_equip != null ? String(bs.rate_hourly_no_equip) : '',
    };
  }

  const [ratesDraft, setRatesDraft] = useState<RatesDraft>(() => snapshotRates(bookingSettings));
  const [ratesSaveStatus, setRatesSaveStatus] = useState<'idle' | 'saved' | 'error'>('idle');

  const ratesDirty = useMemo(() => {
    const saved = snapshotRates(bookingSettings);
    return JSON.stringify(saved) !== JSON.stringify(ratesDraft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ratesDraft,
    // Spell out the saved dependencies so this recalcs when the parent
    // updates booking_settings (e.g. after a save commit)
    bookingSettings.global_rate_type,
    bookingSettings.rate_currency,
    bookingSettings.base_rate,
    bookingSettings.rate_with_system,
    bookingSettings.rate_with_decks,
    bookingSettings.rate_no_equip,
    bookingSettings.rate_hourly_with_system,
    bookingSettings.rate_hourly_with_decks,
    bookingSettings.rate_hourly_no_equip,
    bookingSettings.club_bookings_per_day,
  ]);

  // A rate of 0 (or blank) is never a real price — block saving until every
  // VISIBLE rate field (for the chosen equipment tier + rate type) is > 0.
  // Offers mode has no rate fields, so it's always complete.
  const ratesComplete = useMemo(() => {
    if (ratesDraft.global_rate_type === 'offers') return true;
    const isHourly = ratesDraft.global_rate_type === 'hourly';
    const fSys = (isHourly ? 'rate_hourly_with_system' : 'rate_with_system') as keyof RatesDraft;
    const fDecks = (isHourly ? 'rate_hourly_with_decks' : 'rate_with_decks') as keyof RatesDraft;
    const fNone = (isHourly ? 'rate_hourly_no_equip' : 'rate_no_equip') as keyof RatesDraft;
    const needed: (keyof RatesDraft)[] = equipFull
      ? [fSys, fDecks, fNone]
      : equipDecks
        ? [fDecks, fNone]
        : equipNone
          ? [fNone]
          : [];
    if (needed.length === 0) return true;
    return needed.every((f) => Number(ratesDraft[f]) > 0);
  }, [ratesDraft, equipFull, equipDecks, equipNone]);

  // Set true when the DJ clicks Save with a blank/0 rate — lights the empty
  // rate fields red until they're filled in.
  const [showRateError, setShowRateError] = useState(false);

  // Bubble dirty state up to parent (powers the page-leave warning AND
  // the master Save All button's enable state).
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.(ratesDirty || equipDirty);
  }, [ratesDirty, equipDirty]);

  // Bubble activation-incomplete state up. True when the booking toggle
  // is on but no equipment option has been picked — booking won't actually
  // be live on the public profile until equipment is set.
  const savedHasEquip = !!bookingSettings.equip_full || !!bookingSettings.equip_decks || !!bookingSettings.equip_none;
  const activationIncomplete = enabled && !savedHasEquip;
  const onActivationIncompleteRef = useRef(onActivationIncompleteChange);
  onActivationIncompleteRef.current = onActivationIncompleteChange;
  useEffect(() => {
    onActivationIncompleteRef.current?.(activationIncomplete);
  }, [activationIncomplete]);

  function commitRates() {
    // Never persist a 0/blank rate for a visible equipment tier — instead
    // flag the empty fields red and prompt the DJ to fill them in.
    if (!ratesComplete) {
      setShowRateError(true);
      return;
    }
    setShowRateError(false);
    setLastChangedField('rates');
    patch({
      equip_full: equipDraft.equip_full,
      equip_decks: equipDraft.equip_decks,
      equip_none: equipDraft.equip_none,
      equip_full_detail: equipDraft.equip_full_detail,
      equip_decks_detail: equipDraft.equip_decks_detail,
      equip_none_detail: equipDraft.equip_none_detail,
      global_rate_type: ratesDraft.global_rate_type,
      allow_offers: ratesDraft.global_rate_type === 'offers',
      rate_currency: ratesDraft.rate_currency,
      base_rate: ratesDraft.base_rate,
      rate_with_system: ratesDraft.rate_with_system,
      rate_with_decks: ratesDraft.rate_with_decks,
      rate_no_equip: ratesDraft.rate_no_equip,
      rate_hourly_with_system: ratesDraft.rate_hourly_with_system,
      rate_hourly_with_decks: ratesDraft.rate_hourly_with_decks,
      rate_hourly_no_equip: ratesDraft.rate_hourly_no_equip,
    });
    setRatesSaveStatus('saved');
    setTimeout(() => {
      setRatesSaveStatus((cur) => (cur === 'saved' ? 'idle' : cur));
    }, 5000);
  }

  // Master save trigger — when bumped, attempt a rates save if dirty.
  // We don't need to save anything else here (equipment + calendar
  // already autosave; clicking Save All is just a no-op for them, which
  // is fine).
  const lastTriggerRef = useRef(masterSaveTrigger);
  useEffect(() => {
    if (masterSaveTrigger === 0) return;
    if (masterSaveTrigger === lastTriggerRef.current) return;
    lastTriggerRef.current = masterSaveTrigger;
    if (ratesDirty || equipDirty) commitRates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterSaveTrigger]);

  function setRateField(field: keyof RatesDraft, value: string | number) {
    setRatesDraft((prev) => ({ ...prev, [field]: value }));
    if (ratesSaveStatus !== 'idle') setRatesSaveStatus('idle');
    if (showRateError) setShowRateError(false);
  }

  // ── Booking window (autosave) ─────────────────────────────────────
  const bookingWindow = bookingSettings.booking_window_months || 12;
  function setBookingWindow(v: number) {
    setLastChangedField('settings');
    patch({ booking_window_months: v });
  }

  // ── Deposit (autosave) ────────────────────────────────────────────
  // Club DJ deposit policy: a % of the total added to the contract as a
  // deposit due on signing. Default 0 = no deposit. Stored in the same
  // booking_settings JSON blob (club_deposit_pct); read via a cast since
  // the shared type doesn't declare it yet.
  const clubDepositPct = (bookingSettings as { club_deposit_pct?: number }).club_deposit_pct || 0;

  // ── DJ Rider ───────────────────────────────────────────────────────
  // The rider library itself (up to 10 named riders) lives in its own
  // self-contained component <RiderLibrarySection/>, which reads/writes
  // booking_settings.riders via /api/rider/library with LOCAL drafts (so an
  // unnamed work-in-progress never leaks into settings). Here we only own the
  // enable toggle, which rides the master autosave like the other settings.
  const riderEnabled = !!(bookingSettings as { rider_enabled?: boolean }).rider_enabled;
  function setRiderEnabled(v: boolean) {
    setLastChangedField('settings');
    patch({ rider_enabled: v } as unknown as Partial<BookingSettings>);
    // rider_enabled is a manual-save (SETTINGS_KEYS) field. On the DJ Rider tab
    // there's no Save button, so persist the toggle immediately; on the main
    // Settings tab the Save button commits it like every other setting.
    if (activeSection === 'rider') setTimeout(() => onSaveSettings?.(), 0);
  }
  // The saved rider library (up to 10) lives in booking_settings.riders and
  // rides the page's normal save. RiderLibrarySection owns the draft-editing UX;
  // we only hand it the saved list + a setter that patches it back in.
  const riders: NamedRider[] = normalizeNamedRiders((bookingSettings as { riders?: unknown }).riders);
  function setRiders(next: NamedRider[]) {
    setLastChangedField('settings');
    patch({ riders: next } as unknown as Partial<BookingSettings>);
  }
  const guestlistEnabled = !!(bookingSettings as { guestlist_enabled?: boolean }).guestlist_enabled;
  function setGuestlistEnabled(v: boolean) {
    setLastChangedField('settings');
    patch({ guestlist_enabled: v } as unknown as Partial<BookingSettings>);
  }
  function setClubDeposit(v: number) {
    setLastChangedField('settings');
    patch({ club_deposit_pct: v } as unknown as Partial<BookingSettings>);
  }

  // Optional sales tax — OFF by default. When on, we suggest a rate from the
  // DJ's state (adjustable). The DJ is responsible for charging + remitting;
  // the platform doesn't collect or remit. Stored as tax_enabled + tax_pct.
  const taxEnabled = !!(bookingSettings as { tax_enabled?: boolean }).tax_enabled;
  const clubTaxPct = (bookingSettings as { tax_pct?: number }).tax_pct || 0;
  // The DJ's state (from their profile) — used to suggest a base rate. Read via
  // the authenticated user so this tab doesn't need a userId/state prop.
  const [djState, setDjState] = useState<string>('');
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;
        const { data } = await supabase.from('users').select('state').eq('id', user.id).maybeSingle();
        if (active) setDjState(((data as { state?: string | null } | null)?.state) || '');
      } catch { /* ignore — no suggestion */ }
    })();
    return () => { active = false; };
  }, []);
  const suggestedTax = guessStateTaxRate(djState);
  function setTaxEnabled(on: boolean) {
    setLastChangedField('settings');
    if (on) {
      const next = clubTaxPct > 0 ? clubTaxPct : (suggestedTax != null ? suggestedTax : 0);
      patch({ tax_enabled: true, tax_pct: next } as unknown as Partial<BookingSettings>);
    } else {
      patch({ tax_enabled: false } as unknown as Partial<BookingSettings>);
    }
  }
  function setClubTax(v: number) {
    setLastChangedField('settings');
    patch({ tax_pct: v } as unknown as Partial<BookingSettings>);
  }

  // Require a signed contract for each booking — ON by default. Stored as a
  // preference (require_contract); only off when explicitly turned off.
  const requireContract = (bookingSettings as { require_contract?: boolean }).require_contract !== false;
  function setRequireContract(on: boolean) {
    setLastChangedField('settings');
    patch({ require_contract: on } as unknown as Partial<BookingSettings>);
  }

  // Currency symbol helper (used for the rate field prefix)
  const currentCurrency = useMemo(() => {
    return CURRENCIES.find((c) => c.code === ratesDraft.rate_currency) || CURRENCIES[0];
  }, [ratesDraft.rate_currency]);

  return (
    <div>
      {confirmDialog}

      {enabled && (
        <>
          {/* Activation-incomplete banner — shown whenever no equipment
              option is selected. Booking won't go live publicly until the
              DJ picks one. */}
          {activationIncomplete && (
            <div
              style={{
                margin: '0 0 1rem 0',
                padding: '.75rem 1rem',
                background: 'rgba(255, 176, 32, 0.08)',
                border: '1px solid rgba(255, 176, 32, 0.35)',
                borderRadius: '8px',
                color: 'var(--amber)',
                fontSize: '.82rem',
                lineHeight: 1.5,
              }}
            >
              <strong>⚠ Pick an equipment option and rate to make booking live on your profile.</strong>
              {/* When the DJ is on another tab, the equipment picker isn't on
                  screen — give them a one-tap jump to the Equipment & Rates tab. */}
              {activeSection && activeSection !== 'rates' && (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={() => {
                      // Fire an event the Booking Settings page listens for and
                      // switches tabs on. (Don't push a URL — the tab bar changes
                      // tabs via state without touching the query string, so a
                      // repeat ?section=rates push is a no-op and goes nowhere.)
                      window.dispatchEvent(new CustomEvent('gdc:goto-booking-section', { detail: { section: 'rates' } }));
                      router.push('/booking-settings?section=rates');
                    }}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--amber)', font: 'inherit', fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: '2px', cursor: 'pointer' }}
                  >
                    Click here to add.
                  </button>
                </>
              )}
            </div>
          )}

          {/* ── Equipment section ─────────────────────────────────────── */}
          {(!activeSection || activeSection === 'rates') && (
            <div data-tour="rates-equip" className={styles.sectionCard} style={{ marginBottom: 0, borderBottom: 'none', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}>
              <SectionBanner
                icon="rates"
                title="Equipment"
                subtitle="Pick what you bring — your rates below tie to this."
              />
              <div className={styles.sectionBody}>
                <p className={styles.bodyHint}>
                  What equipment do you bring to gigs? Pick one — your rates
                  below are tied to this selection.
                </p>

                <div className={styles.equipOptions}>
                  <label className={styles.equipOption}>
                    <input
                      type="radio"
                      name="club-equip"
                      checked={equipFull}
                      onChange={() => selectEquip('full')}
                    />
                    <div className={styles.equipOptionBody}>
                      <div className={styles.equipOptionTitle}>
                        I can provide Sound System &amp; Decks/Controller
                        {equipFull && <span style={{ marginLeft: 8, color: 'var(--neon,#00e0a4)', fontWeight: 800 }}>✓</span>}
                      </div>
                      {equipFull && (
                        <input
                          type="text"
                          value={equipFullDetail}
                          onChange={(e) => setEquipFullDetail(e.target.value)}
                          placeholder="List your system (e.g. QSC K12.2, Pioneer CDJ-3000)"
                          className={styles.equipDetailInput}
                        />
                      )}
                    </div>
                  </label>

                  <label className={styles.equipOption}>
                    <input
                      type="radio"
                      name="club-equip"
                      checked={equipDecks}
                      onChange={() => selectEquip('decks')}
                    />
                    <div className={styles.equipOptionBody}>
                      <div className={styles.equipOptionTitle}>
                        I can provide Decks/Controller only
                        {equipDecks && <span style={{ marginLeft: 8, color: 'var(--neon,#00e0a4)', fontWeight: 800 }}>✓</span>}
                      </div>
                      {equipDecks && (
                        <input
                          type="text"
                          value={equipDecksDetail}
                          onChange={(e) => setEquipDecksDetail(e.target.value)}
                          placeholder="List your decks (e.g. Pioneer DDJ-1000)"
                          className={styles.equipDetailInput}
                        />
                      )}
                    </div>
                  </label>

                  <label className={styles.equipOption}>
                    <input
                      type="radio"
                      name="club-equip"
                      checked={equipNone}
                      onChange={() => selectEquip('none')}
                    />
                    <div className={styles.equipOptionBody}>
                      <div className={styles.equipOptionTitle}>
                        I require all equipment provided by venue
                        {equipNone && <span style={{ marginLeft: 8, color: 'var(--neon,#00e0a4)', fontWeight: 800 }}>✓</span>}
                      </div>
                      {equipNone && (
                        <input
                          type="text"
                          value={equipNoneDetail}
                          onChange={(e) => setEquipNoneDetail(e.target.value)}
                          placeholder="Specific equipment you need the venue to provide (e.g. 2× CDJ-3000, DJM-900, 2 monitors)"
                          className={styles.equipDetailInput}
                        />
                      )}
                    </div>
                  </label>
                </div>

                <SectionHint
                  fieldKey="equipment"
                  lastChangedField={lastChangedField}
                  autosaveStatus={autosaveStatus}
                />
              </div>
            </div>
          )}

          {/* ── Rates section (MANUAL save) ───────────────────────────── */}
          {(!activeSection || activeSection === 'rates') && (
            <div data-tour="rates-section" className={styles.sectionCard} style={{ borderTopLeftRadius: 0, borderTopRightRadius: 0 }}>
              <SectionBanner
                icon="rates"
                title="Rates"
                subtitle="Your default rates. Override per-day from the calendar."
              />
              <div className={styles.sectionBody}>
                {!hasEquipSelected ? (
                  <p className={styles.bodyHint}>
                    Pick your equipment selection above before setting rates.
                  </p>
                ) : (
                  <>
                    <p className={styles.bodyHint}>
                      These are your default rates. You can override on a
                      per-day basis from the calendar.
                    </p>

                    {/* Rate type — selectable cards, each with a short
                        description so the choice reads clearly (far more
                        professional than three bare pills). */}
                    <div className={styles.rateTypeRow}>
                      <div className={styles.rateTypeLabel}>Rate Type</div>
                      <div
                        role="radiogroup"
                        aria-label="Rate type"
                        style={{ display: 'flex', flexWrap: 'wrap', gap: 10, width: '100%' }}
                      >
                        {([
                          { t: 'flat' as const, title: 'Flat Rate', desc: 'One set price per booking.' },
                          { t: 'hourly' as const, title: 'Hourly', desc: 'Price is calculated per hour.' },
                          { t: 'offers' as const, title: 'Offers', desc: 'Hosts send an offer you can counter and negotiate.' },
                        ]).map(({ t, title, desc }) => {
                          const active = ratesDraft.global_rate_type === t;
                          return (
                            <button
                              key={t}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() => setRateField('global_rate_type', t)}
                              style={{
                                flex: '1 1 150px',
                                minWidth: 0,
                                textAlign: 'left',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                padding: '14px 16px',
                                borderRadius: 10,
                                cursor: 'pointer',
                                fontFamily: 'inherit',
                                background: 'rgba(255,255,255,0.03)',
                                border: `1px solid ${active ? 'var(--neon, #00e0a4)' : 'rgba(255,255,255,0.12)'}`,
                                transition: 'border-color .15s ease, background .15s ease',
                              }}
                            >
                              <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ fontSize: 14, fontWeight: 700, color: active ? 'var(--neon, #00e0a4)' : '#fff', letterSpacing: '.01em' }}>{title}</span>
                                <span aria-hidden="true" style={{
                                  width: 18, height: 18, borderRadius: '50%', flexShrink: 0,
                                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                  border: `2px solid ${active ? 'var(--neon, #00e0a4)' : 'rgba(255,255,255,0.3)'}`,
                                  background: active ? 'var(--neon, #00e0a4)' : 'transparent',
                                }}>
                                  {active && (
                                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#06231b" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
                                  )}
                                </span>
                              </span>
                              <span style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--muted, #8a8aa0)' }}>{desc}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Per-equipment rate fields. Higher equipment tier = more
                        rate options because the DJ COULD show up with less.
                          - equip_full  → can charge full system / decks-only / no-equip
                          - equip_decks → can charge decks-only / no-equip
                          - equip_none  → only the no-equip rate (DJ has nothing)
                        Each rate type (flat / hourly) has its own set of fields
                        in the draft. The active field name + draft value is
                        resolved here so the inputs stay simple. Switching rate
                        type swaps which set of fields is shown — the dormant
                        set stays in storage and reappears when you switch back. */}
                    {/* Points the DJ from the rate-type card they picked down to
                        the box where they type the actual flat / hourly amount.
                        On desktop this row mirrors the rate-type cards exactly —
                        three equal flex slots (flat / hourly / offers) with the
                        arrow + rate box living in the SAME slot as the selected
                        card, so it lands directly under it. The arrow is centered
                        over the box. On mobile only the active slot shows and it
                        stacks centered as before. */}
                    {ratesDraft.global_rate_type !== 'offers' && (
                      <div className={styles.rateFlow}>
                        {[0, 1, 2].map((slot) => {
                          const sel = ratesDraft.global_rate_type === 'hourly' ? 1 : 0;
                          if (slot !== sel) {
                            return <div key={slot} className={styles.rateSlotSpacer} aria-hidden="true" />;
                          }
                          return (
                        <div key={slot} className={styles.rateSlot}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, margin: '2px 0 10px' }}>
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--neon,#00e0a4)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <line x1="12" y1="4" x2="12" y2="18" />
                              <polyline points="6 12 12 18 18 12" />
                            </svg>
                          </div>
                    {(() => {
                      const isHourly = ratesDraft.global_rate_type === 'hourly';
                      const fSys = isHourly ? 'rate_hourly_with_system' : 'rate_with_system';
                      const fDecks = isHourly ? 'rate_hourly_with_decks' : 'rate_with_decks';
                      const fNone = isHourly ? 'rate_hourly_no_equip' : 'rate_no_equip';
                      const vSys = ratesDraft[fSys as keyof RatesDraft] as string;
                      const vDecks = ratesDraft[fDecks as keyof RatesDraft] as string;
                      const vNone = ratesDraft[fNone as keyof RatesDraft] as string;
                      const hourlySuffix = '';
                      return (
                        <>
                          {equipFull && (
                            <>
                              <RateInput
                                label={`Rate includes you providing Sound System & Decks/Controller${hourlySuffix}`}
                                symbol={currentCurrency.symbol}
                                perHour={isHourly}
                                showError={showRateError}
                                value={vSys}
                                onChange={(v) => setRateField(fSys as keyof RatesDraft, v)}
                              />
                              <RateInput
                                label={`Rate includes you providing Decks/Controller only${hourlySuffix}`}
                                symbol={currentCurrency.symbol}
                                perHour={isHourly}
                                showError={showRateError}
                                value={vDecks}
                                onChange={(v) => setRateField(fDecks as keyof RatesDraft, v)}
                              />
                              <RateInput
                                label={`Rate with venue providing all equipment${hourlySuffix}`}
                                symbol={currentCurrency.symbol}
                                perHour={isHourly}
                                showError={showRateError}
                                value={vNone}
                                onChange={(v) => setRateField(fNone as keyof RatesDraft, v)}
                              />
                            </>
                          )}
                          {equipDecks && (
                            <>
                              <RateInput
                                label={`Rate includes you providing Decks/Controller only${hourlySuffix}`}
                                symbol={currentCurrency.symbol}
                                perHour={isHourly}
                                showError={showRateError}
                                value={vDecks}
                                onChange={(v) => setRateField(fDecks as keyof RatesDraft, v)}
                              />
                              <RateInput
                                label={`Rate with venue providing all equipment${hourlySuffix}`}
                                symbol={currentCurrency.symbol}
                                perHour={isHourly}
                                showError={showRateError}
                                value={vNone}
                                onChange={(v) => setRateField(fNone as keyof RatesDraft, v)}
                              />
                            </>
                          )}
                          {equipNone && (
                            <RateInput
                              label={`Rate with venue providing all equipment${hourlySuffix}`}
                              symbol={currentCurrency.symbol}
                              perHour={isHourly}
                              value={vNone}
                              onChange={(v) => setRateField(fNone as keyof RatesDraft, v)}
                            />
                          )}
                        </>
                      );
                    })()}
                        </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Save row — manual save button + status. Disabled when
                        nothing's dirty so the user knows they're up to date. */}
                    <div className={styles.rateSaveRow}>
                      <div className={styles.rateSaveStatus}>
                        {showRateError ? (
                          <span style={{ color: '#ff5a5a' }}>Please enter a rate above $0.</span>
                        ) : ratesSaveStatus === 'saved' ? (
                          <span style={{ color: 'var(--neon)' }}>✓ Saved</span>
                        ) : (ratesDirty || equipDirty) ? (
                          <span style={{ color: 'var(--amber)' }}>● Unsaved changes</span>
                        ) : (
                          <span style={{ color: 'var(--muted)' }}>✓ All saved</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={commitRates}
                        disabled={!(ratesDirty || equipDirty) && ratesComplete}
                        className={`${styles.rateSaveBtn} ${((ratesDirty || equipDirty) || !ratesComplete) ? styles.rateSaveBtnEnabled : ''}`}
                      >
                        Save Equipment & Rates
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* ── Settings (autosave) ─────────────────────────────── */}
          {(!activeSection || activeSection === 'settings') && (
            <div className={styles.sectionCard}>
              <SectionBanner
                icon="settings"
                title="Settings"
                subtitle="Currency, booking window, deposit and tax."
              />
              <div className={styles.sectionBody}>
                {/* Currency — hidden for now (USD-only today). The picker + wiring
                    is kept below behind a `false &&` guard so we can bring it back
                    by deleting the guard; ratesDraft.rate_currency stays live. */}
                {false && (
                  <div className={styles.settingRow} style={{ paddingBottom: '1.25rem', borderBottom: '1px solid var(--border, rgba(255,255,255,.08))', marginBottom: '1.25rem' }}>
                    <div className={styles.settingLabelWrap}>
                      <div className={styles.settingLabel}>Currency</div>
                      <div className={styles.settingHint}>
                        The currency all your prices are shown in. Frozen onto each booking, so changing it won&rsquo;t re-price existing ones.
                      </div>
                    </div>
                    <select
                      value={ratesDraft.rate_currency}
                      onChange={(e) => setRateField('rate_currency', e.target.value)}
                      className={styles.settingSelect}
                    >
                      {CURRENCIES.map((c) => (
                        <option key={c.code} value={c.code}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className={styles.settingRow} style={{ paddingBottom: '1.25rem', borderBottom: '1px solid var(--border, rgba(255,255,255,.08))', marginBottom: '1.25rem' }}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel} style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
                      Bookings Per Day
                      <button
                        type="button"
                        onClick={() => setShowBpdTip((v) => !v)}
                        aria-label="What is this?"
                        style={{
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                          width: 18, height: 18, borderRadius: '50%', padding: 0,
                          border: '1px solid var(--muted, #8a8aa0)', background: 'transparent',
                          color: 'var(--muted, #8a8aa0)', fontSize: '.7rem', cursor: 'pointer', lineHeight: 1,
                        }}
                      >
                        ?
                      </button>
                      {showBpdTip && (
                        <div
                          style={{
                            position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 20,
                            width: 260, background: '#1a1a2e', color: '#fff',
                            border: '1px solid var(--border, rgba(255,255,255,.2))', borderRadius: 8,
                            padding: '.6rem .75rem', fontSize: '.78rem', lineHeight: 1.5,
                            textTransform: 'none', letterSpacing: 'normal', fontWeight: 400,
                            boxShadow: '0 4px 16px rgba(0,0,0,.4)',
                          }}
                        >
                          Max number of jobs you can DJ in one day before the day is marked completely booked.
                        </div>
                      )}
                    </div>
                    <div className={styles.settingHint}>
                      How many events you can DJ in a single day.
                    </div>
                  </div>
                  <select
                    value={bookingSettings.club_bookings_per_day != null ? bookingSettings.club_bookings_per_day : 1}
                    onChange={(e) => { setLastChangedField('settings'); patch({ club_bookings_per_day: Number(e.target.value) }); }}
                    className={styles.settingSelect}
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </div>

                {/* Fill-indicator — only meaningful when more than one booking
                    a day is allowed. Shows a mini mockup of what it does. */}
                {(bookingSettings.club_bookings_per_day ?? 1) > 1 && (
                  <div className={styles.settingRow} style={{ paddingBottom: '1.25rem', borderBottom: '1px solid var(--border, rgba(255,255,255,.08))', marginBottom: '1.25rem', alignItems: 'flex-start' }}>
                    <div className={styles.settingLabelWrap}>
                      <div className={styles.settingLabel}>Show how full each day is on your calendar</div>
                      <div className={styles.settingHint}>
                        You accept up to {bookingSettings.club_bookings_per_day} bookings a day. With this on, each day on your public
                        calendar fills in red to show how many of those {bookingSettings.club_bookings_per_day} slots are taken — so visitors can see a
                        day is partly booked, not just open or closed. With it off, a day stays clear until all{' '}
                        {bookingSettings.club_bookings_per_day} slots are booked, then turns fully red.
                      </div>
                      {/* Mini mockup: three example days at 1, 2 and 3 of 3 booked. */}
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14, marginTop: '.7rem' }}>
                        {[
                          { taken: 1, total: 3 },
                          { taken: 2, total: 3 },
                          { taken: 3, total: 3 },
                        ].map((ex, i) => (
                          <div key={i} style={{ textAlign: 'center' }}>
                            <div style={{
                              width: 38, height: 38, borderRadius: 6,
                              border: '1px solid rgba(255,255,255,.18)',
                              background: `linear-gradient(135deg, rgba(255,95,95,.45) 0%, rgba(255,95,95,.45) ${(ex.taken / ex.total) * 100}%, rgba(255,255,255,.04) ${(ex.taken / ex.total) * 100}%, rgba(255,255,255,.04) 100%)`,
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              color: '#fff', fontSize: '.78rem', fontWeight: 700,
                            }}>
                              {15 + i}
                            </div>
                            <div style={{ color: 'var(--muted,#8a8aa0)', fontSize: '.62rem', marginTop: 4 }}>
                              {ex.taken} of {ex.total}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={!!bookingSettings.club_partial_fill}
                      aria-label="Show how full each day is on your calendar"
                      onClick={() => { setLastChangedField('settings'); patch({ club_partial_fill: !bookingSettings.club_partial_fill }); }}
                      style={{
                        position: 'relative', width: 46, height: 26, borderRadius: 999,
                        border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0, marginTop: 2,
                        background: bookingSettings.club_partial_fill ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.18)',
                        transition: 'background .15s ease',
                      }}
                    >
                      <span style={{
                        position: 'absolute', top: 3, left: bookingSettings.club_partial_fill ? 23 : 3,
                        width: 20, height: 20, borderRadius: '50%', background: '#fff',
                        transition: 'left .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.4)',
                      }} />
                    </button>
                  </div>
                )}

                <div className={styles.settingRow} style={{ paddingBottom: '1.25rem', borderBottom: '1px solid var(--border, rgba(255,255,255,.08))', marginBottom: '1.25rem' }}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Book In Advance</div>
                    <div className={styles.settingHint}>
                      How far ahead can someone book you?
                    </div>
                  </div>
                  <select
                    value={bookingWindow}
                    onChange={(e) => setBookingWindow(parseInt(e.target.value, 10))}
                    className={styles.settingSelect}
                  >
                    {[3, 6, 9, 12, 18, 24, 36, 48].map((m) => (
                      <option key={m} value={m}>{m} months</option>
                    ))}
                  </select>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Require deposit?</div>
                    <div className={styles.settingHint}>
                      Percentage of the total required as a deposit upon approval of booking request.
                    </div>
                  </div>
                  <select
                    value={clubDepositPct}
                    onChange={(e) => setClubDeposit(parseInt(e.target.value, 10) || 0)}
                    className={styles.settingSelect}
                  >
                    <option value={0}>No Deposit</option>
                    {[5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95].map((p) => (
                      <option key={p} value={p}>{p}%</option>
                    ))}
                  </select>
                </div>

                <div className={styles.settingRow} style={{ paddingTop: '1.25rem', borderTop: '1px solid var(--border, rgba(255,255,255,.08))', marginTop: '1.25rem' }}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Charge sales tax?</div>
                    <div className={styles.settingHint}>
                      Off by default. You&rsquo;re responsible for charging and remitting it where it applies; Global DJ Connect doesn&rsquo;t collect or remit tax.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={taxEnabled}
                    aria-label="Charge sales tax"
                    onClick={() => setTaxEnabled(!taxEnabled)}
                    style={{
                      position: 'relative', width: 46, height: 26, borderRadius: 999,
                      border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0,
                      background: taxEnabled ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.18)',
                      transition: 'background .15s ease',
                    }}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: taxEnabled ? 23 : 3,
                      width: 20, height: 20, borderRadius: '50%', background: '#fff',
                      transition: 'left .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.4)',
                    }} />
                  </button>
                </div>

                {taxEnabled && (
                  <>
                    <div className={styles.settingRow} style={{ marginTop: '1rem' }}>
                      <div className={styles.settingLabelWrap}>
                        <div className={styles.settingLabel}>Tax rate (%)</div>
                        <div className={styles.settingHint}>
                          {suggestedTax != null
                            ? `Suggested from your state (${djState}): ${suggestedTax}% base rate — adjust for your local rate.`
                            : 'Enter your local rate.'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          type="number"
                          onWheel={(e) => e.currentTarget.blur()}
                          min={0}
                          max={100}
                          step="0.001"
                          value={clubTaxPct || ''}
                          onChange={(e) => setClubTax(parseFloat(e.target.value) || 0)}
                          className={`${styles.settingNumber} ${styles.noSpin}`}
                          placeholder="0"
                        />
                        <span style={{ color: 'var(--muted, #8a8aa0)', fontWeight: 700, fontSize: '.95rem' }}>%</span>
                      </div>
                    </div>
                    {/* Toggle on, rate at 0 — this charges nobody anything, and the input
                        renders 0 as a blank box, so on screen it is indistinguishable from a
                        rate that simply hasn't loaded yet. Settings autosave, so there is no
                        Save button to block; saying it plainly is the whole intervention. */}
                    {!(clubTaxPct > 0) && (
                      <p style={{ margin: '.4rem 0 0', color: '#f5a623', fontSize: '.72rem', lineHeight: 1.5 }}>
                        Sales tax is on but set to 0% — no tax will be added to your bookings. Enter a rate, or switch this off.
                      </p>
                    )}
                  </>
                )}

                <div className={styles.settingRow} style={{ paddingTop: '1.25rem', borderTop: '1px solid var(--border, rgba(255,255,255,.08))', marginTop: '1.25rem' }}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Require a signed contract for each booking?</div>
                    <div className={styles.settingHint}>
                      Off by default. When on, you plan to send a contract for every booking before the event.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={requireContract}
                    aria-label="Require a signed contract for each booking"
                    onClick={() => setRequireContract(!requireContract)}
                    style={{
                      position: 'relative', width: 46, height: 26, borderRadius: 999,
                      border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0,
                      background: requireContract ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.18)',
                      transition: 'background .15s ease',
                    }}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: requireContract ? 23 : 3,
                      width: 20, height: 20, borderRadius: '50%', background: '#fff',
                      transition: 'left .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.4)',
                    }} />
                  </button>
                </div>

                {/* Enable DJ Rider — also lives on the DJ Rider tab; surfaced here
                    so it can be turned on from the main Settings pane too. */}
                <div className={styles.settingRow} style={{ paddingTop: '1.25rem', borderTop: '1px solid var(--border, rgba(255,255,255,.08))', marginTop: '1.25rem' }}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Enable DJ Rider</div>
                    <div className={styles.settingHint}>
                      Adds a rider step to your club/bar bookings. Build and send riders from the DJ Rider tab.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={riderEnabled}
                    aria-label="Enable DJ Rider"
                    onClick={() => setRiderEnabled(!riderEnabled)}
                    style={{
                      position: 'relative', width: 46, height: 26, borderRadius: 999,
                      border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0,
                      background: riderEnabled ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.18)',
                      transition: 'background .15s ease',
                    }}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: riderEnabled ? 23 : 3,
                      width: 20, height: 20, borderRadius: '50%', background: '#fff',
                      transition: 'left .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.4)',
                    }} />
                  </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '.6rem' }}>
                  {onSaveSettings ? (
                    <button
                      type="button"
                      disabled={!settingsDirty}
                      onClick={onSaveSettings}
                      style={{
                        background: settingsDirty ? 'var(--neon)' : 'transparent',
                        color: settingsDirty ? '#04121a' : 'var(--muted)',
                        border: `1px solid ${settingsDirty ? 'var(--neon)' : 'var(--border)'}`,
                        borderRadius: 7,
                        padding: '.55rem 1.2rem',
                        fontFamily: "'Space Mono', monospace",
                        fontSize: '.62rem',
                        fontWeight: 700,
                        letterSpacing: '.06em',
                        textTransform: 'uppercase',
                        cursor: settingsDirty ? 'pointer' : 'not-allowed',
                      }}
                    >
                      {settingsDirty ? 'Save' : '✓ Saved'}
                    </button>
                  ) : (
                    <SectionHint
                      fieldKey="settings"
                      lastChangedField={lastChangedField}
                      autosaveStatus={autosaveStatus}
                    />
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── Discounts & Promo Codes ─────────────────────────── */}
          {(!activeSection || activeSection === 'discounts') && (
            <DiscountsSection
              promoCodes={bookingSettings.promo_codes || []}
              sale={bookingSettings.sale || {}}
              saleHistory={bookingSettings.sale_history || []}
              exclusions={bookingSettings.exclusions || []}
              onChange={(p) => patch(p)}
            />
          )}

          {/* Manual payment rails — deposits + invoices. Self-contained; saves
              users.payment_methods directly, not via the master save. */}
          {/* ── DJ Rider (autosave) ─────────────────────────────────────── */}
          {(!activeSection || activeSection === 'rider') && (
            <div className={styles.sectionCard}>
              <SectionBanner
                icon="rider"
                title="DJ Rider"
                subtitle="Your default rider — customised per booking, sent to the host."
              />
              <div className={styles.sectionBody}>
                <div className={styles.settingRow}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Enable DJ Rider</div>
                    <div className={styles.settingHint}>
                      Adds a rider step to your club/bar bookings.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={riderEnabled}
                    aria-label="Enable DJ Rider"
                    onClick={() => setRiderEnabled(!riderEnabled)}
                    style={{
                      position: 'relative', width: 46, height: 26, borderRadius: 999,
                      border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0,
                      background: riderEnabled ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.18)',
                      transition: 'background .15s ease',
                    }}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: riderEnabled ? 23 : 3,
                      width: 20, height: 20, borderRadius: '50%', background: '#fff',
                      transition: 'left .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.4)',
                    }} />
                  </button>
                </div>

                {/* The DJ's reusable rider library — up to 10 named riders,
                    saved to booking_settings.riders and shared with the booking
                    dashboard's rider loader. Drafts are local-only until Save;
                    leaving with unsaved changes warns first. */}
                {riderEnabled && (
                  <div style={{ marginTop: '.4rem' }}>
                    <div className={styles.bodyHint} style={{ marginBottom: '.6rem' }}>
                      <div>There are two ways to add a rider:</div>
                      <div style={{ margin: '.35rem 0 0', paddingLeft: '1.2rem' }}>
                        <div>1. Upload a pre-existing rider.</div>
                        <div style={{ marginTop: '.2rem' }}>
                          2. Use Global DJ Connect&rsquo;s drag-and-drop builder to create a custom
                          rider with your branding at the top.
                        </div>
                      </div>
                      <div style={{ marginTop: '.55rem' }}>
                        Save up to 10 riders here, then deploy any of them with one click in the
                        booking dashboard under the rider icon.
                      </div>
                    </div>
                    <RiderLibrarySection riders={riders} onChange={setRiders} />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Guest List (autosave) ─────────────────────────────────── */}
          {(!activeSection || activeSection === 'guests') && (
            <div className={styles.sectionCard}>
              <SectionBanner
                icon="guests"
                title="Guest List"
                subtitle="Collect names for the door, with plus-ones and a head count."
              />
              <div className={styles.sectionBody}>
                <div className={styles.settingRow}>
                  <div className={styles.settingLabelWrap}>
                    <div className={styles.settingLabel}>Enable Guest List</div>
                    <div className={styles.settingHint}>
                      Adds a Guest List step to your club bookings. Send the venue the names to
                      add to the door, with plus-ones and a head count.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guestlistEnabled}
                    aria-label="Enable Guest List"
                    onClick={() => setGuestlistEnabled(!guestlistEnabled)}
                    style={{
                      position: 'relative', width: 46, height: 26, borderRadius: 999,
                      border: 'none', cursor: 'pointer', flexShrink: 0, padding: 0,
                      background: guestlistEnabled ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.18)',
                      transition: 'background .15s ease',
                    }}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: guestlistEnabled ? 23 : 3,
                      width: 20, height: 20, borderRadius: '50%', background: '#fff',
                      transition: 'left .15s ease', boxShadow: '0 1px 3px rgba(0,0,0,.4)',
                    }} />
                  </button>
                </div>
                {onSaveSettings && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '.9rem' }}>
                    <button
                      type="button"
                      disabled={!settingsDirty}
                      onClick={onSaveSettings}
                      style={{
                        background: settingsDirty ? 'var(--neon)' : 'transparent',
                        color: settingsDirty ? '#04121a' : 'var(--muted)',
                        border: `1px solid ${settingsDirty ? 'var(--neon)' : 'var(--border)'}`,
                        borderRadius: 7,
                        padding: '.55rem 1.2rem',
                        fontFamily: "'Space Mono', monospace",
                        fontSize: '.62rem',
                        fontWeight: 700,
                        letterSpacing: '.06em',
                        textTransform: 'uppercase',
                        cursor: settingsDirty ? 'pointer' : 'not-allowed',
                      }}
                    >
                      {settingsDirty ? 'Save' : '✓ Saved'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Kept mounted (display:none when inactive) so in-progress payment
              edits survive a tab switch instead of being unmounted and lost. */}
          <div style={{ display: (!activeSection || activeSection === 'payments') ? undefined : 'none' }}>
            <PaymentMethodsSection userId={userId} currency={ratesDraft.rate_currency} onDirtyChange={onPaymentsDirtyChange} showPaymentReminder depositRequired={clubDepositPct > 0} ownerHint />
          </div>

        </>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// SectionHint — same inline indicator pattern used elsewhere on this tab.
// ─────────────────────────────────────────────────────────────────────────
function SectionHint({
  fieldKey, lastChangedField, autosaveStatus,
}: {
  fieldKey: string;
  lastChangedField: string | null;
  autosaveStatus: 'idle' | 'saving' | 'saved' | 'error';
}) {
  if (lastChangedField !== fieldKey) return null;
  if (autosaveStatus === 'idle') return null;

  const text = autosaveStatus === 'saving' ? 'Saving…'
    : autosaveStatus === 'saved' ? '✓ Saved'
    : '✗ Failed';
  const color = autosaveStatus === 'saving' ? 'var(--muted)'
    : autosaveStatus === 'saved' ? 'var(--neon)'
    : '#ff5f5f';

  return (
    <div style={{
      minHeight: 18,
      display: 'flex',
      justifyContent: 'flex-end',
      alignItems: 'center',
      paddingTop: '.6rem',
      marginTop: '.4rem',
      borderTop: '1px solid var(--border)',
    }}>
      <span style={{
        fontFamily: "'Space Mono', monospace",
        fontSize: '.6rem',
        letterSpacing: '.05em',
        color,
        whiteSpace: 'nowrap',
      }}>{text}</span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// RateInput — labelled currency-symbol-prefixed numeric input for a rate.
// ─────────────────────────────────────────────────────────────────────────
function RateInput({
  label, symbol, value, onChange, perHour, showError,
}: {
  label: string;
  symbol: string;
  value: string;
  onChange: (v: string) => void;
  perHour?: boolean;
  showError?: boolean;
}) {
  // Light the box red when the DJ tried to save with this rate blank or 0.
  const invalid = !!showError && !(Number(value) > 0);
  return (
    <div className={styles.rateFieldGroup} style={{ textAlign: 'center' }}>
      <label className={styles.rateFieldLabel}>{label}</label>
      {/* Smaller box (maxWidth), centered so the arrow above points at it, plus
          a neon ✓ once a rate has been entered. A neon "per hour" sits to the
          right of the box on hourly rates. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
        <div className={styles.rateInputWrap} style={{ maxWidth: 150, gap: 3, position: 'relative', borderColor: invalid ? '#ff5a5a' : undefined, boxShadow: invalid ? '0 0 0 1px #ff5a5a' : undefined }}>
          <span className={styles.rateSymbol}>{symbol}</span>
          <input
            type="number"
            onWheel={(e) => e.currentTarget.blur()}
            min={0}
            step="0.01"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="0"
            className={`${styles.rateInput} ${styles.noSpin}`}
            style={{ paddingLeft: 0, paddingRight: 32, textAlign: 'left' }}
          />
          {value.trim() !== '' && (
            <span style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--neon,#00e0a4)', fontWeight: 800, fontSize: '.95rem', pointerEvents: 'none' }}>✓</span>
          )}
        </div>
        {perHour && <span style={{ color: 'var(--neon,#00e0a4)', fontWeight: 700, fontSize: 13, whiteSpace: 'nowrap' }}>per hour</span>}
      </div>
    </div>
  );
}
