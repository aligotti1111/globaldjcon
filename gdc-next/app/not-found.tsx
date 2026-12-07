// Branded 404 — replaces Next's plain white default. Renders inside the root
// layout, so it sits under the site header. Dark theme + neon accent to match
// the rest of Global DJ Connect.

import Link from 'next/link';

export const metadata = {
  title: 'Page not found · Global DJ Connect',
};

export default function NotFound() {
  const neon = '#00e0a4';
  return (
    <main
      style={{
        minHeight: '78vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: '4rem 1.5rem',
        background:
          'radial-gradient(1100px 600px at 50% -10%, rgba(0,224,164,0.10), transparent 60%), #05070a',
        color: '#fff',
      }}
    >
      {/* Big neon 404 */}
      <div
        style={{
          fontFamily: "'Bebas Neue', Impact, sans-serif",
          fontSize: 'clamp(5.5rem, 22vw, 11rem)',
          lineHeight: 0.9,
          letterSpacing: '.04em',
          color: neon,
          textShadow: `0 0 28px rgba(0,224,164,0.45)`,
        }}
      >
        404
      </div>

      {/* Little mono eyebrow */}
      <div
        style={{
          fontFamily: "'Space Mono', monospace",
          fontSize: '.72rem',
          letterSpacing: '.22em',
          textTransform: 'uppercase',
          color: 'rgba(255,255,255,0.45)',
          margin: '.4rem 0 1rem',
        }}
      >
        Track not found
      </div>

      <h1
        style={{
          fontFamily: "'Bebas Neue', Impact, sans-serif",
          fontSize: 'clamp(1.8rem, 6vw, 2.9rem)',
          letterSpacing: '.02em',
          margin: '0 0 .6rem',
        }}
      >
        This page skipped the queue
      </h1>

      <p
        style={{
          maxWidth: 440,
          color: 'rgba(255,255,255,0.6)',
          lineHeight: 1.6,
          fontSize: '.98rem',
          margin: '0 0 2rem',
        }}
      >
        The page you&rsquo;re looking for doesn&rsquo;t exist, moved, or is no longer available.
        Let&rsquo;s get you back to the booth.
      </p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem', justifyContent: 'center' }}>
        <Link
          href="/djs"
          style={{
            display: 'inline-block',
            padding: '.8rem 1.6rem',
            borderRadius: 8,
            background: neon,
            color: '#04231b',
            fontWeight: 700,
            fontSize: '.9rem',
            textDecoration: 'none',
            boxShadow: '0 0 22px rgba(0,224,164,0.35)',
          }}
        >
          Browse DJs
        </Link>
        <Link
          href="/"
          style={{
            display: 'inline-block',
            padding: '.8rem 1.6rem',
            borderRadius: 8,
            background: 'transparent',
            color: '#fff',
            fontWeight: 600,
            fontSize: '.9rem',
            textDecoration: 'none',
            border: '1px solid rgba(255,255,255,0.22)',
          }}
        >
          Go home
        </Link>
      </div>
    </main>
  );
}
