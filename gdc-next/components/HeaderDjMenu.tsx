'use client';

// HeaderDjMenu — desktop avatar+name dropdown for DJ accounts.
// Sits in the top-right header just before the booking-requests icon.
// Replaces the standalone View My Profile / Update Profile / Log Out
// buttons by absorbing all three (and a couple more nav targets) into
// one menu.
//
// Grouped into sections for scannability:
//   — View My Profile
//   Bookings: Upcoming · Past · Add Manually · Booking Settings
//   Account: Account Settings · Manage Subscription
//   — Sign Out
//
// Notification preferences now live as a tab inside Account Settings, so
// there's no longer a standalone "Notifications" item here.
//
// No avatar uploaded? Shows initials from the DJ's name.

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from './AuthProvider';

interface HeaderDjMenuProps {
  /** DJ's display name (the one shown next to the avatar in the header). */
  name: string;
  /** DJ's slug — used for the "View My Profile" link. */
  slug: string | null;
  /** Public avatar URL — when null, we render an initials circle instead. */
  avatarUrl: string | null;
  /** Whether the DJ has bookings activated — gates the booking-only items. */
  bookingEnabled: boolean;
  /** Restricted teammate view: hides owner-only items (Booking Settings,
   *  Manage Subscription) and always shows the Bookings nav. */
  isTeammate?: boolean;
  /** Manager+ can add manual bookings; assistants can't. */
  canAddBookings?: boolean;
  /** Manager+ (owner/admin/manager) can create discounts & promo codes — shows
   *  the "Add Discount / Promo Code" shortcut even for teammates who otherwise
   *  can't reach Booking Settings. */
  canMakeDiscounts?: boolean;
  /** Platform admin (single-admin, by email) — shows an "Admin Panel" link at
   *  the top of the dropdown. Only ever true for the one admin account. */
  isAdmin?: boolean;
}

// Inline icon set — matches the hamburger (MobileMenu) icons exactly so the
// two menus read as the same product. Sized/colored via the shared .mm-icon
// class (16px, neon) added to the dropdown stylesheet.
const iconStroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};
function IconUser() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
    </svg>
  );
}
function IconClock() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </svg>
  );
}
function IconArchive() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <path d="M21 8v13H3V8" />
      <path d="M1 3h22v5H1z" />
      <path d="M10 12h4" />
    </svg>
  );
}
function IconPlus() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}
function IconGear() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
function IconTag() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
      <line x1="7" y1="7" x2="7.01" y2="7" />
    </svg>
  );
}
function IconSettings() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
function IconChart() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <path d="M3 3v18h18" />
      <path d="M7 15v3M12 10v8M17 6v12" />
    </svg>
  );
}
function IconLogout() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5M21 12H9" />
    </svg>
  );
}
function IconAdmin() {
  return (
    <svg className="mm-icon" viewBox="0 0 24 24" {...iconStroke} aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 9h6M9 13h6M9 17h3" />
    </svg>
  );
}

function initialsFrom(name: string): string {
  const parts = (name || '').trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return '?';
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? '' : '';
  return (first + second).toUpperCase().slice(0, 2);
}

// Small muted section caption inside the menu. Kept inline so this component
// doesn't depend on new CSS classes being added to the global stylesheet.
//
// This one STAYS uppercase — a section caption is a signpost, not something you
// read, and caps is how a signpost says "I'm not a menu item". It's the items
// below that changed to sentence case: they're the things you're scanning.
// Inter rather than the browser default so the caption and the items agree.
const sectionLabelStyle: React.CSSProperties = {
  padding: '10px 16px 4px',
  fontFamily: 'var(--font-inter), Inter, sans-serif',
  fontSize: '.65rem',
  fontWeight: 600,
  letterSpacing: '.08em',
  textTransform: 'uppercase',
  color: 'var(--muted, #8a8aa0)',
};

