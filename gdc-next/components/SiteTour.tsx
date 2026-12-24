'use client';

// SiteTour — a guided spotlight tour of the real navigation for new accounts.
//
// Two exports:
//   • <SiteTour />          — the overlay engine. Mount it ONCE (in Header). It
//                             listens for the `gdc:start-tour` event and runs a
//                             role-aware spotlight walkthrough (dims the page,
//                             highlights each real nav control in turn).
//   • <SiteTourLauncher />  — the "Take a tour" pill that sits next to the
//                             account menu for the first 30 days after signup,
//                             with an ✕ to dismiss it. Also fired from Account
//                             Settings via the same `gdc:start-tour` event.
//
// Steps come from lib/siteTour.ts, keyed by variant (dj-free / dj-subscribed /
// host). A step whose target element isn't currently on the page is skipped, so
// the tour is safe to run from anywhere.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from './AuthProvider';
import { canBook, type AccessFields } from '@/lib/access';
import { tourSteps, bookingTourSteps, packagesTourSteps, type TourStep, type TourVariant } from '@/lib/siteTour';

const START_EVENT = 'gdc:start-tour';
const START_BOOKING_EVENT = 'gdc:start-booking-tour';
const START_PACKAGES_EVENT = 'gdc:start-packages-tour';
const NEON = 'var(--neon,#00e0a4)';

// Who is this and which nav do they see? Null = nobody we tour (logged out /
// admin-only).
function useTourVariant(): TourVariant | null {
  const { user } = useAuth();
  if (!user) return null;
  const role = user.role as string | undefined;
  if (role === 'host') return 'host';
  if (role === 'dj' || role === 'teammate') {
    return canBook(user as unknown as AccessFields) ? 'dj-subscribed' : 'dj-free';
  }
  return null;
}

type Rect = { top: number; left: number; width: number; height: number };

