'use client';

// Mobile menu — slides over the page on mobile devices.
// Replaces gdcSetupMobileMenu() in vanilla ui-chrome.js.
//
// Open/close communication with Header uses a custom DOM event on
// `window` ('gdc:open-mobile-menu') instead of direct DOM manipulation
// or a shared context. This keeps Header and MobileMenu independent
// and avoids hydration races on initial load.
//
// Layout: items are grouped under section headers — "Navigate" and
// "Manage" — with Sign Out on its own and Contact/Privacy in a muted
// footer group. Each row has a leading inline-SVG icon. CSS lives in
// index.css (.mobile-menu-*). Inbox is intentionally NOT in this menu —
// it's a persistent icon in the Header on every page.
//
// Notification preferences now live as a tab inside Account Settings, so
// there's no longer a standalone "Notifications" item here.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from './AuthProvider';
import { canAcceptBookings, canDiscounts } from '@/lib/acting';
import { useUpcomingBookingCount } from './useUpcomingBookingCount';
import { canBook, type AccessFields } from '@/lib/access';
import { ContactTrigger } from './ContactModal';

// Shared stroke attributes for the inline icon set. Icons are sized and
// colored via the .mm-icon CSS class (16px, neon by default).
const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function IconHome() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M3 11l9-8 9 8" />
      <path d="M5 10v10h14V10" />
    </svg>
  );
}
function IconUser() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
    </svg>
  );
}
function IconEdit() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </svg>
  );
}
function IconPlus() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}
function IconSettings() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
function IconCalendar() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  );
}
function IconClock() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </svg>
  );
}
function IconArchive() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M21 8v13H3V8" />
      <path d="M1 3h22v5H1z" />
      <path d="M10 12h4" />
    </svg>
  );
}
function IconLogout() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5M21 12H9" />
    </svg>
  );
}
function IconMessage() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}
function IconInbox() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
      <polyline points="22,6 12,13 2,6" />
    </svg>
  );
}
function IconTag() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
      <line x1="7" y1="7" x2="7.01" y2="7" />
    </svg>
  );
}
function IconGear() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
function IconShield() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}
function IconAdmin() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 9h6M9 13h6M9 17h3" />
    </svg>
  );
}
function IconChart() {
  return (
    <svg className="mm-icon" width="20" height="20" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M3 3v18h18" />
      <path d="M7 15v3M12 10v8M17 6v12" />
    </svg>
  );
}