export default function HeaderDjMenu({ name, slug, avatarUrl, bookingEnabled, isTeammate = false, canAddBookings = true, canMakeDiscounts = false, isAdmin = false }: HeaderDjMenuProps) {
  const router = useRouter();
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);
  const [popPos, setPopPos] = useState<{ top: number; right: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Warm the routes this menu leads to BEFORE the user clicks. The dropdown
  // Links only begin prefetching once the menu is open, so a quick click still
  // waits on the server render. Prefetching on hover/focus of the trigger (and
  // again on open) means the Dashboard etc. are already compiled + data-warm by
  // the time the item is clicked — the main cause of the "slow at times" lag.
  //
  // IMPORTANT: Next's prefetch cache expires (~30s), so a one-time warm left the
  // links cold on a later open — which read as "every other click is slow / goes
  // nowhere". So we warm EVERY destination and re-warm on each hover/open, not
  // just once.
  function warmRoutes() {
    try {
      router.prefetch('/upcoming-bookings');
      router.prefetch('/past-bookings');
      router.prefetch('/account-settings');
      if (slug) router.prefetch(`/${slug}`);
      if (isAdmin) router.prefetch('/admin');
      if (bookingEnabled || isTeammate) {
        router.prefetch('/booking-settings');
        router.prefetch('/upcoming-bookings?add=1');
      }
      if (!isTeammate && bookingEnabled) router.prefetch('/finance');
      if (!isTeammate) router.prefetch('/subscribe');
    } catch { /* prefetch is best-effort */ }
  }
  // Re-warm whenever the menu opens (covers keyboard-opened menus and refreshes
  // an expired prefetch cache).
  useEffect(() => {
    if (open) warmRoutes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Open the Stripe billing portal (manage plan, update card, download
  // invoices). If the DJ has no paid subscription yet (comped or free — no
  // Stripe customer), fall back to the plans page so the click is never a
  // dead end.
  async function openBilling() {
    setOpen(false);
    if (portalLoading) return;
    setPortalLoading(true);
    try {
      // Manage subscription happens ON-SITE now (switch/cancel/resume) rather
      // than in the Stripe portal. Card updates still go to Stripe from there.
      router.push('/subscribe');
    } finally {
      setPortalLoading(false);
    }
  }

  // Close on outside click + Escape.
  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Position the dropdown using fixed coords based on the trigger's rect.
  // Required because the header is `overflow: hidden` (for the scanline
  // pseudo-element), so an absolutely-positioned dropdown would get clipped.
  // Recompute on scroll/resize while open so it stays anchored.
  useEffect(() => {
    if (!open) { setPopPos(null); return; }
    function compute() {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setPopPos({
        top: r.bottom + 8,
        right: window.innerWidth - r.right,
      });
    }
    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute, true);
    };
  }, [open]);

  async function handleSignOut() {
    setOpen(false);
    await signOut();
    router.push('/');
    router.refresh();
  }

  const initials = initialsFrom(name);

  return (
    <div ref={wrapRef} className="hdr-dj-menu-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="hdr-dj-menu-trigger"
        onClick={() => { warmRoutes(); setOpen((v) => !v); }}
        onMouseEnter={warmRoutes}
        onFocus={warmRoutes}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
      >
        {avatarUrl ? (
          // width/height + inline round/cover so the avatar is constrained
          // even before the stylesheet applies — otherwise it flashes at the
          // image's full natural size on first paint.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarUrl}
            alt=""
            width={44}
            height={44}
            className="hdr-dj-menu-avatar"
            style={{ borderRadius: '50%', objectFit: 'cover' }}
          />
        ) : (
          <span className="hdr-dj-menu-avatar hdr-dj-menu-avatar-fallback">{initials}</span>
        )}
        <span className="hdr-dj-menu-name">{name}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="hdr-dj-menu-chev" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open && popPos && (
        <div
          className="hdr-dj-menu-pop"
          role="menu"
          style={{ top: popPos.top, right: popPos.right }}
        >
          {/* Admin Panel — only ever shown for the single platform-admin
              account (gated by email in the Header). Sits at the very top. */}
          {isAdmin && (
            <>
              <Link href="/admin" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
                <IconAdmin />Admin Panel
              </Link>
              <div className="hdr-dj-menu-sep" />
            </>
          )}

          {/* Profile first, on its own. It's the only item that leaves the
              app for the DJ's public page — the thing they show people — so it
              doesn't belong under a heading with settings. */}
          {slug && (
            <Link href={`/${slug}`} className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
              <IconUser />{isTeammate ? 'View Profile' : 'View My Profile'}
            </Link>
          )}

          {/* ── Bookings ── */}
          {/* Booking Settings lives here, not under Settings. A DJ looking for
              it is thinking about bookings, not about their account — grouping
              by what you're doing beats grouping by what kind of page it is.

              Dashboard + Past Bookings ALWAYS show for a DJ account — a DJ whose
              plan has lapsed still needs to reach their records. Only the
              actions that create/charge (Add Manually, discounts) are gated on a
              live plan. */}
          <div className="hdr-dj-menu-sep" />
          <div style={sectionLabelStyle}>Bookings</div>
          <Link href="/upcoming-bookings" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
            <IconClock />Dashboard
          </Link>
          <Link href="/past-bookings" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
            <IconArchive />Past Bookings
          </Link>
          {(bookingEnabled || isTeammate) && canAddBookings && (
            <Link href="/upcoming-bookings?add=1" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
              <IconPlus />Add Booking Manually
            </Link>
          )}
          {/* Booking Settings is owner-only — hidden from teammates. Shown
              whether or not bookings are live (it's where you set them up). */}
          {!isTeammate && (
            <Link href="/booking-settings" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
              <IconGear />Booking Settings
            </Link>
          )}
          {/* Discounts shortcut — owner/admin/manager, live plan only. */}
          {(bookingEnabled || isTeammate) && canMakeDiscounts && (
            <Link href="/booking-settings?section=discounts" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
              <IconTag />Add Discount / Promo Code
            </Link>
          )}

          {/* ── Account ── */}
          <div className="hdr-dj-menu-sep" />
          <div style={sectionLabelStyle}>Account</div>
          <Link href="/account-settings" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
            <IconSettings />Account Settings
          </Link>
          {/* Finance report — OWNER ONLY + paid feature. Hidden from teammates
              and from free accounts (bookingEnabled = live paid/comped tier);
              the page itself also hard-redirects anyone who reaches it by URL. */}
          {!isTeammate && bookingEnabled && (
            <Link href="/finance" className="hdr-dj-menu-item" role="menuitem" onClick={() => { setTimeout(() => setOpen(false), 0); }}>
              <IconChart />Finance/Earnings
            </Link>
          )}
          {!isTeammate && (
            <button
              type="button"
              className="hdr-dj-menu-item"
              role="menuitem"
              onClick={openBilling}
              disabled={portalLoading}
              style={{ cursor: 'pointer' }}
            >
              <IconGear />{portalLoading ? 'Opening…' : 'Manage Subscription'}
            </button>
          )}

          {/* ── Sign out ── */}
          <div className="hdr-dj-menu-sep" />
          <button
            type="button"
            className="hdr-dj-menu-item hdr-dj-menu-item-danger"
            role="menuitem"
            onClick={handleSignOut}
          >
            <IconLogout />Sign Out
          </button>
        </div>
      )}
    </div>
  );
}
