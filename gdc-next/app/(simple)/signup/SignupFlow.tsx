'use client';

// Signup page.
// Mirrors vanilla signup.html flow:
//   1. Account type selector (DJ / Host / Venue)
//   2. Type-specific form with:
//      - Real-time slug availability check + alternative suggestions (DJ + Venue)
//      - ZIP-code → city/state autofill via Nominatim (DJ + Venue)
//   3. Success screen ("Check your email") with token-based verification email
//
// HOSTS HAVE NO PASSWORD. The host form offers phone or email, and either
// way it's a 6-digit code — see HostCodeSignup.tsx. DJ and Venue signup are
// untouched: they still use email + password, because they're in the app
// daily and their browser remembers it.
//
// QUERY PARAMS (booking-claim flow):
//   ?email=<addr>            — prefill the email field
//   ?claim_booking=<bookId>  — auto-route to Host signup, lock email, and stash
//                              the booking id in localStorage so AuthProvider
//                              can link the booking to the user once verified.

import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Turnstile, type TurnstileHandle } from '@/components/Turnstile';
import {
  COUNTRIES,
  TRAVEL_DISTANCES,
  generateDjAlternatives,
  generateVenueAlternatives,
  makeSlug,
  type AccountType,
  type DjType,
} from './helpers';
import { TIERS } from '@/lib/access';
import { SlugInput, type SlugStatus } from './SlugInput';
import { ZipLookup } from './ZipLookup';
import HostCodeSignup from './HostCodeSignup';
import { isFullName } from '@/lib/fullName';
import styles from './signup.module.css';

// localStorage key used by AuthProvider to claim the booking after the
// new account verifies + logs in. Must match the key AuthProvider reads.
const PENDING_BOOKING_CLAIM_KEY = 'gdc_pending_booking_claim';

// Plan options for the DJ signup form. Everyone starts on Free; picking a paid
// tier (or entering a promo code) routes them to /subscribe after signup to set
// it up. Values match the access tiers (0 Free … 4 Enterprise); labels show the
// live price for the chosen billing interval, pulled from the TIERS table.
const PLAN_VALUES = [0, 1, 2, 3, 4] as const;
function planOptionLabel(v: number): string {
  if (v === 0) return 'Free';
  const t = TIERS[v as 1 | 2 | 3 | 4];
  return `${t.label} — $${t.monthlyPrice.toFixed(2)}/mo or $${t.yearlyPrice.toFixed(2)}/yr`;
}

type Screen = 'type-select' | 'dj' | 'host' | 'venue' | 'success';

interface SuccessInfo {
  email: string;
  role: AccountType;
  slug: string | null;
  userId: string | null;
}

