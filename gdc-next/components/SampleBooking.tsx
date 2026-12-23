'use client';

// SampleBooking — a demo booking card pinned to the top of the Dashboard for new
// DJs, so they can see what a real booking looks like before they have one. It's
// NOT a database row: it's a self-contained presentational card (its own inline
// styling, no dependency on the real booking-card internals), clearly marked as
// a sample, dismissable for good, with a "Take a tour" button that walks through
// its parts via the SiteTour engine.
//
// Two variants, deliberately different so each DJ type recognises their own
// world:
//   • mobile → a wedding (ceremony + reception, planner, add-ons, deposit/balance)
//   • club   → a club headline set (set time, rider, flat fee)
//
// The card exposes data-tour anchors (sample-booking / sample-event /
// sample-pipeline / sample-money / sample-actions) that lib/siteTour.ts's
// bookingTourSteps() points at. Clicking "Take a tour" fires
// `gdc:start-booking-tour` with the djType; SiteTour (mounted in Header) runs the
// matching walkthrough.

import { useEffect, useState } from 'react';

const NEON = 'var(--neon,#00e0a4)';

type DjType = 'club' | 'mobile';

interface SampleBookingProps {
  djType: DjType;
  userId: string;
}

// ── variant content ─────────────────────────────────────────────────────────

type Stage = { label: string; done: boolean; current?: boolean };

type Variant = {
  tag: string;            // small kicker above the title
  title: string;          // client / event name
  when: string;           // date + time line
  where: string;          // venue + city
  rows: [string, string][]; // event-detail rows (label, value)
  stages: Stage[];        // pipeline
  money: { label: string; value: string; note?: string }[];
};

function mobileVariant(): Variant {
  return {
    tag: 'Wedding',
    title: 'Sarah & James',
    when: 'Sat, Jun 13 2026 · 4:30 PM – 11:00 PM',
    where: 'The Grand Oak Estate · Nashville, TN',
    rows: [
      ['Package', 'Wedding Reception + Ceremony audio'],
      ['Guests', '140'],
      ['Add-ons', 'Uplighting, Cold sparks for first dance'],
      ['Timeline', 'Ceremony 4:30 · Cocktail 5:15 · Reception 6:30'],
    ],
    stages: [
      { label: 'Request', done: true },
      { label: 'Accepted', done: true },
      { label: 'Contract signed', done: true },
      { label: 'Deposit paid', done: true },
      { label: 'Planner', done: false, current: true },
      { label: 'Final balance', done: false },
    ],
    money: [
      { label: 'Total', value: '$2,400' },
      { label: 'Deposit', value: '$600', note: 'paid' },
      { label: 'Balance due', value: '$1,800', note: 'due Jun 6' },
    ],
  };
}

function clubVariant(): Variant {
  return {
    tag: 'Club night',
    title: 'Pulse Nightclub — Headline Set',
    when: 'Fri, Mar 6 2026 · 11:00 PM – 2:00 AM',
    where: 'Pulse Nightclub · Miami, FL',
    rows: [
      ['Set', 'Headliner · 3 hours'],
      ['Genre', 'House / Tech-house'],
      ['Rider', 'Sent — awaiting venue confirm'],
      ['Guest list', '2 names'],
    ],
    stages: [
      { label: 'Request', done: true },
      { label: 'Accepted', done: true },
      { label: 'Rider sent', done: true },
      { label: 'Confirmed', done: false, current: true },
      { label: 'Paid', done: false },
    ],
    money: [
      { label: 'Fee', value: '$800' },
      { label: 'Deposit', value: '$160', note: 'paid' },
      { label: 'Balance', value: '$640', note: 'on the night' },
    ],
  };
}

// ── component ────────────────────────────────────────────────────────────────

