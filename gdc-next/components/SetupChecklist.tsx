'use client';

// SetupChecklist — onboarding for a subscribed DJ owner, with two states:
//
//   • FIRST-TIME (setup not finished yet): the full step-by-step checklist,
//     shown CENTERED under the header, so a brand-new subscriber is walked
//     through Settings → Packages → Contracts → Payments → Planner (mobile) or
//     the club equivalent. Steps complete from real data (packages/equipment/
//     payments) or from having opened the tab (settings/contracts/rider/etc.).
//
//   • DONE / RETURNING (setup finished once): a small "Review booking settings"
//     pill in the corner (portaled into the homepage search row). Once the
//     checklist first reaches all-complete we persist users.setup_reviewed=true,
//     so after that — including a cancel → resubscribe — they only ever get the
//     light pill, never the full checklist again.
//
// Only the ACCOUNT OWNER with booking access (subscribed/comped) sees any of it.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from './AuthProvider';
import { createClient } from '@/lib/supabase/client';
import { canBook, type AccessFields } from '@/lib/access';
import { parseBookingSettings, packageTiers, type MobilePackage } from '@/app/(main)/[slug]/bookingSettings';
import { usableMethods, type PaymentMethod } from '@/lib/paymentMethods';

type StepId = 'settings' | 'packages' | 'contracts' | 'payments' | 'planners' | 'rates' | 'rider' | 'guests';
interface StepDef { id: StepId; label: string; kind: 'data' | 'viewed' }

// Planner & Playlist is intentionally NOT a setup step: it works out of the box
// from the stock templates (a DJ can send one as-is without configuring
// anything), so it has no "done" state to track. It still lives as a tab in
// Booking Settings — it's just not part of the activation checklist.
const MOBILE_STEPS: StepDef[] = [
  { id: 'settings', label: 'Settings', kind: 'viewed' },
  { id: 'packages', label: 'Packages', kind: 'data' },
  { id: 'contracts', label: 'Contracts', kind: 'data' },
  { id: 'payments', label: 'Payments', kind: 'data' },
];
// DJ Rider and Guest List are NOT activation steps — they're optional extras in
// Booking Settings. The activation stepper is Settings → Equipment & Rates →
// Contracts → Payments (4 steps), matching mobile and the activation emails.
const CLUB_STEPS: StepDef[] = [
  { id: 'settings', label: 'Settings', kind: 'viewed' },
  { id: 'rates', label: 'Equipment & Rates', kind: 'data' },
  { id: 'contracts', label: 'Contracts', kind: 'data' },
  { id: 'payments', label: 'Payments', kind: 'data' },
];

const viewedKey = (userId: string) => `gdc_setup_viewed_${userId}`;

