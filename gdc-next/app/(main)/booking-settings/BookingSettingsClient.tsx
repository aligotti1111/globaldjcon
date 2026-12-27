'use client';

// BookingSettingsClient — standalone host for the booking configuration that
// used to be a tab in the profile editor. It carries ONLY the booking
// plumbing (booking_settings state + debounced autosave + master-save + dirty
// tracking) and mounts the existing BookingTab / ClubBookingTab components
// unchanged. All the booking UI — including the activate toggle and the
// "settings appear once activated" behavior — lives inside those components.
//
// This deliberately mirrors the autosave / master-save logic from
// UpdateDjProfileClient so behavior is identical, just relocated.

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useUnsavedChanges } from '@/components/UnsavedChangesProvider';
import { type BookingSettings, parseBookingSettings } from '@/app/(main)/[slug]/bookingSettings';
import { markStepViewed } from '@/components/SetupChecklist';
import BookingTab from '../update-dj-profile/BookingTab';
import { parseCustomEventTypes } from '@/lib/constants';
import ClubBookingTab from '../update-dj-profile/ClubBookingTab';
import dynamic from 'next/dynamic';
// Lazy-loaded: the contract editor only mounts on the Contracts tab.
const ContractPortal = dynamic(() => import('../update-dj-profile/ContractPortal'), { ssr: false });
import PlannerLibrarySection from './PlannerLibrarySection';
import ReceiptSettingsSection from './ReceiptSettingsSection';
import styles from '../update-dj-profile/updateDjProfile.module.css';
import SectionBanner from '../update-dj-profile/SectionBanner';

interface InitialProfile {
  id: string;
  dj_type: 'club' | 'mobile' | null;
  slug: string | null;
  booking_settings: string | null;
  event_types: string | null;
  mob_custom_event_types?: unknown;
  mob_specialty_types?: unknown;
}

interface Props {
  initialProfile: InitialProfile;
  hasBookingAccess: boolean;
  emailConfirmed: boolean;
}

