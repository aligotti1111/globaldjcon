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

// ── Booking Settings → Packages / Rates walkthrough ──────────────────────────
// Launched from the Packages (mobile) or Rates (club) tab in Booking Settings.
// Two completely different layouts, so two completely different tours:
//   • mobile → packages by event type (General Events list + per-package editor)
//   • club   → equipment choice + the rate table tied to it
export function packagesTourSteps(djType: 'club' | 'mobile'): TourStep[] {
  if (djType === 'club') {
    return [
      {
        target: 'rates-equip',
        title: 'Start with your equipment',
        body: 'Pick what you bring to a gig — full system, decks only, or no equipment. Your rates below are tied to this choice, so the venue is quoted the right number automatically.',
      },
      {
        target: 'rates-section',
        title: 'Set your rates',
        body: 'These are your default rates — flat, hourly, or “make me an offer.” They apply to every booking unless you override a specific date from the calendar. Hit Save when you’re done.',
      },
    ];
  }
  return [
    {
      target: 'pkg-section',
      title: 'Build the packages clients book',
      body: 'This is where you create the packages a host picks from when they book you — title, what’s included, pricing and photos. A host sees each package exactly as you set it up here.',
    },
    {
      target: 'pkg-types',
      title: 'Your event-type lists',
      body: 'General Events is the default list that covers every event you take. Pull out specific types — weddings, bar/bat mitzvahs — to give each its own packages and prices.',
    },
    {
      target: 'pkg-addons',
      title: 'Add-ons & extras',
      body: 'Optional extras a client can tack onto any package when they book — uplighting, a photo booth, extra hours. Set them once here and every package can offer them.',
    },
    {
      target: 'pkg-remove',
      title: 'Put this event type back under General',
      body: 'The ✕ next to a pulled-out event type folds it back into General Events — its own packages go away and it uses the General pricing again.',
    },
    {
      target: 'pkg-addpackage',
      title: 'Add another package',
      body: 'DJs often make available different packages with different varieties of equipment. Each package gets its own title, pricing and photos.',
    },
    {
      target: 'pkg-custom',
      title: 'Add custom pricing for a type',
      body: 'Pick an event type here to give it its own pricing, separate from General Events — perfect when weddings cost more than a birthday party.',
    },
    {
      target: 'pkg-edittypes',
      title: 'Edit the event types you DJ',
      body: 'Add or rename the kinds of events you take on. Those choices are what a host sees when they start a booking request.',
    },
  ];
}

// ── Dashboard "sample booking" walkthrough ───────────────────────────────────
// A separate tour, launched from the SampleBooking demo card on the Dashboard.
// Targets the data-tour anchors inside that card (sample-booking / sample-event
// / sample-pipeline / sample-money / sample-actions). Copy is tailored to the
// DJ type so a club DJ and a wedding DJ each see their own world described.
export function bookingTourSteps(djType: 'club' | 'mobile'): TourStep[] {
  const isClub = djType === 'club';
  return [
    {
      target: 'sample-card',
      title: 'This is a booking card',
      body: 'A real booking looks exactly like this. One lands on your Dashboard the moment a host requests you — this one is just an example you can dismiss any time.',
    },
    {
      target: 'sample-card',
      title: 'Date, time and event',
      body: isClub
        ? 'The venue, your set time and set type sit across the top row, so you can scan the night at a glance.'
        : 'The client, the venue, the date and run-of-show times sit across the top row, so you can scan the event at a glance.',
    },
    {
      target: 'sample-card',
      title: 'The pipeline icons',
      body: isClub
        ? 'The icons track each stage — contract, deposit, guest list and invoice. Each one lights up as that step is done, so you always know what’s left.'
        : 'The icons track each stage — contract, deposit, planner and invoice. Each one lights up as that step is done, so you always know what’s left.',
    },
    {
      target: 'sample-card',
      title: 'Open it to take action',
      body: isClub
        ? 'Click a booking to expand it — send your contract or rider, request the deposit, mark the balance paid, and message the venue, all from the card.'
        : 'Click a booking to expand it — send the contract, request the deposit or balance, send the planner, and message the client, all from the card.',
    },
  ];
}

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
      target: 'inbox',
      title: 'Inbox',
      body: 'Your message threads with clients. Unread messages show a badge here.',
    },
  ];
}