// Account-type badge that doubles as a subtle dropdown for switching to a
// different account type within signup. Shows the current type with a small
// down-arrow; clicking reveals the other two types in a tiny menu. Used
// inside each role-specific form so the user can hop between DJ / Host /
// Venue signups without going back to the choice screen.
function TypeBadge({
  current,
  onSwitch,
}: {
  current: 'dj' | 'host' | 'venue';
  onSwitch: (next: 'dj' | 'host' | 'venue') => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const labels: Record<'dj' | 'host' | 'venue', string> = {
    dj: 'DJ Account',
    host: 'Party / Event Host Account',
    venue: 'Venue Account',
  };
  const icons: Record<'dj' | 'host' | 'venue', React.ReactNode> = {
    dj: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    ),
    host: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
      </svg>
    ),
    venue: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 21h18M5 21V7l8-4 8 4v14M9 9v.01M13 9v.01M17 9v.01M9 13v.01M13 13v.01M17 13v.01M9 17v.01M13 17v.01M17 17v.01" />
      </svg>
    ),
  };
  const variantClass =
    current === 'host' ? styles.formTypeLabelHost
    : current === 'venue' ? styles.formTypeLabelVenue
    : '';
  // Venue accounts are hidden at launch — not offered in the switcher. To
  // bring them back, drop 'venue' from HIDDEN_TYPES below (and re-add the Venue
  // button in TypeSelect). Everything else for venue signup is still wired up.
  const HIDDEN_TYPES: ReadonlyArray<'dj' | 'host' | 'venue'> = ['venue'];
  const others = (['dj', 'host', 'venue'] as const).filter(
    (t) => t !== current && !HIDDEN_TYPES.includes(t),
  );

  return (
    <div ref={wrapRef} className={styles.typeBadgeWrap}>
      <button
        type="button"
        className={`${styles.formTypeLabel} ${variantClass} ${styles.typeBadgeBtn}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {icons[current]}
        {labels[current]}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={styles.typeBadgeChev} aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open && (
        <div className={styles.typeBadgeMenu} role="listbox">
          {others.map((t) => (
            <button
              key={t}
              type="button"
              className={styles.typeBadgeOption}
              onClick={() => { setOpen(false); onSwitch(t); }}
            >
              {icons[t]}
              <span>{labels[t]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// The signup flow WITHOUT the page's own chrome — just the account-type
// chooser and the three role forms. Extracted so the header's AuthModal can
// show the EXACT same signup, chooser and all, in a popup, rather than a
// second copy that drifts. The /signup page renders this inside its logo /
// tabs / links; the modal renders it bare.
//
// onDone — modal only. The host path ends signed in; with onDone set,
// HostCodeSignup closes the popup instead of navigating. DJ and Venue still
// finish on the inline "check your email" success screen, page or modal alike.
//
// onScreenChange — lets the page hide its tabs and divider on the success
// screen, which it did back when it owned this state.
export function SignupFlow({
  onDone,
  onScreenChange,
}: {
  onDone?: () => void;
  onScreenChange?: (screen: Screen) => void;
}) {
  // Start with NO screen resolved. The mount effect below reads the URL and
  // picks the screen synchronously on first mount. Rendering nothing until then
  // means a deep link (e.g. a homepage pricing card → ?type=dj) opens straight
  // on the DJ form, instead of flashing the DJ/Host chooser for a frame while
  // the effect runs. The chooser only ever shows when it's the real
  // destination. On the server this renders empty too, so the prerendered HTML
  // never contains the chooser.
  const [screen, setScreen] = useState<Screen | null>(null);
  const [success, setSuccess] = useState<SuccessInfo | null>(null);
  // URL-param state (read once on mount; SSR-safe because we're in 'use client').
  const [prefillEmail, setPrefillEmail] = useState<string>('');
  const [lockedEmail, setLockedEmail] = useState<boolean>(false);
  // DJ type preselected from a landing deep link (?type=dj&dj=mobile|club).
  const [initialDjType, setInitialDjType] = useState<DjType | null>(null);
  // Plan + billing interval preselected from a homepage pricing card
  // (?type=dj&plan=1..4&interval=monthly|yearly).
  const [initialPlan, setInitialPlan] = useState<number>(0);
  const [initialBilling, setInitialBilling] = useState<'monthly' | 'yearly'>('monthly');

  // Mirror the screen up so the page can hide/show its chrome. Skip the initial
  // null (nothing resolved yet) so the page doesn't react to a non-screen.
  useEffect(() => { if (screen) onScreenChange?.(screen); }, [screen, onScreenChange]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const email = params.get('email') || '';
    const claimBookingId = params.get('claim_booking') || '';
    // Landing "Sign up as a Mobile/Club DJ" deep links.
    const acctType = params.get('type') || '';
    const djPre = params.get('dj') || '';
    if (email) setPrefillEmail(email);
    // If we have a claim_booking, this is the host-invite flow:
    //   - Auto-route to the host form (skip the type chooser).
    //   - Lock the email field so the host can't accidentally use a
    //     different address than the one the booking is keyed against.
    //   - Stash the booking id so the post-verify hook can claim it.
    if (claimBookingId) {
      setLockedEmail(true);
      setScreen('host');
      try {
        window.localStorage.setItem(PENDING_BOOKING_CLAIM_KEY, claimBookingId);
      } catch {
        // localStorage unavailable (private mode etc.) — fall back to losing
        // the claim. The DJ can resend the email if needed.
      }
    } else if (acctType === 'dj') {
      // Deep link from the marketing homepage's flow cards: skip the type
      // chooser, land on the DJ form, and preselect the DJ type when given.
      if (djPre === 'mobile' || djPre === 'club') setInitialDjType(djPre);
      // A pricing card also carries the plan + interval it was clicked on so
      // the DJ form opens with that plan (and toggle) already chosen.
      const planNum = parseInt(params.get('plan') || '', 10);
      if (planNum >= 1 && planNum <= 4) setInitialPlan(planNum);
      const intv = params.get('interval');
      if (intv === 'monthly' || intv === 'yearly') setInitialBilling(intv);
      setScreen('dj');
    } else {
      // Booking-flow signup: when the user arrived from BookingLoginGate
      // (?redirect=/<slug>?date=YYYY-MM-DD&book=1), the intent is obvious —
      // they're trying to book a DJ, so they're a host. Skip the choice
      // screen and drop them straight on the host form.
      const intent = parseBookingIntent();
      if (intent.bookingDjSlug && intent.bookingDate) {
        setScreen('host');
      } else {
        // No deep link — the normal signup: show the account-type chooser.
        setScreen('type-select');
      }
    }
  }, []);

  return (
    <>
      {screen === 'type-select' && <TypeSelect onSelect={setScreen} />}
      {screen === 'dj' && (
        <DjForm
          onBack={() => setScreen('type-select')}
          onSwitchType={(t) => setScreen(t)}
          onSuccess={(info) => { setSuccess(info); setScreen('success'); }}
          initialDjType={initialDjType}
          initialPlan={initialPlan}
          initialBilling={initialBilling}
        />
      )}
      {/* Host signup ends signed in. On the page it navigates; in the modal
          onDone closes the popup instead (threaded down to HostCodeSignup). */}
      {screen === 'host' && (
        <HostForm
          onBack={() => setScreen('type-select')}
          onSwitchType={(t) => setScreen(t)}
          prefillEmail={prefillEmail}
          lockedEmail={lockedEmail}
          onDone={onDone}
        />
      )}
      {screen === 'venue' && (
        <VenueForm
          onBack={() => setScreen('type-select')}
          onSwitchType={(t) => setScreen(t)}
          onSuccess={(info) => { setSuccess(info); setScreen('success'); }}
        />
      )}
      {screen === 'success' && success && <SuccessScreen info={success} onDone={onDone} />}
    </>
  );
}

// The full signup page body — logo, tabs, the flow, and the footer links.
// This lives here (a normal module, not page.tsx) so it can sit beside
// SignupFlow, which the header modal also imports. page.tsx is now a one-line
// wrapper that renders this. It could NOT stay in page.tsx: Next.js 15 rejects
// any named export from a page file except its own reserved config fields, and
// SignupFlow had to be a named export for the modal to reach it.
export function SignupPageBody() {
  // A mirror of SignupFlow's screen, used ONLY to hide the tabs and divider on
  // the success screen — exactly what this component did when it owned the
  // state. SignupFlow is authoritative; this just follows it.
  const [screen, setScreen] = useState<Screen>('type-select');

  return (
    <div className={styles.body}>
      <div className={styles.container}>
        <div className={styles.closeRow}>
          <Link href="/" className={styles.closeX} aria-label="Close and return home">✕</Link>
        </div>
        {/* Hidden on the success screen — the "Check your email" card is its own
            heading, so the wordmark above it is just noise there. */}
        {screen !== 'success' && (
          <div className={styles.logo}>
            <Link href="/">
              <h1>GLOBAL DJ CONNECT</h1>
            </Link>
            <p className={styles.tagline}>Directory &amp; Booking</p>
          </div>
        )}

        {screen !== 'success' && (
          <div className={styles.tabs}>
            <Link href="/login" className={styles.tab}>Login</Link>
            <button className={`${styles.tab} ${styles.active}`} type="button">Sign Up</button>
          </div>
        )}

        <SignupFlow onScreenChange={setScreen} />

        {screen !== 'success' && (
          <>
            <div className={styles.divider}>
              Already have an account? <Link href="/login">Log in</Link>
            </div>
            <div className={styles.contactLink}>
              <Link href="/contact">Contact Us</Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// TYPE SELECT SCREEN
// ──────────────────────────────────────────────────────────────────────────

function TypeSelect({ onSelect }: { onSelect: (s: Screen) => void }) {
  return (
    <>
      <div className={styles.acctTypeQuestion}>What kind of account?</div>
      <div className={styles.acctTypeList}>
        <button
          type="button"
          className={styles.acctTypeBtn}
          onClick={() => onSelect('dj')}
        >
          <div className={styles.acctTypeIcon}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
          </div>
          <div className={styles.acctTypeInfo}>
            <div className={styles.acctTypeName}>DJ <span className={styles.acctTypeFree}>FREE</span></div>
            <div className={styles.acctTypeDesc}>Get listed in the directory &amp; accept bookings</div>
          </div>
          <svg className={styles.acctTypeArrow} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>

        <button
          type="button"
          className={styles.acctTypeBtn}
          onClick={() => onSelect('host')}
        >
          <div className={styles.acctTypeIcon}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </div>
          <div className={styles.acctTypeInfo}>
            <div className={styles.acctTypeName}>Party / Event Host <span className={styles.acctTypeFree}>FREE</span></div>
            <div className={styles.acctTypeDesc}>Find &amp; book DJs for your events</div>
          </div>
          <svg className={styles.acctTypeArrow} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>

        {/* Venue account — HIDDEN AT LAUNCH. Venues aren't onboarding yet, so
            the option is removed from the chooser (and from the TypeBadge
            switcher above). The VenueForm and 'venue' routing below are left
            intact; restore this button and drop 'venue' from HIDDEN_TYPES to
            turn it back on.

        <button
          type="button"
          className={styles.acctTypeBtn}
          onClick={() => onSelect('venue')}
        >
          <div className={styles.acctTypeIcon}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <polyline points="9 22 9 12 15 12 15 22" />
            </svg>
          </div>
          <div className={styles.acctTypeInfo}>
            <div className={styles.acctTypeName}>Venue <span className={styles.acctTypeFree}>FREE</span></div>
            <div className={styles.acctTypeDesc}>Add your venue, list opening spots, &amp; book DJs</div>
          </div>
          <svg className={styles.acctTypeArrow} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
        */}
      </div>
    </>
  );
}

// The terms/privacy consent, required before any account is created. Same
// markup on every signup form so the agreement reads identically wherever the
// account is made. Links open in a new tab so a half-filled form isn't lost.
export function ConsentCheckbox({
  id, checked, onChange, error = false,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  // When true (submitted without accepting), highlight the whole consent line
  // in red so it's obvious what's blocking, not just the banner up top.
  error?: boolean;
}) {
  const showError = error && !checked;
  return (
    <label
      htmlFor={id}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: '.55rem',
        margin: '0 0 1rem', color: showError ? 'var(--error,#ff6b6b)' : 'var(--muted,#8a8aa0)', fontSize: '.78rem',
        lineHeight: 1.5, cursor: 'pointer',
        ...(showError ? { border: '1px solid var(--error,#ff6b6b)', borderRadius: 8, padding: '.6rem .7rem' } : {}),
      }}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ marginTop: '.15rem', flex: '0 0 auto', cursor: 'pointer', accentColor: showError ? 'var(--error,#ff6b6b)' : undefined }}
      />
      <span>
        I agree to the{' '}
        <Link href="/terms" target="_blank" style={{ color: showError ? 'var(--error,#ff6b6b)' : 'var(--neon,#00e0a4)', textDecoration: 'underline' }}>Terms &amp; Conditions</Link>
        {' '}and{' '}
        <Link href="/privacy" target="_blank" style={{ color: showError ? 'var(--error,#ff6b6b)' : 'var(--neon,#00e0a4)', textDecoration: 'underline' }}>Privacy Policy</Link>.
      </span>
    </label>
  );
}

// Small check mark that lives inside a text field. Grey while the field doesn't
// yet have valid input, neon-green once it does — a quiet "this one's good"
// cue as the person fills the form out. Purely decorative (aria-hidden,
// pointer-events none); real validation still happens on submit.
//
// Wrap the input in <span className={styles.fieldWithCheck}> (position:relative)
// and add a little right padding to the input so text doesn't run under it.
function FieldCheck({ ok }: { ok: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke={ok ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,0.28)'}
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{
        position: 'absolute',
        right: 12,
        top: 'calc(50% + 2px)',
        transform: 'translateY(-50%)',
        pointerEvents: 'none',
        transition: 'stroke .15s ease',
      }}
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

// Email shape check — same loose rule used elsewhere for the field cue.
const EMAIL_OK = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className={styles.formBack} onClick={onClick}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M19 12H5M12 19l-7-7 7-7" />
      </svg>
      Back
    </button>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Helper: trigger token-based verification email after a successful signUp.
// Calls our /api/signup-send-verification route which generates a token,
// stores it in email_verification_tokens, and emails the user a link.
// ──────────────────────────────────────────────────────────────────────────
// Parses a booking intent out of the ?redirect= param, if present.
// BookingLoginGate sends users to signup with
//   ?redirect=/<slug>?date=YYYY-MM-DD&book=1
// We pull the slug + date so the confirmation email can include a
// "Continue your booking" link. Returns nulls when there's no booking
// redirect (normal signups).
function parseBookingIntent(): { bookingDjSlug: string | null; bookingDate: string | null } {
  if (typeof window === 'undefined') return { bookingDjSlug: null, bookingDate: null };
  try {
    const redirect = new URLSearchParams(window.location.search).get('redirect');
    if (!redirect) return { bookingDjSlug: null, bookingDate: null };
    // redirect looks like "/<slug>?date=YYYY-MM-DD&book=1" (possibly encoded)
    const decoded = decodeURIComponent(redirect);
    const qIndex = decoded.indexOf('?');
    if (qIndex === -1) return { bookingDjSlug: null, bookingDate: null };
    const path = decoded.slice(0, qIndex);
    const query = new URLSearchParams(decoded.slice(qIndex + 1));
    const date = query.get('date');
    const slug = path.replace(/^\//, '').split('/')[0] || null;
    const validDate = !!date && /^\d{4}-\d{2}-\d{2}$/.test(date);
    if (!slug || !validDate) return { bookingDjSlug: null, bookingDate: null };
    return { bookingDjSlug: slug, bookingDate: date };
  } catch {
    return { bookingDjSlug: null, bookingDate: null };
  }
}

async function triggerSignupVerification(
  userId: string,
  email: string,
  role: AccountType,
  slug: string | null,
  // When the signup is heading straight to a PAID checkout, don't auto-grant
  // the live free-month sale comp — the DJ is paying for a plan, so a free
  // trial shouldn't stack on top (and a Pro-tier free sale must not leak a free
  // month onto a Premium Pro purchase). Server only ever uses this to SKIP the
  // grant, never to enable one, so it's safe to take from the client.
  skipFreeGrant = false,
) {
  const { bookingDjSlug, bookingDate } = parseBookingIntent();
  const payload = JSON.stringify({ user_id: userId, email, role, slug, bookingDjSlug, bookingDate, skipFreeGrant });
  try {
    // Prefer sendBeacon: the browser dispatches it IMMEDIATELY and guarantees
    // delivery even if the page navigates right after (a paid-plan signup jumps
    // to /subscribe for checkout). A plain fetch gets aborted by that navigation,
    // which is why the email was only arriving later. Same-origin JSON, so no
    // CORS preflight. Falls back to a keepalive fetch where sendBeacon is absent.
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon('/api/signup-send-verification', blob)) return;
    }
    const res = await fetch('/api/signup-send-verification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    });
    if (!res.ok) {
      console.warn('[signup] verification email request failed:', res.status);
    }
  } catch (e) {
    console.warn('[signup] verification email exception:', e);
  }
}

// ──────────────────────────────────────────────────────────────────────────
// DJ FORM
// ──────────────────────────────────────────────────────────────────────────

function DjForm({ onBack, onSwitchType, onSuccess, initialDjType, initialPlan = 0, initialBilling = 'monthly' }: {
  onBack: () => void;
  onSwitchType: (t: 'dj' | 'host' | 'venue') => void;
  onSuccess: (info: SuccessInfo) => void;
  // Preselected DJ type from a landing deep link; null when arriving normally.
  initialDjType?: DjType | null;
  // Preselected plan + billing interval from a homepage pricing card.
  initialPlan?: number;
  initialBilling?: 'monthly' | 'yearly';
}) {
  const supabase = createClient();
  // Turnstile token for Supabase's account-wide bot protection (sign-up).
  const turnstile = useRef<TurnstileHandle>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [djType, setDjType] = useState<DjType | null>(initialDjType ?? null);
  // Toggles the "?" explainer next to the DJ-type selector.
  const [typeHelpOpen, setTypeHelpOpen] = useState(false);
  const [name, setName] = useState('');
  // The slug shown in the URL input. Auto-derived from `name` until the user
  // either edits it directly or picks an alternative.
  const [slug, setSlug] = useState('');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [slugStatus, setSlugStatus] = useState<SlugStatus>('idle');

  const [country, setCountry] = useState('United States');
  const [zip, setZip] = useState('');
  const [city, setCity] = useState('');
  const [stateRegion, setStateRegion] = useState('');
  const [travel, setTravel] = useState('');
  // Plan choice (default Free, or the plan clicked on a homepage pricing card),
  // billing interval, + optional promo code.
  const [plan, setPlan] = useState(initialPlan);
  const [billing, setBilling] = useState<'monthly' | 'yearly'>(initialBilling);
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoCode, setPromoCode] = useState('');
  // Live preview of an entered code (comp or discount) so the price updates.
  const [promoInfo, setPromoInfo] = useState<
    { type: 'comp' | 'discount'; percentOff?: number; appliesTo?: 'monthly' | 'yearly' | 'both'; months?: number; tier?: number; tierLabel?: string; description?: string } | null
  >(null);
  // Why an entered code was rejected, so we can tell the person instead of
  // silently ignoring it (expired, hit its usage limit, switched off, or typo'd).
  const [promoError, setPromoError] = useState<string | null>(null);
  async function previewPromo() {
    const c = promoCode.trim().toUpperCase();
    if (!c) { setPromoInfo(null); setPromoError(null); return; }
    try {
      const res = await fetch('/api/promo-preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }),
      });
      const d = await res.json();
      if (d.ok) { setPromoInfo(d); setPromoError(null); return; }
      setPromoInfo(null);
      setPromoError(
        d.reason === 'expired' ? 'This code has expired, so it can’t be applied.'
        : d.reason === 'limit' ? 'This code has reached its usage limit and can no longer be used.'
        : d.reason === 'inactive' ? 'This code is no longer active.'
        : 'That code isn’t valid. Double-check it and try again.'
      );
    } catch { setPromoInfo(null); setPromoError(null); }
  }
  // Live site-wide sales (no code needed). The price line below folds these in
  // so a running sale — e.g. "first month free" — shows on signup exactly like
  // it does on the homepage and /subscribe. percentSales discount the price;
  // a free sale gives the granted plan its first month(s) free.
  const [salePercents, setSalePercents] = useState<{ percentOff: number; appliesTo: 'monthly' | 'yearly' | 'both' }[]>([]);
  const [saleFree, setSaleFree] = useState<{ tier: number; tierLabel: string; months: number } | null>(null);
  useEffect(() => {
    fetch('/api/site-sale')
      .then((r) => r.json())
      .then((d) => {
        setSalePercents(Array.isArray(d.percentSales) ? d.percentSales : []);
        setSaleFree(d.freeSale ?? null);
      })
      .catch(() => {});
  }, []);
  // Must accept the Terms & Privacy Policy before an account can be created.
  const [agreed, setAgreed] = useState(false);
  // Consent notice shown UNDER the checkbox at the bottom, not in the top error slot.
  const [consentError, setConsentError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Sync slug from name unless the user has manually edited it
  function handleNameChange(newName: string) {
    setName(newName);
    if (!slugManuallyEdited) {
      const derived = makeSlug(newName);
      setSlug(derived);
    }
  }
  function handleSlugChange(newSlug: string) {
    setSlugManuallyEdited(true);
    setSlug(newSlug);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!djType) {
      setError('Please select your DJ type');
      return;
    }
    if (!travel) {
      setError("Please select how far you're willing to travel");
      return;
    }
    if (!name.trim() || !email.trim() || !password) {
      setError('Please fill in all required fields.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (!zip.trim()) {
      setError('Please enter your ZIP / postal code.');
      return;
    }
    if (!slug) {
      setError('Please enter a name so we can create your profile URL.');
      return;
    }
    if (slugStatus === 'taken') {
      setError('That URL is taken. Please pick an available alternative.');
      return;
    }
    if (slugStatus === 'checking') {
      setError('Still checking URL availability — please wait a moment.');
      return;
    }
    if (!agreed) {
      setConsentError(true);
      return;
    }
    setConsentError(false);

    setSubmitting(true);
    try {
      const emailLower = email.toLowerCase().trim();
      const travelVal = travel === 'worldwide' ? 'worldwide' : (parseInt(travel, 10) || null);

      // Cross-account guard. A host who signed up by PHONE has no email identity
      // in Supabase auth, so auth.signUp below won't see a conflict — but their
      // email lives on their profile (contact_email). Without this check they'd
      // get a SECOND account on an email that already belongs to someone. The
      // lookup-identifier route checks auth AND the profile email, so it catches
      // exactly that case. Network/route failure falls through to signUp, which
      // still runs Supabase's own duplicate check.
      try {
        const chk = await fetch('/api/auth/lookup-identifier', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: emailLower }),
        });
        if (chk.ok) {
          const info = (await chk.json().catch(() => ({}))) as { found?: boolean };
          if (info?.found) {
            throw new Error('An account with this email already exists. Please log in instead.');
          }
        }
      } catch (dupe) {
        if (dupe instanceof Error && /already exists/i.test(dupe.message)) throw dupe;
      }

      const captchaToken = await turnstile.current?.getToken();
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: emailLower,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/account-settings?emailverified=1`,
          captchaToken,
          data: {
            role: 'dj',
            name,
            slug,
            dj_type: djType,
            country,
            city,
            state: stateRegion,
            travel_distance: travel,
            zip,
          },
        },
      });
      turnstile.current?.reset();

      if (signUpError) {
        if (/already registered|already been registered|User already/i.test(signUpError.message)) {
          throw new Error('An account with this email already exists. Please log in instead.');
        }
        if (/duplicate key.*slug/i.test(signUpError.message)) {
          throw new Error('That URL was just taken. Please pick another.');
        }
        throw signUpError;
      }
      if (signUpData?.user?.identities && signUpData.user.identities.length === 0) {
        throw new Error('An account with this email already exists. Please log in instead.');
      }

      if (signUpData?.user?.id) {
        await supabase.from('users').upsert({
          id: signUpData.user.id,
          role: 'dj',
          name,
          slug,
          dj_type: djType,
          country,
          city,
          state: stateRegion,
          travel_distance: travelVal,
          zip,
          email_verified: false,
          signup_method: 'email',
          // Mobile DJs default to ALL 12 party types selected so they're
          // bookable for every event type out of the gate. Persisted to the
          // DB (not just a UI default) so the public booking form's event-type
          // dropdown is populated immediately. Club DJs get none (genres are
          // opt-in). Order matches the editor default in UpdateDjProfileClient.
          event_types: djType === 'mobile'
            ? 'weddings,corporate,birthday,anniversary,graduation,sweet16,quinceanera,mitzvah,reunion,holiday,school,community,other'
            : null,
        } as unknown as never, { onConflict: 'id' });
      }

      // Decide the post-signup route FIRST so we can tell the verification/grant
      // endpoint whether this is a paid checkout.
      // freeCovers: a live FREE sale covers the plan they picked (its granted
      // tier is that plan or better) → their first month is free, no card, and
      // they land on the success screen (the server grants the comp).
      const freeCovers = !!saleFree && plan > 0 && saleFree.tier >= plan;
      const codeVal = promoCode.trim().toUpperCase();

      if (signUpData?.user?.id) {
        // Fire-and-forget the verification email (sendBeacon → immediate). It
        // carries skipFreeGrant to control the site-wide free-month comp.
        //
        // GRANT ONLY WHEN THE PERSON PICKED THE PROMOTED PAID PLAN (freeCovers).
        // The free sale is a "first month free on <plan>" offer, not a blanket
        // Pro giveaway — so someone who deliberately chose the FREE plan is NOT
        // bumped to Pro, and a paid checkout (not covered by the sale) doesn't
        // get it either. Only freeCovers → grant; everything else skips.
        triggerSignupVerification(signUpData.user.id, emailLower, 'dj', slug, !freeCovers);
      }

      // A typed COMP code grants free access with NO card — redeem it right here
      // and send them straight to their profile, instead of bouncing to
      // /subscribe and making them paste the same code in again. A DISCOUNT code
      // still needs a paid checkout, so it falls through to /subscribe below.
      // (The redeem endpoint also returns type:'discount' for discount codes
      // without consuming anything, so this call is safe for both.)
      if (codeVal) {
        try {
          const res = await fetch('/api/comp-codes/redeem', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: codeVal }),
          });
          const j = await res.json().catch(() => ({} as { type?: string }));
          if (res.ok && j?.type === 'comp') {
            onSuccess({ email: emailLower, role: 'dj', slug, userId: signUpData?.user?.id ?? null });
            return;
          }
        } catch {
          /* fall through to /subscribe — they can paste the code there */
        }
      }

      // A paid plan (not free-covered) or a discount code → head to /subscribe
      // to pay. DON'T grant the free-month comp (no stacking; a Pro-tier free
      // sale must not free-month a Premium Pro purchase).
      const goingToPaidCheckout = !freeCovers && (plan > 0 || !!codeVal);
      if (goingToPaidCheckout) {
        const q = new URLSearchParams();
        if (plan > 0) { q.set('plan', String(plan)); q.set('interval', billing); }
        if (codeVal) q.set('code', codeVal);
        window.location.href = `/subscribe?${q.toString()}`;
        return;
      }

      onSuccess({ email: emailLower, role: 'dj', slug, userId: signUpData?.user?.id ?? null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Signup failed';
      setError(msg);
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <BackButton onClick={onBack} />
      <TypeBadge current="dj" onSwitch={onSwitchType} />

      {error && <div className={`${styles.alert} ${styles.alertError}`}>{error}</div>}
      {consentError && !agreed && (
        <div className={`${styles.alert} ${styles.alertError}`}>
          Please accept the Terms &amp; Conditions and Privacy Policy to continue.
        </div>
      )}

      <div className={styles.formGroup}>
        <label htmlFor="dj-email">Email Address</label>
        <span style={{ position: 'relative', display: 'block' }}>
          <input
            id="dj-email"
            type="email"
            placeholder="your@email.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
            style={{ paddingRight: '2.2rem' }}
          />
          <FieldCheck ok={EMAIL_OK(email)} />
        </span>
      </div>

      <div className={styles.formGroup}>
        <label htmlFor="dj-password">Password</label>
        <span style={{ position: 'relative', display: 'block' }}>
          <input
            id="dj-password"
            type="password"
            placeholder="Minimum 8 characters"
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="new-password"
            style={{ paddingRight: '2.2rem' }}
          />
          <FieldCheck ok={password.length >= 8} />
        </span>
      </div>

      <div className={styles.formGroup}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          Type
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <button
              type="button"
              aria-label="What does DJ type do?"
              aria-expanded={typeHelpOpen}
              onClick={() => setTypeHelpOpen((v) => !v)}
              style={{
                width: 16, height: 16, borderRadius: '50%', border: '1px solid rgba(0,224,164,.6)',
                background: 'transparent', color: 'var(--neon,#00e0a4)', fontSize: 11, fontWeight: 700,
                lineHeight: 1, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              ?
            </button>
            {typeHelpOpen && (
              <span
                role="tooltip"
                style={{
                  position: 'absolute', top: 'calc(100% + 8px)', left: 0, zIndex: 20, width: 260,
                  background: '#101017', border: '1px solid rgba(0,224,164,.4)', borderRadius: 10,
                  boxShadow: '0 12px 32px rgba(0,0,0,.5)', padding: '10px 30px 12px 12px',
                  fontSize: '.78rem', lineHeight: 1.5, fontWeight: 400, letterSpacing: 0, textTransform: 'none',
                  color: 'rgba(235,235,245,.85)',
                }}
              >
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setTypeHelpOpen(false); }}
                  aria-label="Close"
                  style={{
                    position: 'absolute', top: 6, right: 8, background: 'none', border: 'none',
                    color: '#9aa0b4', fontSize: 16, lineHeight: 1, cursor: 'pointer', padding: 2,
                  }}
                >
                  &times;
                </button>
                Your DJ type shapes the whole account. <b style={{ color: '#fff' }}>Mobile DJs</b> book
                events via packages, while <b style={{ color: '#fff' }}>Club/Bar DJs</b> book with specific
                equipment requirements and a choice of flat or hourly rate.
              </span>
            )}
          </span>
        </label>
        <div className={styles.typeBtnGroup}>
          <button
            type="button"
            className={`${styles.typeBtn} ${djType === 'mobile' ? styles.typeBtnSelected : ''}`}
            onClick={() => setDjType('mobile')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 18V5l12-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
            Mobile DJ
          </button>
          <button
            type="button"
            className={`${styles.typeBtn} ${djType === 'club' ? styles.typeBtnSelected : ''}`}
            onClick={() => setDjType('club')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <polyline points="9 22 9 12 15 12 15 22" />
            </svg>
            Club / Bar DJ
          </button>
        </div>
        <p style={{ margin: '8px 2px 0', fontSize: '.72rem', lineHeight: 1.45, color: 'var(--muted,#8a8aa0)' }}>
          DJ Type is locked once your account is created.
        </p>
      </div>

      <div className={styles.formGroup}>
        <label htmlFor="dj-name">
          {djType === 'mobile' ? 'Company Name' : djType === 'club' ? 'DJ Name' : 'DJ / Company Name'}
        </label>
        <span style={{ position: 'relative', display: 'block' }}>
          <input
            id="dj-name"
            type="text"
            placeholder={
              djType === 'mobile' ? 'Premier Events LLC' :
              djType === 'club' ? 'DJ Nova' :
              'DJ Nova or Premier Events LLC'
            }
            value={name}
            onChange={(e) => handleNameChange(e.target.value)}
            required
            style={{ paddingRight: '2.2rem' }}
          />
          <FieldCheck ok={name.trim().length > 0} />
        </span>
        {/* Profile URL only appears once they've started typing a name — no
            point showing a URL builder before there's anything to slugify. */}
        {name.trim() !== '' && (
          <SlugInput
            value={slug}
            onChange={handleSlugChange}
            onStatusChange={setSlugStatus}
            generateAlternatives={generateDjAlternatives}
            placeholder="your-url"
          />
        )}
      </div>

      <div className={styles.formGroup}>
        <label htmlFor="dj-country">Country</label>
        <select
          id="dj-country"
          value={country}
          onChange={(e) => setCountry(e.target.value)}
          required
        >
          {COUNTRIES.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
        </select>
      </div>

      <div className={styles.formGroup}>
        <label htmlFor="dj-zip">Zip / Postal Code</label>
        <ZipLookup
          inputId="dj-zip"
          zip={zip}
          country={country}
          onZipChange={setZip}
          onLocationResolved={(c, s) => { setCity(c); setStateRegion(s); }}
          required
        />
      </div>

      <div className={styles.formGroup}>
        <label htmlFor="dj-travel">Distance Willing to Travel</label>
        <select
          id="dj-travel"
          value={travel}
          onChange={(e) => setTravel(e.target.value)}
          required
        >
          <option value="">Select distance...</option>
          {TRAVEL_DISTANCES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </div>

      <div className={styles.formGroup}>
        <label htmlFor="dj-plan">Plan</label>
        <select id="dj-plan" value={plan} onChange={(e) => setPlan(Number(e.target.value))}>
          {PLAN_VALUES.map(v => (
            <option key={v} value={v}>{planOptionLabel(v)}</option>
          ))}
        </select>
        {plan > 0 && (
          <div style={{ display: 'flex', gap: '.5rem', marginTop: '.5rem' }}>
            <button
              type="button"
              onClick={() => setBilling('monthly')}
              style={{ flex: 1, padding: '.55rem', borderRadius: 8, cursor: 'pointer', fontWeight: 700, fontSize: '.85rem',
                border: billing === 'monthly' ? '1px solid var(--neon,#00e0a4)' : '1px solid rgba(255,255,255,.16)',
                background: billing === 'monthly' ? 'rgba(0,224,164,.1)' : 'transparent',
                color: billing === 'monthly' ? 'var(--neon,#00e0a4)' : '#c4c4d4' }}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBilling('yearly')}
              style={{ flex: 1, padding: '.55rem', borderRadius: 8, cursor: 'pointer', fontWeight: 700, fontSize: '.85rem',
                border: billing === 'yearly' ? '1px solid var(--neon,#00e0a4)' : '1px solid rgba(255,255,255,.16)',
                background: billing === 'yearly' ? 'rgba(0,224,164,.1)' : 'transparent',
                color: billing === 'yearly' ? 'var(--neon,#00e0a4)' : '#c4c4d4' }}
            >
              Yearly
            </button>
          </div>
        )}
        {plan > 0 && (() => {
          const dsel = TIERS[plan as 1 | 2 | 3 | 4];
          const base = billing === 'monthly' ? dsel.monthlyPrice : dsel.yearlyPrice;
          const per = billing === 'monthly' ? '/mo' : '/yr';

          // Free-months offer: a typed comp code, OR a live site-wide FREE sale
          // whose granted plan is the one selected. A typed code wins if present.
          let freeTier: number | null = null;
          let freeLabel = '';
          let freeMonths = 0;
          if (promoInfo?.type === 'comp') {
            freeTier = promoInfo.tier ?? plan;
            freeLabel = promoInfo.tierLabel ?? TIERS[freeTier as 1 | 2 | 3 | 4].label;
            freeMonths = promoInfo.months ?? 0;
          } else if (saleFree && saleFree.tier === plan) {
            freeTier = saleFree.tier;
            freeLabel = saleFree.tierLabel;
            freeMonths = saleFree.months;
          }

          // Percent-off: the bigger of a typed discount code (matching interval)
          // and any live percent sale (matching interval). Track the WINNING
          // discount's scope too, so we can say whether it's just the first
          // month / first year or a forever discount (applies_to 'both').
          let pct = 0;
          let pctAppliesTo: 'monthly' | 'yearly' | 'both' = billing;
          if (promoInfo?.type === 'discount' && promoInfo.percentOff && (promoInfo.appliesTo === 'both' || promoInfo.appliesTo === billing)) {
            pct = promoInfo.percentOff;
            pctAppliesTo = promoInfo.appliesTo ?? billing;
          }
          for (const s of salePercents) {
            if ((s.appliesTo === 'both' || s.appliesTo === billing) && s.percentOff > pct) { pct = s.percentOff; pctAppliesTo = s.appliesTo; }
          }
          // 'both' = discount recurs every period → "forever". Otherwise it only
          // hits the first billing period of the chosen interval.
          const pctScope = pctAppliesTo === 'both' ? 'forever' : billing === 'monthly' ? 'first month' : 'first year';

          let node: React.ReactNode;
          if (freeTier != null && freeMonths > 0) {
            // A comp — free access, no card, and it does NOT auto-bill after.
            // So don't show a "then $X" price; that would imply billing kicks in.
            node = (
              <span style={{ color: 'var(--neon,#00e0a4)', fontWeight: 700 }}>
                {freeMonths} month{freeMonths === 1 ? '' : 's'} of {freeLabel} plan FREE
                <span style={{ color: '#8a8a9e', fontWeight: 400, marginLeft: 6 }}>no card required</span>
              </span>
            );
          } else if (pct > 0) {
            const disc = base * (1 - pct / 100);
            node = (
              <span style={{ fontWeight: 700 }}>
                <span style={{ color: 'var(--neon,#00e0a4)' }}>${disc.toFixed(2)}{per}</span>
                <span style={{ color: '#8a8a9e', fontWeight: 400, marginLeft: 6 }}>({pct}% off, {pctScope})</span>
              </span>
            );
          } else {
            node = <span style={{ fontWeight: 700 }}>${base.toFixed(2)}{per}</span>;
          }
          return <div style={{ margin: '.6rem 0 0', fontSize: '1rem', textAlign: 'right' }}>{node}</div>;
        })()}
      </div>

      {!promoOpen ? (
        <button
          type="button"
          onClick={() => setPromoOpen(true)}
          style={{ background: 'none', border: 'none', color: 'var(--neon, #00e0a4)', cursor: 'pointer', fontSize: '.9rem', fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: 3, padding: 0, margin: '0 0 1rem' }}
        >
          + Apply a promo code
        </button>
      ) : (
        <div className={styles.formGroup}>
          <label htmlFor="dj-promo">Promo code</label>
          <div style={{ display: 'flex', gap: '.5rem' }}>
            <input
              id="dj-promo"
              value={promoCode}
              onChange={(e) => { setPromoCode(e.target.value.toUpperCase()); setPromoInfo(null); setPromoError(null); }}
              onBlur={previewPromo}
              placeholder="Enter code"
              style={{ textTransform: 'uppercase', flex: 1, minWidth: 0 }}
            />
            <button
              type="button"
              onClick={previewPromo}
              style={{ flex: '0 0 auto', padding: '0 1.2rem', borderRadius: 8, cursor: 'pointer', fontWeight: 700,
                border: '1px solid var(--neon,#00e0a4)', background: 'rgba(0,224,164,.1)', color: 'var(--neon,#00e0a4)' }}
            >
              Apply
            </button>
          </div>
          <p style={{ fontSize: '.8rem', color: promoError ? '#ff6b6b' : promoInfo ? 'var(--neon,#00e0a4)' : '#8a8a9e', margin: '.35rem 0 0' }}>
            {promoError
              ? promoError
              : promoInfo?.type === 'comp'
                ? `✓ ${promoInfo.description ?? 'Free access'} — applied after signup.`
                : promoInfo?.type === 'discount'
                  ? `✓ ${promoInfo.percentOff}% off — the price above updates for the plans it covers.`
                  : 'We’ll apply it right after you create your account.'}
          </p>
        </div>
      )}

      <ConsentCheckbox
        id="dj-agree"
        checked={agreed}
        onChange={(v) => { setAgreed(v); if (v) setConsentError(false); }}
        error={consentError}
      />

      {/* Invisible bot check (Supabase account-wide protection). */}
      <Turnstile ref={turnstile} appearance="always" />

      <button type="submit" className={styles.submitBtn} disabled={submitting}>
        {submitting ? 'Creating Account...' : 'Create DJ Account'}
      </button>
    </form>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// HOST FORM
//
// The only form with two ways in. Name and Country are shared; below them the
// host picks Phone (a texted code, no password) or Email (what already
// Both halves are HostCodeSignup — kept separate so this component doesn't
// end up with two unrelated submit paths tangled together.
// ──────────────────────────────────────────────────────────────────────────

function HostForm({ onBack, onSwitchType, prefillEmail, lockedEmail, onDone }: {
  onBack: () => void;
  onSwitchType: (t: 'dj' | 'host' | 'venue') => void;
  // Email prefilled from URL (booking-invite flow). When `lockedEmail` is
  // true the email field is readOnly — used when the user arrived via a
  // claim_booking link so we don't pair the booking with a different email.
  prefillEmail?: string;
  lockedEmail?: boolean;
  // Modal use only. When set, HostCodeSignup calls this after the account
  // exists and the session is live, instead of navigating — so the popup can
  // close and leave the person on the page they were on. On the /signup page
  // it's undefined and the host path navigates as before.
  onDone?: () => void;
}) {
  const [name, setName] = useState('');
  /**
   * A problem with the NAME specifically, raised by HostCodeSignup below.
   *
   * It lives up here rather than down there because the field does. An error
   * rendered inside HostCodeSignup lands underneath the email box — below the
   * input it's complaining about — so the reader has to scan past the field,
   * read the message, then track back up to fix it. Here it sits directly
   * above the box and turns the border red, which is where the eye already is.
   */
  const [nameError, setNameError] = useState<string | null>(null);

  // Not asked any more (see sharedFields). Written as null rather than
  // defaulted to 'United States' — a made-up country is worse than an absent
  // one, because later code can't tell the difference between a guess and a
  // fact. If something ever genuinely needs a host's country, it should ask
  // at the point it needs it.
  const country: string | null = null;

  // PHONE is the default. Hosts reach signup overwhelmingly from a phone, and
  // the OS autofills the SMS code — the easier tap. Email gets collected at
  // the first booking regardless, so defaulting to phone costs nothing
  // downstream, and the "Switch to email" link covers anyone on a desktop who
  // would rather type an address.
  //
  // EXCEPT a locked-email (claim_booking) invite, which is pinned to one
  // address — a phone signup there couldn't attach to the invitation. So that
  // case still starts on email, and canChooseMethod below hides the switch.
  const [method, setMethod] = useState<'email' | 'phone'>(lockedEmail ? 'email' : 'phone');
  // A claim_booking invite is pinned to one address. Offering phone there
  // would let someone create an account the invitation can't attach to.
  const canChooseMethod = !lockedEmail;
  // Terms/Privacy consent — required before the code (which creates the
  // account) can be sent. Rendered at the top of the form; the error surfaces
  // there too when HostCodeSignup rejects a send for missing consent.
  const [agreed, setAgreed] = useState(false);
  const [consentError, setConsentError] = useState(false);

  // Both paths finish signed in — there's no "check your inbox" screen in
  // between any more — so the form needs somewhere to send them.
  const destination = (() => {
    if (typeof window === 'undefined') return '/';
    const r = new URLSearchParams(window.location.search).get('redirect');
    if (!r || !r.startsWith('/') || r.startsWith('//')) return '/';
    return r;
  })();

  // NO PASSWORD, EITHER WAY. Hosts sign in rarely — they book, then come back
  // weeks later for the planner — and a password invented once and never used
  // is a password they've forgotten. Both paths are now identifier → code,
  // handled by HostCodeSignup. DJ and Venue signup below keep email+password:
  // they're in the app daily and their browser remembers it.
  //
  // This also retires /api/signup-send-verification for hosts. Typing a code
  // mailed to an address proves the same thing the link was proving, without
  // leaving the page.

  // Asked once, used by both paths — so it sits above the method choice
  // rather than being duplicated inside each branch.
  //
  // COUNTRY WAS HERE AND IS GONE. The reason given for asking was to scope the
  // venue-address autocomplete on the booking form — but that form hardcodes
  // its own country to 'us' and never reads this value, and it has its own
  // country picker sitting next to the address field. So it was a required
  // dropdown between a host and their account, collected for a job it wasn't
  // doing. (Defaulting that picker from the DJ's country is the real fix; the
  // DJ is who the event is for. That's a separate change.)
  const sharedFields = (
    <div className={styles.formGroup}>
      {nameError && (
        <div className={`${styles.alert} ${styles.alertError}`}>{nameError}</div>
      )}
      <label htmlFor="host-name">Your Name</label>
      <span style={{ position: 'relative', display: 'block' }}>
        <input
          id="host-name"
          type="text"
          placeholder="Jane Smith"
          value={name}
          // Clear on the first keystroke. Leaving a red box under someone who is
          // actively fixing the thing it's complaining about is just nagging.
          onChange={(e) => { setName(e.target.value); setNameError(null); }}
          required
          // Matches .urlPreviewInputTaken, the form's existing convention for a
          // field that's wrong — same colour, so it reads as the same language.
          style={{ ...(nameError ? { borderColor: 'var(--error)' } : {}), paddingRight: '2.2rem' }}
        />
        {/* Green only once it's a full name (first + last), which is what the
            form actually requires — a lone first name stays grey. */}
        <FieldCheck ok={isFullName(name.trim())} />
      </span>
      <small style={{ display: 'block', marginTop: '.35rem', color: 'var(--muted)', fontSize: '.7rem' }}>
        First and last name.
      </small>
    </div>
  );

  // THE TWO-BUTTON TOGGLE IS GONE. It sat above the form asking people to
  // pick a channel before they'd been told what the form wanted, which is a
  // decision presented before the context needed to make it. Email is now
  // simply the default — it's what every later step (offer, contract, planner,
  // cancellation) actually runs on — and switching moved to a quiet link at
  // the bottom, where an alternative belongs. See HostCodeSignup.

  // Both paths are the same shape now, so there's one return rather than a
  // branch per method — the only thing that differs is which identifier
  // HostCodeSignup asks for.
  return (
    <div>
      <BackButton onClick={onBack} />
      <TypeBadge current="host" onSwitch={onSwitchType} />
      {consentError && !agreed && (
        <div className={`${styles.alert} ${styles.alertError}`}>
          Please accept the Terms &amp; Conditions and Privacy Policy to continue.
        </div>
      )}
      {sharedFields}
      <HostCodeSignup
        method={method}
        name={name}
        country={country}
        agreed={agreed}
        onAgreedChange={(v) => { setAgreed(v); if (v) setConsentError(false); }}
        onConsentError={() => setConsentError(true)}
        consentError={consentError}
        prefillEmail={prefillEmail}
        lockedEmail={lockedEmail}
        destination={destination}
        onNameError={setNameError}
        // Hidden on a claim_booking invite: that flow is pinned to one address,
        // and a phone signup couldn't be attached to the invitation.
        canSwitchMethod={canChooseMethod}
        onSwitchMethod={() => setMethod((m) => (m === 'email' ? 'phone' : 'email'))}
        onDone={onDone}
      />
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// VENUE FORM
// ──────────────────────────────────────────────────────────────────────────

function VenueForm({ onBack, onSwitchType, onSuccess }: {
  onBack: () => void;
  onSwitchType: (t: 'dj' | 'host' | 'venue') => void;
  onSuccess: (info: SuccessInfo) => void;
}) {
  const supabase = createClient();
  // Turnstile token for Supabase's account-wide bot protection (sign-up).
  const turnstile = useRef<TurnstileHandle>(null);
  const [venueName, setVenueName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [slugStatus, setSlugStatus] = useState<SlugStatus>('idle');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [country, setCountry] = useState('United States');
  const [zip, setZip] = useState('');
  const [city, setCity] = useState('');
  const [stateRegion, setStateRegion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function handleVenueNameChange(newName: string) {
    setVenueName(newName);
    if (!slugManuallyEdited) {
      setSlug(makeSlug(newName));
    }
  }
  function handleSlugChange(newSlug: string) {
    setSlugManuallyEdited(true);
    setSlug(newSlug);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!venueName.trim() || !email.trim() || !password || !country || !zip.trim()) {
      setError('Please fill in all fields.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (!slug) {
      setError('Please enter a venue name so we can create your profile URL.');
      return;
    }
    if (slugStatus === 'taken') {
      setError('That URL is taken. Please pick an available alternative.');
      return;
    }
    if (slugStatus === 'checking') {
      setError('Still checking URL availability — please wait a moment.');
      return;
    }

    setSubmitting(true);
    try {
      const emailLower = email.toLowerCase().trim();
      // Same cross-account guard as the DJ path: block a second account on an
      // email that already belongs to someone (e.g. a phone-signup host whose
      // email is on their profile but not in Supabase auth).
      try {
        const chk = await fetch('/api/auth/lookup-identifier', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: emailLower }),
        });
        if (chk.ok) {
          const info = (await chk.json().catch(() => ({}))) as { found?: boolean };
          if (info?.found) {
            throw new Error('An account with this email already exists. Please log in instead.');
          }
        }
      } catch (dupe) {
        if (dupe instanceof Error && /already exists/i.test(dupe.message)) throw dupe;
      }

      const captchaToken = await turnstile.current?.getToken();
      const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
        email: emailLower,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/account-settings?emailverified=1`,
          captchaToken,
          data: {
            role: 'venue',
            name: venueName,
            venue_name: venueName,
            slug,
            country,
            city,
            state: stateRegion,
            zip,
          },
        },
      });
      turnstile.current?.reset();
      if (signUpError) {
        if (/already registered|already been registered|User already/i.test(signUpError.message)) {
          throw new Error('An account with this email already exists. Please log in instead.');
        }
        if (/duplicate key.*slug/i.test(signUpError.message)) {
          throw new Error('That URL was just taken. Please try again.');
        }
        throw signUpError;
      }
      if (signUpData?.user?.identities && signUpData.user.identities.length === 0) {
        throw new Error('An account with this email already exists. Please log in instead.');
      }

      if (signUpData?.user?.id) {
        await supabase.from('users').upsert({
          id: signUpData.user.id,
          role: 'venue',
          name: venueName,
          venue_name: venueName,
          slug,
          country,
          city,
          state: stateRegion,
          zip,
          email_verified: false,
          signup_method: 'email',
        } as unknown as never, { onConflict: 'id' });

        triggerSignupVerification(signUpData.user.id, emailLower, 'venue', slug);
      }

      onSuccess({ email: emailLower, role: 'venue', slug, userId: signUpData?.user?.id ?? null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Signup failed';
      setError(msg);
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <BackButton onClick={onBack} />
      <TypeBadge current="venue" onSwitch={onSwitchType} />

      {error && <div className={`${styles.alert} ${styles.alertError}`}>{error}</div>}

      <div className={styles.formGroup}>
        <label htmlFor="venue-name">Venue Name</label>
        <input
          id="venue-name"
          type="text"
          placeholder="The Grand Ballroom"
          value={venueName}
          onChange={(e) => handleVenueNameChange(e.target.value)}
          required
        />
        {slug && (
          <SlugInput
            value={slug}
            onChange={handleSlugChange}
            onStatusChange={setSlugStatus}
            generateAlternatives={generateVenueAlternatives}
            placeholder="your-venue-url"
          />
        )}
      </div>
      <div className={styles.formGroup}>
        <label htmlFor="venue-email">Email Address</label>
        <input
          id="venue-email"
          type="email"
          placeholder="your@email.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoComplete="email"
        />
      </div>
      <div className={styles.formGroup}>
        <label htmlFor="venue-password">Password</label>
        <input
          id="venue-password"
          type="password"
          placeholder="Minimum 8 characters"
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          autoComplete="new-password"
        />
      </div>
      <div className={styles.formGroup}>
        <label htmlFor="venue-country">Country</label>
        <select
          id="venue-country"
          value={country}
          onChange={(e) => setCountry(e.target.value)}
          required
        >
          {COUNTRIES.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
        </select>
      </div>
      <div className={styles.formGroup}>
        <label htmlFor="venue-zip">Zip Code</label>
        <ZipLookup
          inputId="venue-zip"
          zip={zip}
          country={country}
          onZipChange={setZip}
          onLocationResolved={(c, s) => { setCity(c); setStateRegion(s); }}
          required
        />
      </div>

      {/* Invisible bot check (Supabase account-wide protection). */}
      <Turnstile ref={turnstile} appearance="always" />

      <button type="submit" className={styles.submitBtn} disabled={submitting}>
        {submitting ? 'Creating Account...' : 'Create Venue Account'}
      </button>
    </form>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// SUCCESS SCREEN — "Check Your Email"
// ──────────────────────────────────────────────────────────────────────────

function SuccessScreen({ info, onDone }: { info: SuccessInfo; onDone?: () => void }) {
  const [resendStatus, setResendStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [resendMsg, setResendMsg] = useState('');

  async function handleResend() {
    setResendStatus('sending');
    try {
      // Hit our own endpoint. We pass user_id when we have it (always do
      // here since the success screen comes right after a successful signUp);
      // the API route also supports lookup-by-email as a fallback.
      const { bookingDjSlug, bookingDate } = parseBookingIntent();
      const res = await fetch('/api/signup-send-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: info.userId,
          email: info.email,
          role: info.role,
          slug: info.slug,
          bookingDjSlug,
          bookingDate,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed to resend');
      }
      setResendStatus('sent');
      setResendMsg('✓ Sent — check your inbox');
      setTimeout(() => { setResendStatus('idle'); setResendMsg(''); }, 5000);
    } catch (err) {
      setResendStatus('error');
      setResendMsg('✗ ' + (err instanceof Error ? err.message : 'Failed to resend'));
      setTimeout(() => { setResendStatus('idle'); setResendMsg(''); }, 4000);
    }
  }

  return (
    <div className={styles.successWrap}>
      <div className={styles.successIconCircle}>
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--neon)" strokeWidth="2">
          <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
          <polyline points="22,6 12,13 2,6" />
        </svg>
      </div>
      <h2 className={styles.successTitle}>Check Your Email</h2>
      <p className={styles.successSubLine}>We sent a confirmation link to</p>
      <p className={styles.successEmail}>{info.email}</p>
      <p className={styles.successHint}>
        Click the link in that email to activate your account. The link expires in 24 hours.
      </p>
      <p className={styles.resendLine}>
        Didn&apos;t get it? Check your spam folder, or{' '}
        {resendStatus === 'idle' || resendStatus === 'sending' ? (
          <button
            type="button"
            className={styles.resendLink}
            onClick={handleResend}
            disabled={resendStatus === 'sending'}
          >
            {resendStatus === 'sending' ? 'Sending...' : 'resend the email'}
          </button>
        ) : (
          <span style={{ color: resendStatus === 'sent' ? '#3ddc84' : 'var(--error)' }}>
            {resendMsg}
          </span>
        )}
        .
      </p>

      {info.role === 'dj' && (
        <div className={styles.djBuildBlock}>
          <p className={styles.djBuildTitle}>Begin Building Your Profile</p>
          <p className={styles.djBuildDesc}>
            Add your mixes, photos, equipment, rates, and availability now — you can still edit anytime.
          </p>
          <Link href="/update-dj-profile" className={styles.djBuildBtn} onClick={() => onDone?.()}>
            Edit My Profile →
          </Link>
        </div>
      )}
    </div>
  );
}
