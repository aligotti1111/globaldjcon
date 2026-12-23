'use client';

// SampleBooking — a demo booking pinned to the top of the Dashboard for new DJs
// so they can see a booking before they have one. It renders the REAL booking
// card (BookingRow), inside the SAME grid wrappers + column headers the live
// list uses, so it is pixel-for-pixel a regular booking — only fed with fake
// data and held read-only (wrapped non-interactive, no edit/delete, no-op
// handlers) so nothing hits the server. A SAMPLE banner and the tour/dismiss
// controls sit above the card.
//
// Two variants, deliberately different:
//   • mobile → a wedding (ceremony + reception, planner, add-ons, deposit paid)
//   • club   → a club headline set (rider + guest list, flat fee)
//
// The whole thing is dismissable for good (localStorage). "Take a tour" fires
// `gdc:start-booking-tour` with the djType; SiteTour (mounted in Header) runs
// the matching walkthrough over the card.

import { useEffect, useState } from 'react';
import BookingRow, { ColumnHeaders } from '@/app/(main)/upcoming-bookings/BookingRow';
import type { UpcomingBooking, BookingPayment, BookingPlannerSummary } from '@/app/(main)/upcoming-bookings/page';
import styles from '@/app/(main)/upcoming-bookings/upcomingBookings.module.css';

const NEON = 'var(--neon,#00e0a4)';

type DjType = 'club' | 'mobile';

interface SampleBookingProps {
  djType: DjType;
  userId: string;
}

// ── fake data ────────────────────────────────────────────────────────────────
// A complete UpcomingBooking so the real card renders exactly as it would for a
// live booking. Both variants are mid-pipeline (contract signed, deposit paid,
// balance still due) so the status cells show a realistic mix.

const noop = () => {};

function fakeMobileBooking(): { booking: UpcomingBooking; payments: BookingPayment[]; planner: BookingPlannerSummary } {
  const id = 'sample-mobile';
  return {
    booking: {
      id,
      event_date: '2026-06-13',
      start_time: '16:30',
      end_time: '23:00',
      venue_name: 'The Grand Oak Estate',
      venue_address: '1200 Estate Dr, Nashville, TN',
      venue_lat: null,
      venue_lon: null,
      venue_type: 'wedding',
      venue_type_desc: null,
      set_type: null,
      equipment: null,
      room_details: null,
      guest_count: 140,
      event_type: 'Wedding',
      event_details: null,
      booking_type: 'mobile',
      is_manual: false,
      requester_name: 'Sarah & James',
      host_email: 'sarah.james@example.com',
      account_email: 'sarah.james@example.com',
      package_title: 'Wedding Reception + Ceremony',
      package_category: 'wedding',
      ceremony_needed: true,
      ceremony_start_time: '16:30',
      ceremony_included: false,
      ceremony_price: 300,
      cocktail_needed: true,
      cocktail_start_time: '17:15',
      cocktail_included: true,
      addons: [{ title: 'Uplighting', price: 150 }, { title: 'Cold sparks', price: 250 }],
      quoted_rate: 2400,
      deposit_pct: 25,
      deposit_amount: 600,
      currency: 'USD',
      status: 'accepted',
      created_at: '2026-01-05T15:00:00Z',
      accepted_at: '2026-01-06T17:00:00Z',
      contract_status: 'signed',
      contract_sent_at: '2026-01-07T12:00:00Z',
      contract_signed_at: '2026-01-08T14:00:00Z',
      requires_contract: true,
      planner_status: 'partial',
      planner_sent_at: '2026-01-10T10:00:00Z',
    } as UpcomingBooking,
    payments: [
      { id: 'sample-dep', booking_id: id, kind: 'deposit', amount: 600, amount_paid: 600, currency: 'USD', status: 'paid', method: 'card', client_intent: null, due_date: null, confirmed_at: '2026-01-09T18:00:00Z' },
      { id: 'sample-bal', booking_id: id, kind: 'balance', amount: 1800, amount_paid: 0, currency: 'USD', status: 'requested', method: null, client_intent: null, due_date: '2026-06-06' },
    ],
    planner: { id: 'sample-planner', status: 'partial', answered: 12, total: 34 },
  };
}