export default function SampleBooking({ djType, userId }: SampleBookingProps) {
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    let dismissed = false;
    try { dismissed = localStorage.getItem(`gdc_sample_booking_dismissed_${userId}`) === '1'; } catch { /* ignore */ }
    setHidden(dismissed);
  }, [userId]);

  if (hidden) return null;

  const v = djType === 'club' ? clubVariant() : mobileVariant();

  const dismiss = () => {
    try { localStorage.setItem(`gdc_sample_booking_dismissed_${userId}`, '1'); } catch { /* ignore */ }
    setHidden(true);
  };

  const startTour = () => {
    window.dispatchEvent(new CustomEvent('gdc:start-booking-tour', { detail: { djType } }));
  };

  return (
    <div
      data-tour="sample-booking"
      style={{
        position: 'relative',
        border: `1px solid ${NEON}`,
        borderRadius: 14,
        background: 'linear-gradient(180deg, rgba(0,224,164,.06), rgba(0,0,0,0))',
        padding: '16px 18px 18px',
        marginBottom: 20,
      }}
    >
      {/* Sample banner + controls */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <span style={{ fontSize: '.6rem', fontWeight: 800, letterSpacing: '.1em', textTransform: 'uppercase', color: '#04121a', background: NEON, borderRadius: 6, padding: '3px 8px' }}>
            Sample
          </span>
          <span style={{ fontSize: '.8rem', color: 'var(--muted,#8a8aa0)' }}>
            An example booking so you can see how the dashboard works. Not a real client.
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={startTour}
            style={{ background: NEON, border: 'none', color: '#04121a', borderRadius: 8, padding: '.4rem .8rem', fontSize: '.76rem', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            Take a tour
          </button>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss sample booking"
            style={{ background: 'none', border: '1px solid rgba(255,255,255,.18)', color: 'var(--muted,#8a8aa0)', borderRadius: 8, padding: '.35rem .55rem', fontSize: '.76rem', fontWeight: 600, cursor: 'pointer' }}
          >
            Dismiss
          </button>
        </div>
      </div>

      {/* Title + when/where */}
      <div data-tour="sample-event" style={{ marginBottom: 14 }}>
        <div style={{ fontSize: '.62rem', fontWeight: 700, letterSpacing: '.09em', textTransform: 'uppercase', color: NEON, marginBottom: 4 }}>{v.tag}</div>
        <div style={{ fontSize: '1.15rem', fontWeight: 800, lineHeight: 1.2 }}>{v.title}</div>
        <div style={{ fontSize: '.82rem', color: 'rgba(235,235,245,.8)', marginTop: 4 }}>{v.when}</div>
        <div style={{ fontSize: '.82rem', color: 'var(--muted,#8a8aa0)' }}>{v.where}</div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(96px,auto) 1fr', gap: '6px 14px', marginTop: 12 }}>
          {v.rows.map(([label, val]) => (
            <RowLine key={label} label={label} val={val} />
          ))}
        </div>
      </div>

      {/* Pipeline */}
      <div data-tour="sample-pipeline" style={{ margin: '16px 0', paddingTop: 14, borderTop: '1px solid rgba(255,255,255,.08)' }}>
        <div style={{ fontSize: '.62rem', fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--muted,#8a8aa0)', marginBottom: 10 }}>
          Booking progress
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {v.stages.map((s) => (
            <span
              key={s.label}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: '.74rem',
                fontWeight: 700,
                padding: '5px 10px',
                borderRadius: 999,
                border: `1px solid ${s.done ? NEON : s.current ? NEON : 'rgba(255,255,255,.16)'}`,
                background: s.done ? 'rgba(0,224,164,.14)' : s.current ? 'rgba(0,224,164,.06)' : 'transparent',
                color: s.done ? NEON : s.current ? NEON : 'var(--muted,#8a8aa0)',
              }}
            >
              <span aria-hidden>{s.done ? '✓' : s.current ? '•' : '○'}</span>
              {s.label}
            </span>
          ))}
        </div>
      </div>

      {/* Money */}
      <div data-tour="sample-money" style={{ display: 'flex', flexWrap: 'wrap', gap: 20, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,.08)' }}>
        {v.money.map((m) => (
          <div key={m.label}>
            <div style={{ fontSize: '.62rem', fontWeight: 700, letterSpacing: '.07em', textTransform: 'uppercase', color: 'var(--muted,#8a8aa0)' }}>{m.label}</div>
            <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>
              {m.value}
              {m.note && <span style={{ fontSize: '.7rem', fontWeight: 600, color: 'var(--muted,#8a8aa0)', marginLeft: 6 }}>{m.note}</span>}
            </div>
          </div>
        ))}
      </div>

      {/* Actions — mirror the kind of controls a real card has, but inert here. */}
      <div data-tour="sample-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
        {(djType === 'club'
          ? ['Send rider', 'Request deposit', 'Message venue']
          : ['Send planner', 'Request balance', 'Message client']
        ).map((a) => (
          <span
            key={a}
            style={{ fontSize: '.76rem', fontWeight: 700, padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,.18)', color: 'rgba(235,235,245,.85)' }}
          >
            {a}
          </span>
        ))}
      </div>
    </div>
  );
}

function RowLine({ label, val }: { label: string; val: string }) {
  return (
    <>
      <div style={{ fontSize: '.78rem', color: 'var(--muted,#8a8aa0)' }}>{label}</div>
      <div style={{ fontSize: '.82rem', color: 'rgba(235,235,245,.9)' }}>{val}</div>
    </>
  );
}