export default function BookingSettingsClient({ initialProfile, hasBookingAccess, emailConfirmed }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const djType = initialProfile.dj_type;
  // A DJ gets the mobile tab set (incl. "Packages & Prices") whenever they are
  // NOT explicitly a club DJ. This mirrors the content-pane split below
  // (`djType === 'club' ? ClubBookingTab : BookingTab`), which already renders
  // the mobile BookingTab for any non-club account. Keeping them aligned means
  // a mobile DJ (or one whose dj_type is somehow unset) can never end up with
  // the Packages pane rendered but no tab in the bar to reach it.
  const isMobile = djType !== 'club';
  // Fields owned by the MANUAL-save tabs (Settings — and for club, DJ Rider /
  // Guest List too). These are EXCLUDED from the auto-save writes and persisted
  // only by their own Save button, so saving Packages / Discounts / Rates never
  // silently commits an in-progress Settings edit. Each tab saves independently.
  // NOTE: the DJ Rider fields (rider_enabled + the riders library) are
  // deliberately NOT here. The rider tab AUTOSAVES now — the rider library owns
  // its own local-draft UX and only commits whole riders to booking_settings on
  // an explicit Save, at which point the normal autosave persists them. Holding
  // them back here (as the old single-rider manual-save flow did) would let a
  // later autosave on another tab clobber the riders written out of band.
  const SETTINGS_KEYS: string[] = djType === 'club'
    ? ['booking_window_months', 'club_bookings_per_day', 'club_partial_fill', 'club_deposit_pct', 'tax_enabled', 'tax_pct', 'require_contract', 'rider_enabled', 'guestlist_enabled']
    : ['mob_booking_window', 'mob_bookings_per_day', 'mob_deposit_pct', 'rate_currency', 'tax_enabled', 'tax_pct', 'require_contract', 'mob_partial_fill'];
  type SecTab = 'settings' | 'packages' | 'discounts' | 'payments' | 'contracts' | 'planners' | 'rates' | 'rider' | 'guests' | 'receipts';
  const [secTab, setSecTab] = useState<SecTab>('settings');
  // Monthly contract quota, shown on the "Your Contracts" banner.
  const [contractUsage, setContractUsage] = useState<{ quota: number; used: number; pending: number } | null>(null);
  useEffect(() => {
    if (secTab !== 'contracts') return;
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/contracts/usage');
        const j = (await r.json().catch(() => ({}))) as { quota?: number; used?: number; pending?: number };
        if (alive && typeof j.quota === 'number' && typeof j.used === 'number') setContractUsage({ quota: j.quota, used: j.used, pending: typeof j.pending === 'number' ? j.pending : 0 });
      } catch { /* ignore */ }
    })();
    return () => { alive = false; };
  }, [secTab]);

  // Returning from PayPal's Connect onboarding, PayPal sends the DJ back to
  // /booking-settings?paypal=connected. Land them straight on the Payments tab
  // so they see the "Connected" state instead of the default Settings tab.
  // (PaymentMethodsSection reads the same flag to auto-open the PayPal tile,
  // and PaypalConnectSection then cleans the query string.)
  // Re-runs whenever the query string changes (searchParams dep) — not just on
  // mount — so clicking a setup-checklist step while ALREADY on this page still
  // switches tabs instead of doing nothing.
  useEffect(() => {
    try {
      // Valid deep-link targets — the setup checklist links here with ?section=,
      // so any tab id (not just discounts) can open directly.
      const VALID: SecTab[] = ['settings', 'packages', 'discounts', 'payments', 'contracts', 'planners', 'rates', 'rider', 'guests', 'receipts'];
      const section = searchParams.get('section') as SecTab | null;
      if (searchParams.get('paypal') === 'connected') {
        setSecTab('payments');
      } else if (section && VALID.includes(section)) {
        setSecTab(section);
      }
    } catch { /* no-op */ }
  }, [searchParams]);

  // In-page section jumps (e.g. the "Click here to add" link in the activation
  // banner). A URL push can't do this reliably once a tab has been opened by
  // URL, because later tab switches change state without touching the query —
  // so a repeat ?section= push is a no-op. This event always switches the tab.
  useEffect(() => {
    const onGoto = (e: Event) => {
      const section = (e as CustomEvent).detail?.section as SecTab | undefined;
      const VALID: SecTab[] = ['settings', 'packages', 'discounts', 'payments', 'contracts', 'planners', 'rates', 'rider', 'guests', 'receipts'];
      if (section && VALID.includes(section)) setSecTab(section);
    };
    window.addEventListener('gdc:goto-booking-section', onGoto);
    return () => window.removeEventListener('gdc:goto-booking-section', onGoto);
  }, []);

  // Onboarding: mark a tab "viewed" for the setup checklist as soon as it's
  // opened (fires on mount for the initial tab, then on every switch).
  useEffect(() => {
    if (initialProfile.id) markStepViewed(initialProfile.id, secTab);
  }, [secTab, initialProfile.id]);
  // Which manual-save tab (Settings / DJ Rider / Guest List) currently holds
  // unsaved edits. Drives the little "unsaved" dot on the tab bar so the user
  // knows a tab needs saving even after they've navigated away from it.
  const [manualDirtyTab, setManualDirtyTab] = useState<SecTab | null>(null);

  // Mobile event types feed BookingTab's selectedEventTypes prop. Same default
  // as the profile editor: a brand-new mobile DJ with nothing saved gets all
  // 12 pre-selected; club DJs default to none.
  const [selectedEventTypes, setSelectedEventTypes] = useState<string[]>(() => {
    const saved = (initialProfile.event_types || '')
      .split(',').map((s) => s.trim()).filter(Boolean);
    if (saved.length > 0) return saved;
    return djType === 'mobile'
      ? ['weddings', 'corporate', 'birthday', 'anniversary', 'graduation', 'sweet16', 'quinceanera', 'mitzvah', 'reunion', 'holiday', 'school', 'community', 'other']
      : [];
  });

  const [customEventTypes, setCustomEventTypes] = useState(
    () => parseCustomEventTypes(initialProfile.mob_custom_event_types),
  );

  // Persist event-type edits made from the package builder popup straight to
  // the DJ's profile row (same columns the profile editor writes).
  async function saveEventTypes(
    nextSelected: string[],
    nextCustom: { key: string; label: string }[],
    nextSpecialty: string[],
  ) {
    setSelectedEventTypes(nextSelected);
    setCustomEventTypes(nextCustom);
    setSpecialtyTypes(nextSpecialty);
    try {
      await supabaseRef.current
        .from('users')
        .update({
          event_types: nextSelected.length > 0 ? nextSelected.join(',') : null,
          mob_custom_event_types: nextCustom.length > 0 ? nextCustom : null,
          mob_specialty_types: nextSpecialty,
        } as unknown as never)
        .eq('id', initialProfile.id);
    } catch {
      // Non-fatal; local state already updated so the rail reflects the change.
    }
  }
  const [specialtyTypes, setSpecialtyTypes] = useState<string[]>(() => {
    const raw = initialProfile.mob_specialty_types;
    let arr: unknown = raw;
    if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { arr = null; } }
    if (Array.isArray(arr)) return arr.filter((x): x is string => typeof x === 'string');
    return ['weddings', 'mitzvah'];
  });

  const [bookingSettings, setBookingSettings] = useState<BookingSettings>(
    parseBookingSettings(initialProfile.booking_settings) || {}
  );

  // ── Autosave booking_settings (debounced) — identical to the editor ──
  const supabaseRef = useRef(createClient());
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autosaveStatus, setAutosaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // Snapshot of the last-persisted booking_settings. Drives the Booking
  // Settings tab's manual Save button (dirty = current !== snapshot).
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify(bookingSettings));

  // Read the active tab through a ref so the autosave effect fires ONLY when
  // booking_settings actually changes — never on a bare tab switch. Without this
  // (secTab in the deps), leaving the Settings/Rider/Guest tab re-ran the effect
  // with the new tab and flushed the pending manual-save edits automatically.
  const secTabRef = useRef(secTab);
  secTabRef.current = secTab;

  // Wrap the child onChange: whenever a change lands while a manual-save tab is
  // active, remember that tab so its "unsaved" dot lights up (and stays lit
  // after the user switches away). Cleared once everything is saved.
  function applyBookingSettings(next: BookingSettings) {
    setBookingSettings(next);
    const tab = secTabRef.current;
    if (tab === 'settings' || tab === 'guests') setManualDirtyTab(tab);
  }
  // Clear the manual-tab dot the moment the manual-save fields are back in sync
  // with what's saved — independent of package / discount edits.
  useEffect(() => {
    const savedParsed = (() => { try { return JSON.parse(savedSnapshot) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
    const cur = bookingSettings as unknown as Record<string, unknown>;
    const anySettingDirty = SETTINGS_KEYS.some((k) => JSON.stringify(cur[k]) !== JSON.stringify(savedParsed[k]));
    if (!anySettingDirty) setManualDirtyTab(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingSettings, savedSnapshot]);

  useEffect(() => {
    // Only act when there are genuinely unsaved changes vs the last write.
    // (Comparing to a fixed initial ref re-fired a save on every tab switch
    // once anything had changed, which flashed the badge like a glitch.)
    if (JSON.stringify(bookingSettings) === savedSnapshot) return;
    // Settings / DJ Rider / Guest List save manually via their own buttons —
    // don't autosave those. Every other tab keeps auto-saving.
    if (secTabRef.current === 'settings' || secTabRef.current === 'guests') return;
    // Auto-save everything EXCEPT the manual-save fields: hold those at their
    // last-saved values so an unsaved Settings edit never rides along on a
    // Packages / Discounts / Rates save.
    const savedParsed = (() => { try { return JSON.parse(savedSnapshot) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
    const payloadObj: Record<string, unknown> = { ...(bookingSettings as unknown as Record<string, unknown>) };
    for (const k of SETTINGS_KEYS) { if (k in savedParsed) payloadObj[k] = savedParsed[k]; else delete payloadObj[k]; }
    const payload = JSON.stringify(payloadObj);
    // If only manual-save fields changed, there's nothing to auto-save — leave
    // it for that tab's own Save button.
    if (payload === savedSnapshot) return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(async () => {
      setAutosaveStatus('saving');
      try {
        const { error } = await supabaseRef.current
          .from('users')
          .update({ booking_settings: payload } as unknown as never)
          .eq('id', initialProfile.id);
        if (error) throw error;
        setSavedSnapshot(payload);
        setAutosaveStatus('saved');
        setTimeout(() => setAutosaveStatus('idle'), 5000);
        // Let the setup checklist re-check its data steps (packages / equipment)
        // right after this save, instead of waiting for a full reload.
        try { window.dispatchEvent(new Event('gdc-setup-progress')); } catch { /* no-op */ }
        // The DJ's public profile is server-rendered and sits in Next's router
        // cache; this save wrote straight to the DB (not through a server
        // action), so that cache is stale. Invalidate it so navigating to the
        // profile shows the now-live booking engine immediately — no hard
        // refresh needed.
        try { router.refresh(); } catch { /* no-op */ }
      } catch {
        setAutosaveStatus('error');
      }
    }, 600);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
    // secTab intentionally omitted — read via secTabRef so tab switches don't flush.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingSettings, savedSnapshot, initialProfile.id]);

  // ── Dirty tracking + master save (drives the Save All button) ────────
  // Mobile: packages save manually. Club: rates save manually. Both report
  // dirtiness up so the bottom button enables; the toggle/calendar/equipment
  // autosave on their own.
  const [hasDirtyPackages, setHasDirtyPackages] = useState(false);
  const [hasDirtyClubRates, setHasDirtyClubRates] = useState(false);
  const [hasDirtyPayments, setHasDirtyPayments] = useState(false);
  const [hasDirtyReceipts, setHasDirtyReceipts] = useState(false);
  const [clubBookingActivationIncomplete, setClubBookingActivationIncomplete] = useState(false);
  const [masterSaveTrigger, setMasterSaveTrigger] = useState(0);
  function triggerMasterSave() {
    setMasterSaveTrigger((n) => n + 1);
  }

  // Dirty only if a MANUAL-save field changed — so the Settings Save button and
  // its dot track just the settings, independent of package / discount edits.
  const settingsDirty = (() => {
    const savedParsed = (() => { try { return JSON.parse(savedSnapshot) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
    const cur = bookingSettings as unknown as Record<string, unknown>;
    return SETTINGS_KEYS.some((k) => JSON.stringify(cur[k]) !== JSON.stringify(savedParsed[k]));
  })();
  async function saveBookingSettingsNow() {
    setAutosaveStatus('saving');
    try {
      // Persist ONLY the manual-save fields onto the last-saved snapshot, so
      // clicking Save here commits the Settings / Rider / Guest edits without
      // touching any other tab's unsaved (or already auto-saved) state.
      const savedParsed = (() => { try { return JSON.parse(savedSnapshot) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
      const cur = bookingSettings as unknown as Record<string, unknown>;
      const mergedObj: Record<string, unknown> = { ...savedParsed };
      for (const k of SETTINGS_KEYS) { if (k in cur) mergedObj[k] = cur[k]; else delete mergedObj[k]; }
      const snap = JSON.stringify(mergedObj);
      const { error } = await supabaseRef.current
        .from('users')
        .update({ booking_settings: snap } as unknown as never)
        .eq('id', initialProfile.id);
      if (error) throw error;
      setSavedSnapshot(snap);
      setAutosaveStatus('saved');
      setTimeout(() => setAutosaveStatus('idle'), 4000);
      try { window.dispatchEvent(new Event('gdc-setup-progress')); } catch { /* no-op */ }
      // Invalidate the cached server-rendered profile so it reflects this save
      // on the next navigation without a manual refresh (see autosave above).
      try { router.refresh(); } catch { /* no-op */ }
    } catch {
      setAutosaveStatus('error');
    }
  }

  const isPageDirty = hasDirtyPackages || hasDirtyClubRates;
  // Warn on leave ONLY when there are actual unsaved draft edits. (Activation-
  // incomplete — club booking on but no equipment picked — is a persistent
  // setup state, NOT an unsaved change, so it must not arm this guard: doing so
  // popped "Leave without saving?" on every navigation even when nothing was
  // edited. The activation banner already nudges them to finish setup.)
  const needsLeaveWarn = isPageDirty || settingsDirty || hasDirtyPayments || hasDirtyReceipts;

  const { setDirty: setGlobalDirty } = useUnsavedChanges();

  // Tab order (both layouts): Contracts rides next to Packages/Rates, and
  // Discounts is always last. Planner & Playlist is mobile-only (club DJs use
  // the DJ Rider tab instead); Contracts appears wherever booking access is on.
  const mobileTabs: { id: SecTab; label: string }[] = (isMobile
    ? [
        { id: 'settings', label: 'Settings' },
        { id: 'packages', label: 'Packages & Prices' },
        ...(hasBookingAccess ? [{ id: 'contracts', label: 'Contracts' }] : []),
        { id: 'payments', label: 'Payments Accepted' },
        ...(hasBookingAccess ? [{ id: 'receipts', label: 'Receipts' }] : []),
        ...(hasBookingAccess ? [{ id: 'planners', label: 'Planner & Playlist' }] : []),
        { id: 'discounts', label: 'Discounts' },
      ]
    : [
        { id: 'settings', label: 'Settings' },
        { id: 'rates', label: 'Equipment & Rates' },
        ...(hasBookingAccess ? [{ id: 'contracts', label: 'Contracts' }] : []),
        { id: 'rider', label: 'DJ Rider' },
        { id: 'guests', label: 'Guest List' },
        { id: 'payments', label: 'Payments Accepted' },
        ...(hasBookingAccess ? [{ id: 'receipts', label: 'Receipts' }] : []),
        { id: 'discounts', label: 'Discounts' },
      ]
  ) as { id: SecTab; label: string }[];

  // Does a tab currently hold unsaved changes? Manual-settings tabs use the
  // remembered manualDirtyTab; Packages and Rates have their own dirty flags.
  function tabHasUnsaved(id: SecTab): boolean {
    if (id === 'settings' || id === 'rider' || id === 'guests') return manualDirtyTab === id;
    if (id === 'packages') return hasDirtyPackages;
    if (id === 'rates') return hasDirtyClubRates;
    if (id === 'payments') return hasDirtyPayments;
    if (id === 'receipts') return hasDirtyReceipts;
    return false;
  }

  // Names of the tabs that currently hold unsaved edits — passed to the leave
  // guard so its prompt can list each one with an amber dot.
  const dirtyTabLabels = mobileTabs.filter((t) => tabHasUnsaved(t.id)).map((t) => t.label);
  const dirtyTabKey = dirtyTabLabels.join('|');
  useEffect(() => {
    setGlobalDirty(needsLeaveWarn, needsLeaveWarn ? dirtyTabLabels : []);
    return () => setGlobalDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsLeaveWarn, dirtyTabKey, setGlobalDirty]);

  return (
    <div className={`${styles.container} gdcNiceSettings`} style={{ maxWidth: 1100, width: '100%', marginLeft: 'auto', marginRight: 'auto' }}>
      {/* Shared look for every Booking Settings tab (mobile + club): sentence-case
          light labels instead of teal all-caps, calmer hints, and rounded input /
          select fields with a teal focus. Attribute selectors reach the hashed
          CSS-module classes; scoped to .gdcNiceSettings so nothing else is touched. */}
      <style>{`
        .gdcNiceSettings [class*="settingLabel"]:not([class*="Wrap"]) {
          text-transform: none;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          letter-spacing: .005em;
          color: #ececf3;
          font-weight: 600;
          font-size: .95rem;
        }
        .gdcNiceSettings [class*="settingHint"],
        .gdcNiceSettings [class*="bodyHint"] {
          color: rgba(235,235,245,.55);
          font-size: .82rem;
          letter-spacing: normal;
          line-height: 1.5;
        }
        .gdcNiceSettings [class*="settingSelect"],
        .gdcNiceSettings [class*="settingNumber"] {
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          font-size: .9rem;
          font-weight: 500;
          color: #fff;
          background: rgba(255,255,255,.04);
          border: 1px solid rgba(255,255,255,.14);
          border-radius: 10px;
          padding: .62rem .8rem;
          min-width: 158px;
          text-align: left;
          transition: border-color .15s ease, background .15s ease, box-shadow .15s ease;
        }
        .gdcNiceSettings [class*="settingSelect"]:hover,
        .gdcNiceSettings [class*="settingNumber"]:hover {
          border-color: rgba(255,255,255,.3);
        }
        .gdcNiceSettings [class*="settingSelect"]:focus,
        .gdcNiceSettings [class*="settingNumber"]:focus {
          outline: none;
          border-color: var(--neon,#00e0a4);
          background: rgba(34,227,173,.06);
          box-shadow: 0 0 0 3px rgba(34,227,173,.14);
        }
      `}</style>
      <div className={styles.headerRow}>
        {autosaveStatus !== 'idle' && (
          <span
            style={{
              fontFamily: "'Space Mono', monospace",
              fontSize: '.6rem',
              letterSpacing: '.06em',
              textTransform: 'uppercase',
              color: autosaveStatus === 'error' ? '#ff5f5f'
                : autosaveStatus === 'saved' ? 'var(--neon)'
                : 'var(--muted)',
            }}
          >
            {autosaveStatus === 'saving' ? 'Saving…'
              : autosaveStatus === 'saved' ? '✓ Saved'
              : '✗ Save failed'}
          </span>
        )}
      </div>

      <div className={styles.header}>
        <h1>Booking Settings</h1>
      </div>

      {!emailConfirmed && (
        <div
          style={{
            margin: '0 0 1.25rem',
            padding: '1rem 1.25rem',
            borderRadius: 12,
            border: '1px solid rgba(255,176,32,.4)',
            background: 'rgba(255,176,32,.08)',
            color: '#ffb020',
            fontSize: '.9rem',
            lineHeight: 1.5,
          }}
        >
          <strong>Your booking engine won&apos;t go live until you confirm your email.</strong>{' '}
          You can set everything up here, but hosts can&apos;t request a booking until you verify
          your email address — check your inbox (and spam) for the confirmation link, or use the
          Resend link in the banner at the top of the page.
        </div>
      )}

      {!hasBookingAccess && (
        <div
          style={{
            margin: '0 0 1.25rem',
            padding: '1rem 1.25rem',
            borderRadius: 12,
            border: '1px solid rgba(255,176,32,.4)',
            background: 'rgba(255,176,32,.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ color: '#ffb020', fontSize: '.9rem', lineHeight: 1.5 }}>
            <strong>Booking isn&apos;t active on your account.</strong> You can set everything up
            here, but visitors won&apos;t be able to book you until you subscribe.
          </div>
          <Link
            href="/subscribe"
            style={{
              background: 'var(--neon, #00e0a4)',
              color: '#06231b',
              padding: '.6rem 1.1rem',
              borderRadius: 8,
              fontWeight: 700,
              fontSize: '.85rem',
              textDecoration: 'none',
              whiteSpace: 'nowrap',
            }}
          >
            Subscribe to activate →
          </Link>
        </div>
      )}

      {(
        <>
          {/* Segmented-pill tab bar — CSS class keeps desktop/mobile show-hide;
              inline styles make the active tab a teal→cyan gradient pill. */}
          <nav
            className={styles.secTabNav}
            role="tablist"
            style={{ gap: 4, background: 'rgba(255,255,255,.05)', border: '1px solid rgba(255,255,255,.1)', borderRadius: 12, padding: 5, flexWrap: 'wrap', marginBottom: '1.25rem' }}
          >
            {mobileTabs.map((t) => {
              const active = secTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSecTab(t.id)}
                  title={tabHasUnsaved(t.id) ? 'Unsaved changes — click Save on this tab' : undefined}
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                    padding: '8px 14px', borderRadius: 9, border: 'none', cursor: 'pointer',
                    background: active ? 'linear-gradient(100deg,#22e3ad,#31d0ff)' : 'transparent',
                    color: active ? '#04241b' : 'rgba(255,255,255,.62)',
                    fontWeight: 700, fontSize: '.7rem', letterSpacing: '.04em', textTransform: 'uppercase',
                    boxShadow: active ? '0 6px 16px -8px rgba(34,227,173,.8)' : 'none',
                    transition: 'background .15s, color .15s',
                  }}
                >
                  {t.label}
                  {tabHasUnsaved(t.id) && (
                    <span
                      aria-label="Unsaved changes"
                      style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: active ? '#8a5a00' : 'var(--amber,#f5a623)', flexShrink: 0 }}
                    />
                  )}
                </button>
              );
            })}
          </nav>
          <select
            className={styles.secTabSelect}
            value={secTab}
            onChange={(e) => setSecTab(e.target.value as SecTab)}
            aria-label="Booking settings section"
          >
            {mobileTabs.map((t) => (
              <option key={t.id} value={t.id}>{t.label}{tabHasUnsaved(t.id) ? ' •' : ''}</option>
            ))}
          </select>
        </>
      )}

      {/* Main booking card stays mounted (hidden on Contracts / Planner) so the
          package drafts + club-rate drafts held inside BookingTab / ClubBookingTab
          survive tab switches instead of being discarded on unmount. */}
      <div
        className={styles.card}
        style={{
          display: (secTab !== 'contracts' && secTab !== 'planners' && secTab !== 'receipts') ? undefined : 'none',
          // No outer frame — the inner section card (with its banner) is the only
          // frame, so the tabs sit on top of the real card, not a wrapper.
          background: 'transparent', border: 'none', borderRadius: 0, padding: 0, boxShadow: 'none',
        }}
      >
          {/* Take-a-tour launcher — only on the mobile Packages tab. (Club/bar
              rates has no tour.) Fires the packages tour; SiteTour (mounted in
              Header) runs the walkthrough over the real controls. */}
          {(isMobile && secTab === 'packages') && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('gdc:start-packages-tour', { detail: { djType } }))}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 999, border: '1px solid var(--neon,#00e0a4)', background: 'rgba(0,224,164,.1)', color: 'var(--neon,#00e0a4)', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
              >
                <span aria-hidden>🧭</span> Take a tour
              </button>
            </div>
          )}

          {djType === 'club' ? (
            <ClubBookingTab
              bookingSettings={bookingSettings}
              onChange={applyBookingSettings}
              autosaveStatus={autosaveStatus}
              userId={initialProfile.id}
              onDirtyChange={setHasDirtyClubRates}
              masterSaveTrigger={masterSaveTrigger}
              onActivationIncompleteChange={setClubBookingActivationIncomplete}
              activeSection={secTab as ('rates' | 'settings' | 'discounts' | 'rider' | 'guests' | 'payments')}
              onSaveSettings={saveBookingSettingsNow}
              settingsDirty={settingsDirty}
              onPaymentsDirtyChange={setHasDirtyPayments}
            />
          ) : (
            <BookingTab
              djType={djType}
              selectedEventTypes={selectedEventTypes}
              customEventTypes={customEventTypes}
              specialtyTypes={specialtyTypes}
              onEventTypesSave={saveEventTypes}
              bookingSettings={bookingSettings}
              onChange={applyBookingSettings}
              userId={initialProfile.id}
              onGoToGeneral={() => router.push('/update-dj-profile')}
              autosaveStatus={autosaveStatus}
              onDirtyChange={setHasDirtyPackages}
              externalMasterSaveTrigger={masterSaveTrigger}
              activeSection={isMobile ? secTab as ('settings' | 'packages' | 'discounts' | 'payments') : undefined}
              onSaveSettings={saveBookingSettingsNow}
              settingsDirty={settingsDirty}
              onPaymentsDirtyChange={setHasDirtyPayments}
            />
          )}

        </div>

      {isMobile && hasBookingAccess && secTab === 'planners' && (
        <div className={styles.card}>
          <PlannerLibrarySection />
        </div>
      )}

      {hasBookingAccess && secTab === 'contracts' && (
        <div className={styles.card}>
          <SectionBanner
            icon="contracts"
            title="Your Contracts"
            subtitle="Upload or customize your contracts here."
            right={contractUsage ? (
              <>
                {/* Top-right: completed-this-cycle meter. */}
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: '.5rem', whiteSpace: 'nowrap' }}>
                  <span style={{ fontSize: '.72rem', color: 'var(--muted,#8a8aa0)' }}>Contracts completed this billing cycle</span>
                  <span style={{ fontSize: '1.2rem', fontWeight: 800, color: contractUsage.used >= contractUsage.quota ? '#ff7676' : 'var(--neon,#00e0a4)' }}>{contractUsage.used}/{contractUsage.quota}</span>
                </div>
                {/* Bottom-right: pending (awaiting signature). */}
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: '.4rem', whiteSpace: 'nowrap' }}>
                  <span style={{ fontSize: '.72rem', color: 'var(--muted,#8a8aa0)' }}>Pending (awaiting signature)</span>
                  <span style={{ fontSize: '.95rem', fontWeight: 800, color: 'var(--gold,#f0b64a)' }}>{contractUsage.pending}</span>
                </div>
              </>
            ) : undefined}
          />
          <ul className={styles.settingHint} style={{ margin: '1rem 0 1rem', paddingLeft: '1.2rem', listStyle: 'disc', color: 'var(--white,#fff)' }}>
            <li>Upload or customize your contracts here.</li>
            <li>Set the Anchor Tags on the contract so information from your booking auto-populates on the contract.
              <ul style={{ margin: '.25rem 0 0', paddingLeft: '1.2rem', listStyle: 'circle' }}>
                <li>An Anchor Tag is where a piece of booking information drops in automatically when the contract is generated. Example: event date, price, or client name.</li>
              </ul>
            </li>
            <li>When a booking is approved, the details fill in for you to review and send.</li>
          </ul>
          <ContractPortal userId={initialProfile.id} djType={djType} inline />
        </div>
      )}

      {hasBookingAccess && secTab === 'receipts' && (
        <div className={styles.card}>
          <ReceiptSettingsSection onDirtyChange={setHasDirtyReceipts} />
        </div>
      )}
    </div>
  );
}
