// lib/siteTour.ts — step definitions for the guided "Site Tour".
//
// Each step points at a REAL nav element via its `data-tour="<target>"`
// attribute (added in Header.tsx and the menu components). The SiteTour engine
// spotlights that element and shows the copy below. Steps whose target isn't on
// the page right now are skipped automatically, so the same list is safe across
// pages and layouts.
//
// Three variants, because the nav differs:
//   • dj-free       — a DJ without an active subscription/comp (booking engine
//                     locked; tour nudges them toward subscribing).
//   • dj-subscribed — a DJ with booking access (full toolset).
//   • host          — a host who books DJs.

export type TourStep = {
  /** Matches a data-tour="…" attribute on a real nav element. */
  target: string;
  title: string;
  body: string;
};

export type TourVariant = 'dj-free' | 'dj-subscribed' | 'host';

export function tourSteps(variant: TourVariant): TourStep[] {
  if (variant === 'host') {
    return [
      {
        target: 'host-menu',
        title: 'Your account menu',
        body: 'Your upcoming events and account settings live here. Open it any time to get back to your bookings.',
      },
      {
        target: 'booking-requests',
        title: 'Your requests',
        body: 'The booking requests you’ve sent to DJs show up here — see which ones are still awaiting a reply.',
      },
      {
        target: 'bell',
        title: 'Activity alerts',
        body: 'You’ll get a heads-up here whenever a DJ acts on your booking — accepts it, sends a contract, or requests a deposit.',
      },
      {
        target: 'inbox',
        title: 'Inbox',
        body: 'Message your DJs directly from here — every thread is in one place.',
      },
    ];
  }

  if (variant === 'dj-free') {
    return [
      {
        target: 'account-menu',
        title: 'Your account menu',
        body: 'Edit your public profile and account settings here. Subscribe to unlock the full booking engine — packages, contracts, payments and finance.',
      },
      {
        target: 'setup',
        title: 'Activate your booking engine',
        body: 'This checklist walks you through the steps to go live. Finish it and subscribe, and hosts can start booking you.',
      },
      {
        target: 'booking-requests',
        title: 'Booking requests',
        body: 'Once you’re subscribed, incoming booking requests from hosts land here to accept, counter, or decline.',
      },
      {
        target: 'inbox',
        title: 'Inbox',
        body: 'Message clients and hosts from here. Every conversation stays in one place.',
      },
    ];
  }

  // dj-subscribed
  return [
    {
      target: 'account-menu',
      title: 'Your account menu',
      body: 'Your public profile, profile editor, booking settings, finance and sign-out all live here.',
    },
    {
      target: 'booking-requests',
      title: 'Booking requests',
      body: 'New booking requests from hosts show up here — accept, counter, or decline them.',
    },
    {
      target: 'bell',
      title: 'Activity alerts',
      body: 'A heads-up whenever a host acts on one of your bookings — signs a contract, pays a deposit, fills in a planner, and more.',
    },
    {
      target: 'code-search',
      title: 'Find a booking fast',
      body: 'Paste the reference code from a payment link to jump straight to that booking.',
    },
    {
      target: 'inbox',
      title: 'Inbox',
      body: 'Your message threads with clients. Unread messages show a badge here.',
    },
  ];
}