export function SiteTour() {
  const variant = useTourVariant();
  const allSteps = useMemo(() => (variant ? tourSteps(variant) : []), [variant]);

  const [active, setActive] = useState(false);
  // Steps resolved to ones whose target actually exists right now.
  const [steps, setSteps] = useState<TourStep[]>([]);
  const [idx, setIdx] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const stop = useCallback(() => {
    setActive(false);
    setRect(null);
  }, []);

  // Run an arbitrary step list, keeping only the steps whose target is on the
  // page right now. Shared by the nav tour and the sample-booking tour.
  const runSteps = useCallback((list: TourStep[]) => {
    const present = list.filter((s) => document.querySelector(`[data-tour="${s.target}"]`));
    if (present.length === 0) return; // nothing to point at on this page
    setSteps(present);
    setIdx(0);
    setActive(true);
  }, []);

  const start = useCallback(() => runSteps(allSteps), [runSteps, allSteps]);

  // Launch from the pill / Account Settings (nav tour).
  useEffect(() => {
    const onStart = () => start();
    window.addEventListener(START_EVENT, onStart);
    return () => window.removeEventListener(START_EVENT, onStart);
  }, [start]);

  // Launch from the Dashboard sample-booking card (booking tour). Carries the
  // DJ type so the copy matches club vs. wedding.
  useEffect(() => {
    const onStart = (e: Event) => {
      const dj = (e as CustomEvent).detail?.djType === 'club' ? 'club' : 'mobile';
      runSteps(bookingTourSteps(dj));
    };
    window.addEventListener(START_BOOKING_EVENT, onStart);
    return () => window.removeEventListener(START_BOOKING_EVENT, onStart);
  }, [runSteps]);

  // Launch from the Packages (mobile) / Rates (club) tab in Booking Settings.
  useEffect(() => {
    const onStart = (e: Event) => {
      const dj = (e as CustomEvent).detail?.djType === 'club' ? 'club' : 'mobile';
      runSteps(packagesTourSteps(dj));
    };
    window.addEventListener(START_PACKAGES_EVENT, onStart);
    return () => window.removeEventListener(START_PACKAGES_EVENT, onStart);
  }, [runSteps]);

  // Measure the current target (and keep it synced on scroll/resize).
  const measure = useCallback(() => {
    const step = steps[idx];
    if (!step) return;
    const el = document.querySelector(`[data-tour="${step.target}"]`) as HTMLElement | null;
    if (!el) { setRect(null); return; }
    const r = el.getBoundingClientRect();
    setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, [steps, idx]);

  useLayoutEffect(() => {
    if (!active) return;
    const step = steps[idx];
    const el = step ? (document.querySelector(`[data-tour="${step.target}"]`) as HTMLElement | null) : null;
    // Instant (not smooth) scroll: a smooth scroll is still animating when we
    // measure, so the spotlight lands on where the target WAS and then drifts as
    // the page keeps moving. Jump straight there, then measure once layout has
    // settled (two frames) so the hole is correct on the first paint.
    if (el) el.scrollIntoView({ block: 'center', behavior: 'auto' });
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => { raf2 = requestAnimationFrame(measure); });
    // One more measure a beat later, in case a late layout shift (fonts, the
    // setup stepper loading) moved the target after the frames above.
    const t = setTimeout(measure, 180);
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2); clearTimeout(t); };
  }, [active, idx, steps, measure]);

  useEffect(() => {
    if (!active) return;
    const onMove = () => measure();
    window.addEventListener('resize', onMove);
    // Still re-measure on any programmatic scroll the engine itself triggers.
    window.addEventListener('scroll', onMove, true);

    // Lock the page while the tour is open: the spotlight is positioned to the
    // target, so letting the user scroll the page out from under it just makes
    // the highlight drift. They move through the tour with Next / Back instead.
    const blockWheel = (e: Event) => e.preventDefault();
    window.addEventListener('wheel', blockWheel, { passive: false });
    window.addEventListener('touchmove', blockWheel, { passive: false });
    const SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown']);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stop();
      else if (e.key === 'ArrowRight') setIdx((i) => Math.min(i + 1, steps.length - 1));
      else if (e.key === 'ArrowLeft') setIdx((i) => Math.max(i - 1, 0));
      else if (SCROLL_KEYS.has(e.key)) e.preventDefault(); // don't scroll the page
    };
    window.addEventListener('keydown', onKey, { passive: false } as AddEventListenerOptions);
    return () => {
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('wheel', blockWheel);
      window.removeEventListener('touchmove', blockWheel);
      window.removeEventListener('keydown', onKey);
    };
  }, [active, measure, stop, steps.length]);

  if (!mounted || !active || steps.length === 0) return null;

  const step = steps[idx];
  const isLast = idx === steps.length - 1;
  const PAD = 8; // spotlight padding around the element

  // Tooltip placement: below the target if there's room, else above. Clamp to
  // the viewport so it never runs off-screen.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const TT_W = Math.min(320, vw - 24);
  const TT_H = 150; // generous estimate for clamping
  let ttTop: number;
  let ttLeft: number;
  if (rect) {
    const below = rect.top + rect.height + PAD + 10;
    const above = rect.top - PAD - 10 - TT_H;
    ttTop = below + TT_H < vh ? below : Math.max(12, above);
    ttLeft = rect.left + rect.width / 2 - TT_W / 2;
    ttLeft = Math.max(12, Math.min(ttLeft, vw - TT_W - 12));
  } else {
    // Target vanished — center the tooltip so the tour can still be read/closed.
    ttTop = vh / 2 - TT_H / 2;
    ttLeft = vw / 2 - TT_W / 2;
  }

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 100000, fontFamily: 'var(--body)' }}>
      {/* Spotlight hole: a transparent box over the target whose huge box-shadow
          dims everything else. If there's no rect, a flat dim covers all. */}
      {rect ? (
        <div
          onClick={stop}
          style={{
            position: 'absolute',
            top: rect.top - PAD,
            left: rect.left - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
            borderRadius: 12,
            boxShadow: '0 0 0 9999px rgba(0,0,0,.72)',
            outline: `2px solid ${NEON}`,
            outlineOffset: 2,
            transition: 'top .2s, left .2s, width .2s, height .2s',
            pointerEvents: 'auto',
          }}
        />
      ) : (
        <div onClick={stop} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.72)' }} />
      )}

      {/* Tooltip card */}
      <div
        role="dialog"
        aria-label="Site tour"
        style={{
          position: 'absolute',
          top: ttTop,
          left: ttLeft,
          width: TT_W,
          background: '#101017',
          border: '1px solid rgba(255,255,255,.14)',
          borderRadius: 12,
          boxShadow: '0 16px 48px rgba(0,0,0,.5)',
          padding: '14px 16px 12px',
          color: '#f0f0f5',
          pointerEvents: 'auto',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: '.6rem', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: NEON }}>
            Site tour · {idx + 1}/{steps.length}
          </span>
          <button
            type="button"
            onClick={stop}
            aria-label="Close tour"
            style={{ background: 'none', border: 'none', color: '#9aa0b4', fontSize: 18, lineHeight: 1, cursor: 'pointer', padding: 2 }}
          >
            &times;
          </button>
        </div>
        <div style={{ fontSize: '.95rem', fontWeight: 700, marginBottom: 4 }}>{step.title}</div>
        <div style={{ fontSize: '.82rem', lineHeight: 1.5, color: 'rgba(235,235,245,.75)' }}>{step.body}</div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 14 }}>
          <button
            type="button"
            onClick={stop}
            style={{ background: 'none', border: 'none', color: '#8a8f9e', fontSize: '.72rem', fontWeight: 600, cursor: 'pointer', padding: 2 }}
          >
            Skip tour
          </button>
          <div style={{ display: 'flex', gap: 8 }}>
            {idx > 0 && (
              <button
                type="button"
                onClick={() => setIdx((i) => Math.max(0, i - 1))}
                style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.2)', color: '#f0f0f5', borderRadius: 8, padding: '.4rem .8rem', fontSize: '.78rem', fontWeight: 700, cursor: 'pointer' }}
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={() => (isLast ? stop() : setIdx((i) => Math.min(steps.length - 1, i + 1)))}
              style={{ background: NEON, border: 'none', color: '#04121a', borderRadius: 8, padding: '.4rem .9rem', fontSize: '.78rem', fontWeight: 800, cursor: 'pointer' }}
            >
              {isLast ? 'Done' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ─────────────────────────────────────────────────────────────────────────────

const DAY = 86400000;

// "Take a tour" pill shown next to the account menu for the first 30 days after
// signup, with an ✕ to dismiss it for good. Clicking it fires the same event the
// Account Settings button uses.
export function SiteTourLauncher() {
  const { user } = useAuth();
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    if (!user) { setHidden(true); return; }
    const role = user.role as string | undefined;
    const toured = role === 'dj' || role === 'teammate' || role === 'host';
    if (!toured) { setHidden(true); return; }
    const created = (user as unknown as { created_at?: string }).created_at;
    const withinWindow = created ? Date.now() - new Date(created).getTime() < 30 * DAY : true;
    let dismissed = false;
    try { dismissed = localStorage.getItem(`gdc_tour_pill_dismissed_${user.id}`) === '1'; } catch { /* ignore */ }
    setHidden(!withinWindow || dismissed);
  }, [user]);

  if (hidden) return null;

  const dismiss = () => {
    try { if (user) localStorage.setItem(`gdc_tour_pill_dismissed_${user.id}`, '1'); } catch { /* ignore */ }
    setHidden(true);
  };

  return (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', gap: 2, border: `1px solid ${NEON}`, borderRadius: 999, padding: '2px 2px 2px 10px', background: 'rgba(0,224,164,.08)' }}
    >
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent(START_EVENT))}
        style={{ background: 'none', border: 'none', color: NEON, fontFamily: 'var(--body)', fontSize: '.72rem', fontWeight: 700, cursor: 'pointer', padding: '2px 4px', whiteSpace: 'nowrap' }}
      >
        Take a tour
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss tour prompt"
        style={{ background: 'none', border: 'none', color: '#9aa0b4', fontSize: 15, lineHeight: 1, cursor: 'pointer', padding: '2px 6px' }}
      >
        &times;
      </button>
    </span>
  );
}