export function readViewedSteps(userId: string): Set<string> {
  try {
    const raw = localStorage.getItem(viewedKey(userId));
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch { return new Set(); }
}

export function markStepViewed(userId: string, stepId: string) {
  try {
    const set = readViewedSteps(userId);
    if (set.has(stepId)) return;
    set.add(stepId);
    localStorage.setItem(viewedKey(userId), JSON.stringify([...set]));
    window.dispatchEvent(new Event('gdc-setup-progress'));
  } catch { /* non-fatal */ }
}

interface Row {
  dj_type: 'mobile' | 'club' | null;
  booking_settings: string | null;
  payment_methods: PaymentMethod[] | null;
  stripe_connect_ready: boolean | null;
  sub_tier: number | null;
  sub_status: string | null;
  sub_period_end: string | null;
  comp_tier: number | null;
  comp_expires_at: string | null;
  comp_source: string | null;
  setup_reviewed: boolean | null;
}

export default function SetupChecklist() {
  const { user, loading } = useAuth();
  const pathname = usePathname();
  const [row, setRow] = useState<Row | null>(null);
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [reviewedLocal, setReviewedLocal] = useState(false); // flips to pill immediately
  const markedRef = useRef(false);
  // Connector style differs by viewport: tight arrows on mobile, the original
  // plain line with wider spacing on desktop.
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const apply = () => setIsMobile(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  const actingRole = (user as { actingRole?: string } | null)?.actingRole ?? 'owner';
  const isDjOwner = !!user && user.role === 'dj' && actingRole === 'owner';
  const userId = user?.id ?? null;

  // Whether the DJ actually has at least one contract. The Contracts step is a
  // real "data" step now — it completes only when a contract exists, not just
  // from opening the Contracts tab.
  const [hasContract, setHasContract] = useState(false);

  const load = useCallback(async () => {
    if (!userId) return;
    try {
      const supabase = createClient();
      const { data } = await supabase
        .from('users')
        .select('dj_type, booking_settings, payment_methods, stripe_connect_ready, sub_tier, sub_status, sub_period_end, comp_tier, comp_expires_at, comp_source, setup_reviewed')
        .eq('id', userId)
        .maybeSingle();
      setRow((data as unknown as Row) ?? null);
      const { count: contractCount } = await supabase
        .from('contracts')
        .select('id', { count: 'exact', head: true })
        .eq('dj_id', userId);
      setHasContract((contractCount ?? 0) > 0);
    } catch { setRow(null); }
  }, [userId]);

  useEffect(() => { if (isDjOwner) load(); }, [isDjOwner, pathname, load]);

  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      setViewed(readViewedSteps(userId));
      // Also re-pull the row so DATA steps (packages / payments / equipment)
      // flip to done right after the DJ saves them on the same page, instead of
      // waiting for a full reload.
      if (isDjOwner) load();
    };
    sync();
    window.addEventListener('gdc-setup-progress', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('gdc-setup-progress', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('storage', sync);
    };
  }, [userId, pathname, isDjOwner, load]);

  // Homepage search-row slot for the compact "Review booking settings" pill.
  useEffect(() => {
    if (!isDjOwner) { setSlot(null); return; }
    let raf = 0; let tries = 0;
    const find = () => {
      const el = typeof document !== 'undefined' ? document.getElementById('gdc-setup-slot') : null;
      if (el) { setSlot(el); return; }
      if (tries++ < 20) raf = requestAnimationFrame(find); else setSlot(null);
    };
    find();
    return () => cancelAnimationFrame(raf);
  }, [isDjOwner, pathname]);

  const model = useMemo(() => {
    if (!row) return null;
    const djType = row.dj_type;
    if (djType !== 'mobile' && djType !== 'club') return null;
    if (!canBook(row as unknown as AccessFields)) return null;

    const bs = (parseBookingSettings(row.booking_settings) || {}) as Record<string, unknown>;
    const packs = (bs.mob_packages as Record<string, MobilePackage[]> | undefined) || {};
    const hasPackage = Object.values(packs).some(
      (arr) => Array.isArray(arr) && arr.some(
        (pkg) => !!pkg && !!(pkg.title && String(pkg.title).trim()) &&
          (pkg.reqAll === true || packageTiers(pkg).length > 0),
      ),
    );
    const hasEquip = !!bs.equip_full || !!bs.equip_decks || !!bs.equip_none;
    const hasPayment = usableMethods(row.payment_methods || []).length > 0 || row.stripe_connect_ready === true;
    // Contracts step: done when a contract exists OR the DJ has turned "Require a
    // signed contract" OFF (require_contract === false). require_contract
    // defaults ON, so a fresh account still has to set a contract up — but a DJ
    // who opts out of contracts isn't left with a step they can never finish.
    const contractsDone = hasContract || (bs.require_contract === false);
    const dataDone: Record<string, boolean> = { packages: hasPackage, rates: hasEquip, payments: hasPayment, contracts: contractsDone };

    const steps = (djType === 'club' ? CLUB_STEPS : MOBILE_STEPS).map((s) => ({
      ...s,
      done: s.kind === 'data' ? !!dataDone[s.id] : viewed.has(s.id),
    }));
    return { steps, doneCount: steps.filter((s) => s.done).length };
  }, [row, viewed, hasContract]);

  const allComplete = !!model && model.doneCount >= model.steps.length;
  // Persist the "finished setup" flag the first time everything is complete, so
  // the account permanently graduates to the light pill (survives resubscribe).
  useEffect(() => {
    if (!isDjOwner || !row || row.setup_reviewed || markedRef.current) return;
    if (allComplete) {
      markedRef.current = true;
      setReviewedLocal(true);
      void fetch('/api/dj/setup-reviewed', { method: 'POST' }).catch(() => {});
    }
  }, [isDjOwner, row, allComplete]);

  // On mobile, while the FIRST-TIME stepper is showing in the search row, hide
  // the search box and give the whole row to the checklist. Toggles a class on
  // the search-row wrapper; the CSS (page.tsx) only acts on it at mobile widths.
  useEffect(() => {
    const wrap = slot?.parentElement || null;
    if (!wrap) return;
    const reviewed = !!row?.setup_reviewed || reviewedLocal;
    const showStepper = isDjOwner && !!model && !reviewed;
    wrap.classList.toggle('gdc-checklist-active', showStepper);
    return () => { wrap.classList.remove('gdc-checklist-active'); };
  }, [slot, row, reviewedLocal, model, isDjOwner]);

  if (loading || !isDjOwner || !model) return null;

  const isReviewed = !!row?.setup_reviewed || reviewedLocal;
  const NEON = 'var(--neon,#00e0a4)';

  // "Done" — dismiss the checklist for good, whatever step they're on. Persists
  // the same setup_reviewed flag so it never comes back (survives resubscribe).
  const dismiss = () => {
    setReviewedLocal(true);
    void fetch('/api/dj/setup-reviewed', { method: 'POST' }).catch(() => {});
  };

  // Once setup is complete (or on any later resubscribe), show NOTHING. There is
  // no "Review booking settings" prompt — the checklist only ever appears while
  // the FIRST-TIME setup is still incomplete.
  if (isReviewed) return null;

  // ── FIRST-TIME (setup not finished) → full step-by-step checklist ──
  // Renders INLINE in the homepage search row (the #gdc-setup-slot).
  let content: JSX.Element;
  {
    const total = model.steps.length;
    const currentIdx = model.steps.findIndex((s) => !s.done);
    // Fill the rail up to the CURRENT (first not-done) node — or all the way
    // when everything's done. Nodes sit in equal columns, so node i centers at
    // (i + .5)/total of the width; the fill runs from the first node's center.
    const targetIdx = currentIdx < 0 ? total - 1 : currentIdx;
    const leftPct = 50 / total;
    const fillWidthPct = Math.max(0, ((targetIdx + 0.5) / total) * 100 - leftPct);
    const R = isMobile ? 24 : 26; // circle diameter — track aligns to its center
    // Always FIT the container (never a fixed width) — the homepage slot has
    // overflow-x:auto, so a stepper wider than the slot overflows and gets
    // scroll-clipped on the left. width:100% + a 440 cap keeps it from ever
    // overflowing while staying a tidy size on roomy rows.
    const shortLabel = (s: { id: string; label: string }) =>
      s.id === 'planners' ? 'Planner' : s.id === 'rates' ? 'Equipment' : s.label;
    content = (
      <div data-tour="setup" style={{ display: 'flex', flexDirection: 'column', gap: 12, width: isMobile ? '100%' : 440, maxWidth: '100%', margin: '0 auto', padding: '0 16px', boxSizing: 'border-box' }}>
        {/* Header: title + progress read-out + dismiss. Wraps on very narrow
            screens so nothing clips. */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontFamily: 'var(--body)', fontSize: isMobile ? '.64rem' : '.72rem', fontWeight: 700, color: 'var(--white,#fff)', flex: '1 1 auto', minWidth: 0 }}>
            {isMobile ? 'Activate booking engine' : 'Activate your booking engine'}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span style={{ fontFamily: 'var(--body)', fontSize: '.64rem', fontWeight: 700, color: NEON }}>
              {model.doneCount} of {total} done
            </span>
            <button
              type="button"
              onClick={dismiss}
              title="Dismiss this checklist"
              style={{ background: 'none', border: 'none', padding: 2, cursor: 'pointer', fontFamily: 'var(--body)', fontSize: '.56rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--muted,#8a8aa0)', textDecoration: 'underline', textUnderlineOffset: '3px' }}
            >
              Done
            </button>
          </div>
        </div>
        {/* Progress rail: a single track that fills toward the current step, with
            a node per step sitting on it. */}
        <div style={{ position: 'relative', width: '100%' }}>
          <div aria-hidden style={{ position: 'absolute', left: `${leftPct}%`, right: `${leftPct}%`, top: R / 2 - 1, height: 2, background: 'rgba(255,255,255,.12)', borderRadius: 2 }} />
          <div aria-hidden style={{ position: 'absolute', left: `${leftPct}%`, top: R / 2 - 1, height: 2, width: `${fillWidthPct}%`, background: NEON, borderRadius: 2 }} />
          <div style={{ position: 'relative', display: 'flex' }}>
            {model.steps.map((s, i) => {
              const isCurrent = i === currentIdx;
              const circleStyle: CSSProperties = s.done
                ? { background: NEON, border: `2px solid ${NEON}`, color: '#04121a' }
                : isCurrent
                  ? { background: 'var(--black,#0b0b0e)', border: `2px solid ${NEON}`, color: NEON }
                  : { background: 'rgba(255,255,255,.05)', border: '1px solid rgba(255,255,255,.16)', color: 'var(--muted,#8a8aa0)' };
              const labelColor = s.done ? '#cfe0d8' : isCurrent ? NEON : 'var(--muted,#8a8aa0)';
              return (
                <Link
                  key={s.id}
                  href={`/booking-settings?section=${s.id}`}
                  title={`Go to ${s.label}`}
                  style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7, textDecoration: 'none', cursor: 'pointer' }}
                >
                  <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: R, height: R, borderRadius: '50%', flexShrink: 0, fontFamily: 'var(--body)', fontSize: '.64rem', fontWeight: 800, ...circleStyle }}>
                    {s.done ? '✓' : i + 1}
                  </span>
                  <span style={{ fontFamily: 'var(--body)', fontSize: isMobile ? '.52rem' : '.58rem', lineHeight: 1.15, color: labelColor, fontWeight: isCurrent ? 700 : 600, textAlign: 'center', letterSpacing: '.02em', width: '100%', overflowWrap: 'anywhere', hyphens: 'auto', textDecoration: 'underline', textUnderlineOffset: '2px' }}>
                    {shortLabel(s)}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  if (slot) return createPortal(content, slot);
  // Fallback (non-homepage pages have no slot): a slim strip.
  return (
    <div style={{ borderBottom: '1px solid rgba(255,255,255,.1)', background: 'rgba(0,0,0,.35)', padding: '.4rem .75rem' }}>
      <div style={{ maxWidth: 900, margin: '0 auto', display: 'flex', justifyContent: 'center', overflowX: 'auto' }}>{content}</div>
    </div>
  );
}