export default function MobileMenu() {
  const { user, signOut } = useAuth();
  // Assistants can't accept/deny bookings or add manual ones — hide those nav.
  const actingRole = ((user as unknown as { actingRole?: string })?.actingRole) || 'owner';
  const canBookings = canAcceptBookings(actingRole);
  // Owner/admin/manager can create discounts & promo codes — drives the shortcut.
  const canMakeDiscounts = canDiscounts(((user as unknown as { actingRole?: string })?.actingRole) || 'owner');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handleOpen = () => setOpen(true);
    window.addEventListener('gdc:open-mobile-menu', handleOpen);
    return () => window.removeEventListener('gdc:open-mobile-menu', handleOpen);
  }, []);

  const close = () => setOpen(false);
  const handleSignOut = async () => {
    await signOut();
    setOpen(false);
  };

  // Open the Stripe billing portal (manage plan, update card, download
  // invoices). Falls back to the plans page when there's no Stripe customer
  // yet (comped/free DJ), so the tap is never a dead end.
  const [portalLoading, setPortalLoading] = useState(false);
  const openBilling = async () => {
    if (portalLoading) return;
    setPortalLoading(true);
    setOpen(false);
    try {
      // On-site subscription management (switch/cancel/resume).
      window.location.href = '/subscribe';
    } finally {
      setPortalLoading(false);
    }
  };

  const isAdmin = user?.email?.toLowerCase() === 'info@globaldjconnect.com';
  const isDj = user?.role === 'dj';
  const isHost = user?.role === 'host';
  // Gates the booking-only DJ items (Upcoming Bookings, Add Booking Manually).
  // Gated on booking access (subscription/comp) — replaces the removed
  // booking_enabled toggle. Auth user carries sub/comp via select('*').
  const bookingEnabled = user ? canBook(user as unknown as AccessFields) : false;
  // A teammate (staff login) acts on the OWNER's DJ account, so they get the DJ
  // booking items — not the host "events" view. Their own subscription is empty,
  // so we do NOT gate on bookingEnabled (the owner's plan is what grants access).
  const isStaff = (user?.role as string | undefined) === 'teammate';
  // An admin who also has a DJ/host/teammate role keeps their normal menu (with
  // an added Admin Panel link); only an admin with no role gets the bare
  // admin-only menu.
  const pureAdmin = isAdmin && !isDj && !isStaff && !isHost;
  // Public profile the burger links to: the DJ's own slug, or — for a staff
  // login — the owner account they manage (so teammates can open + edit it).
  const profileSlug = isStaff
    ? ((user as unknown as { ownerSlug?: string | null })?.ownerSlug ?? null)
    : (isDj ? user?.slug ?? null : null);
  const showDjBookings = (isDj && bookingEnabled) || isStaff;
  // The booking DASHBOARD (Upcoming + Past Bookings) stays reachable for ANY DJ,
  // subscribed or not — a lapsed DJ still has to service the bookings they
  // already took. Only starting a NEW booking (Add Booking Manually) needs an
  // active plan, so that one keeps the stricter showDjBookings gate below.
  const showDjDashboard = isDj || isStaff;
  // Show a count next to the "Upcoming Bookings" / "Upcoming Events" link
  // so the user can see at a glance how many events they have queued.
  const upcomingCount = useUpcomingBookingCount(
    (user?.role === 'dj' || user?.role === 'host' || user?.role === 'venue')
      ? user.role
      : null
  );

  return (
    <div
      id="mobile-menu"
      className={`mobile-menu${open ? ' open' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="mobile-menu-panel">
        <button onClick={close} className="mobile-menu-close" aria-label="Close menu">×</button>

        {!user && (
          <>
            <div className="mobile-menu-group">Navigate</div>
            <Link href="/" onClick={close} className="mobile-menu-item">
              <IconHome />Home
            </Link>
            <div className="mobile-menu-section">
              <Link href="/login" onClick={close} className="mobile-menu-item primary">
                <IconUser />Sign In
              </Link>
              <Link href="/signup" onClick={close} className="mobile-menu-item">
                <IconEdit />Create Account
              </Link>
            </div>
          </>
        )}

        {user && pureAdmin && (
          <>
            <div className="mobile-menu-group">Navigate</div>
            <Link href="/" onClick={close} className="mobile-menu-item">
              <IconHome />Home
            </Link>
            <Link href="/admin" onClick={close} className="mobile-menu-item primary">
              <IconAdmin />Admin Panel
            </Link>
            <div className="mobile-menu-section">
              <button onClick={handleSignOut} className="mobile-menu-item danger">
                <IconLogout />Sign Out
              </button>
            </div>
          </>
        )}

        {user && !pureAdmin && (
          <>
            <div className="mobile-menu-group">Navigate</div>
            <Link href="/" onClick={close} className="mobile-menu-item">
              <IconHome />Home
            </Link>
            {/* Admin Panel — only for the single platform-admin account. */}
            {isAdmin && (
              <Link href="/admin" onClick={close} className="mobile-menu-item primary">
                <IconAdmin />Admin Panel
              </Link>
            )}
            {profileSlug && (
              <Link href={`/${profileSlug}`} onClick={close} className="mobile-menu-item primary">
                <IconUser />{isStaff ? 'View Profile' : 'My Profile'}
              </Link>
            )}
            {(isDj || (isStaff && actingRole !== 'assistant')) && (
              <Link href="/inbox" onClick={close} className="mobile-menu-item">
                <IconInbox />Inbox
              </Link>
            )}

            {/* ── Bookings ── mirrors the desktop dropdown's Bookings group.
                Booking Requests and Inbox live here in the burger (on desktop
                they're standalone toolbar icons). */}
            <div
              className="mobile-menu-group"
              style={{ borderTop: '1px solid var(--border)', marginTop: '.35rem', paddingTop: '.5rem' }}
            >
              Bookings
            </div>
            {showDjDashboard && (
              <Link href="/upcoming-bookings" onClick={close} className="mobile-menu-item">
                <IconClock />Dashboard{upcomingCount > 0 ? ` (${upcomingCount})` : ''}
              </Link>
            )}
            {canBookings && (
              <Link href="/booking-requests" onClick={close} className="mobile-menu-item">
                <IconCalendar />Booking Requests
              </Link>
            )}
            {showDjDashboard && (
              <Link href="/past-bookings" onClick={close} className="mobile-menu-item">
                <IconArchive />Past Bookings
              </Link>
            )}
            {!isDj && !isStaff && !pureAdmin && (
              <Link href="/upcoming-events" onClick={close} className="mobile-menu-item">
                <IconClock />Upcoming Events{upcomingCount > 0 ? ` (${upcomingCount})` : ''}
              </Link>
            )}
            {!isDj && !isStaff && !pureAdmin && (
              <Link href="/past-events" onClick={close} className="mobile-menu-item">
                <IconClock />Past Events
              </Link>
            )}
            {showDjBookings && canBookings && (
              <Link href="/upcoming-bookings?add=1" onClick={close} className="mobile-menu-item">
                <IconPlus />Add Booking Manually
              </Link>
            )}
            {isDj && (
              <Link href="/booking-settings" onClick={close} className="mobile-menu-item">
                <IconGear />Booking Settings
              </Link>
            )}
            {/* Discounts shortcut — owner/admin/manager. Teammates who can't open
                Booking Settings still land on a discounts-only view. */}
            {canMakeDiscounts && (isDj || isStaff) && (
              <Link href="/booking-settings?section=discounts" onClick={close} className="mobile-menu-item">
                <IconTag />Add Discount / Promo Code
              </Link>
            )}

            {/* ── Account ── mirrors the desktop dropdown's Account group. */}
            <div
              className="mobile-menu-group"
              style={{ borderTop: '1px solid var(--border)', marginTop: '.35rem', paddingTop: '.5rem' }}
            >
              Account
            </div>
            <Link href="/account-settings" onClick={close} className="mobile-menu-item">
              <IconSettings />Account Settings
            </Link>
            {/* Inbox lives under Navigate only — not duplicated here in Account. */}
            {/* Finance/Earnings — owner only + paid (matches the desktop menu). */}
            {isDj && !isStaff && bookingEnabled && (
              <Link href="/finance" onClick={close} className="mobile-menu-item">
                <IconChart />Finance/Earnings
              </Link>
            )}
            {isDj && (
              <button
                type="button"
                onClick={openBilling}
                disabled={portalLoading}
                className="mobile-menu-item"
                style={{ background: 'none', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer' }}
              >
                <IconGear />{portalLoading ? 'Opening…' : 'Manage Subscription'}
              </button>
            )}

            <div className="mobile-menu-section">
              <button onClick={handleSignOut} className="mobile-menu-item danger">
                <IconLogout />Sign Out
              </button>
            </div>
          </>
        )}

        <div className="mobile-menu-section">
          <ContactTrigger onClick={close} className="mobile-menu-item muted">
            <IconMessage />Contact
          </ContactTrigger>
          <Link href="/privacy" onClick={close} className="mobile-menu-item muted">
            <IconShield />Privacy
          </Link>
        </div>
      </div>
    </div>
  );
}
