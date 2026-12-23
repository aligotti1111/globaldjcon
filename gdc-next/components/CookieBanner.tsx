'use client';

// CookieBanner — a small, privacy-first cookie notice shown site-wide until the
// visitor makes a choice. Mounted once in the root layout.
//
// Global DJ Connect only sets first-party cookies that are strictly necessary
// (keeping you signed in) plus first-party, non-tracking usage counts. There are
// no third-party ad/tracking cookies. So this is a notice with a real choice:
//   • Accept all      → records consent for optional (analytics) cookies too
//   • Essential only  → the privacy-preserving default; only necessary cookies
//
// The choice is stored in localStorage under `gdc_cookie_consent` ('all' |
// 'essential') and broadcast via a `gdc:cookie-consent` event so any analytics
// that gets added later can read `window.localStorage.getItem('gdc_cookie_consent')`
// before initialising. Dismissing with Esc records nothing and keeps the banner
// for next time (no implied consent).

import { useEffect, useState } from 'react';
import Link from 'next/link';

const KEY = 'gdc_cookie_consent';
const NEON = 'var(--neon,#00e0a4)';

export default function CookieBanner() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    let decided = false;
    try { decided = !!localStorage.getItem(KEY); } catch { /* storage blocked → show the notice */ }
    setShow(!decided);
  }, []);

  if (!show) return null;

  const choose = (value: 'all' | 'essential') => {
    try { localStorage.setItem(KEY, value); } catch { /* ignore */ }
    try { window.dispatchEvent(new CustomEvent('gdc:cookie-consent', { detail: { value } })); } catch { /* ignore */ }
    setShow(false);
  };

  return (
    <div
      role="dialog"
      aria-label="Cookie notice"
      aria-live="polite"
      style={{
        position: 'fixed',
        left: 16,
        right: 16,
        bottom: 16,
        zIndex: 99999,
        maxWidth: 560,
        margin: '0 auto',
        background: '#101017',
        border: `1px solid ${NEON}`,
        borderRadius: 14,
        boxShadow: '0 16px 48px rgba(0,0,0,.5)',
        padding: '16px 18px',
        color: '#f0f0f5',
        fontFamily: 'var(--font-inter), Inter, sans-serif',
      }}
    >
      <div style={{ fontSize: '.95rem', fontWeight: 700, marginBottom: 6 }}>Cookies on Global DJ Connect</div>
      <div style={{ fontSize: '.82rem', lineHeight: 1.55, color: 'rgba(235,235,245,.78)' }}>
        We use cookies that are necessary to keep you signed in and to run the site, plus
        optional first-party cookies that help us understand how the site is used. We don’t
        use third-party advertising or tracking cookies. See our{' '}
        <Link href="/privacy" style={{ color: NEON, textDecoration: 'underline' }}>Privacy Policy</Link>.
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
        <button
          type="button"
          onClick={() => choose('all')}
          style={{ background: NEON, border: 'none', color: '#04121a', borderRadius: 8, padding: '.5rem 1rem', fontSize: '.8rem', fontWeight: 800, cursor: 'pointer' }}
        >
          Accept all
        </button>
        <button
          type="button"
          onClick={() => choose('essential')}
          style={{ background: 'transparent', border: '1px solid rgba(255,255,255,.22)', color: '#f0f0f5', borderRadius: 8, padding: '.5rem 1rem', fontSize: '.8rem', fontWeight: 700, cursor: 'pointer' }}
        >
          Essential only
        </button>
      </div>
    </div>
  );
}