function fakeClubBooking(): { booking: UpcomingBooking; payments: BookingPayment[]; planner: undefined } {
  const id = 'sample-club';
  return {
    booking: {
      id,
      event_date: '2026-03-06',
      start_time: '23:00',
      end_time: '02:00',
      venue_name: 'Pulse Nightclub',
      venue_address: '55 Ocean Dr, Miami, FL',
      venue_lat: null,
      venue_lon: null,
      venue_type: 'club',
      venue_type_desc: null,
      set_type: 'Headliner',
      equipment: 'House system (Pioneer CDJ-3000 x2, DJM-900)',
      room_details: 'Main room',
      guest_count: null,
      event_type: 'Club night',
      event_details: 'House / tech-house headline set, 3 hours.',
      booking_type: 'club',
      is_manual: false,
      requester_name: 'Pulse Nightclub',
      host_email: 'bookings@pulseclub.example.com',
      account_email: 'bookings@pulseclub.example.com',
      quoted_rate: 800,
      deposit_pct: 20,
      deposit_amount: 160,
      currency: 'USD',
      status: 'accepted',
      created_at: '2026-01-02T15:00:00Z',
      accepted_at: '2026-01-03T17:00:00Z',
      contract_status: 'signed',
      contract_sent_at: '2026-01-04T12:00:00Z',
      contract_signed_at: '2026-01-05T14:00:00Z',
      requires_contract: true,
      rider_confirmed_at: null,
    } as UpcomingBooking,
    payments: [
      { id: 'sample-cdep', booking_id: id, kind: 'deposit', amount: 160, amount_paid: 160, currency: 'USD', status: 'paid', method: 'card', client_intent: null, due_date: null, confirmed_at: '2026-01-06T18:00:00Z' },
      { id: 'sample-cbal', booking_id: id, kind: 'balance', amount: 640, amount_paid: 0, currency: 'USD', status: 'requested', method: null, client_intent: null, due_date: '2026-03-06' },
    ],
    planner: undefined,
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

  const isClub = djType === 'club';
  const { booking, payments, planner } = isClub ? fakeClubBooking() : fakeMobileBooking();

  const dismiss = () => {
    try { localStorage.setItem(`gdc_sample_booking_dismissed_${userId}`, '1'); } catch { /* ignore */ }
    setHidden(true);
  };

  const startTour = () => {
    window.dispatchEvent(new CustomEvent('gdc:start-booking-tour', { detail: { djType } }));
  };

  return (
    <div data-tour="sample-booking" style={{ marginBottom: 22 }}>
      {/* SAMPLE banner + controls — the only interactive part. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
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

      {/* The REAL card. Wrapped non-interactive so it's a faithful, inert replica
          — same component, same grid wrappers and column headers as the live
          list, so it reads exactly like a regular booking. A SAMPLE ribbon marks
          its corner. */}
      <div
        data-tour="sample-card"
        style={{ position: 'relative', border: `1px solid ${NEON}`, borderRadius: 16, padding: 8, background: 'rgba(0,224,164,.03)' }}
      >
        <span
          style={{ position: 'absolute', top: 10, right: 12, zIndex: 2, fontSize: '.58rem', fontWeight: 800, letterSpacing: '.12em', textTransform: 'uppercase', color: '#04121a', background: NEON, borderRadius: 5, padding: '2px 7px', pointerEvents: 'none' }}
        >
          Sample
        </span>
        <div style={{ pointerEvents: 'none', userSelect: 'none' }} aria-hidden="true">
          <div className={`${styles.monthList} ${isClub ? styles.monthListClub : ''}`}>
            <ColumnHeaders djType={djType} />
            <div className={styles.monthItems}>
              <BookingRow
                booking={booking}
                djType={djType}
                userId={userId}
                actingRole="owner"
                clubDepositPct={20}
                taxPct={0}
                requireContract
                archive={false}
                payments={payments}
                onPaymentsChange={noop}
                onMutated={noop}
                canPro
                planner={planner}
                onPlannerChange={noop}
                riderEnabled={isClub}
                guestlistEnabled={isClub}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
