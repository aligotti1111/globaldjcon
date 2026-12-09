// Types and helpers for the booking_settings JSON field on users.
// Vanilla stores this as a JSON-stringified string in users.booking_settings.

import { currencySymbol } from '@/lib/constants';

// Per-day booking data keyed by YYYY-MM-DD in booking_settings.booking_days
// (used by club DJs for the public calendar view)
export interface DayData {
  booked?: boolean;
  unavailable?: boolean;
  eventName?: string;
  startTime?: string;     // 24h "HH:MM" format
  endTime?: string;       // 24h "HH:MM" format
  location?: string;      // free text or "Private" to hide event name
  ticketUrl?: string;
  ticketLabel?: string;   // CTA label e.g. "Buy Tickets"
  // ── Per-day rate overrides (club DJs only) ──────────────────────
  // When present, these win over the universal booking_settings rate
  // fields. Only set when the day's status is 'available' (no booked /
  // unavailable flag) — the owner editor doesn't expose them otherwise.
  // Each set behaves like the universal rates: switching rateType keeps
  // the dormant set intact for when it's switched back.
  rateType?: 'flat' | 'hourly' | 'offers';
  rate_with_system?: number | string;        // flat
  rate_with_decks?: number | string;
  rate_no_equip?: number | string;
  rate_hourly_with_system?: number | string; // hourly
  rate_hourly_with_decks?: number | string;
  rate_hourly_no_equip?: number | string;
  // Per-day booking-capacity override (club DJs). When set (1–3), it
  // wins over booking_settings.club_bookings_per_day for this date —
  // letting a DJ accept more bookings on a specific day. The calendar
  // cell fills diagonally in proportion to bookings / capacity.
  day_capacity?: number;
}

export type BookingDays = Record<string, DayData>;

// MOBILE-DJ per-day data. Different shape from club: tracks remaining
// `bookings_available` capacity (mobile DJs can have multiple bookings per
// day until that drops to zero, at which point the day is "Full").
// Stored under booking_settings.mob_booking_days.
export interface MobileDayData {
  booked?: boolean;
  unavailable?: boolean;
  eventName?: string;
  startTime?: string;
  endTime?: string;
  location?: string;        // 'Private' hides eventName publicly
  bookings_available?: number; // remaining capacity for this date
  // Signed percentage the DJ nudges THIS date's booking price by (e.g. +20 or
  // -10). Folded silently into the quoted price for bookings on this date — it
  // is deliberately NOT a discount/sale (no code, label, or strike-through), so
  // the client just sees the adjusted number as the price.
  price_adjust_pct?: number;
}

export type MobileBookingDays = Record<string, MobileDayData>;

// The full booking_settings object. The same JSON column holds both
// club-DJ and mobile-DJ booking config — different prefixes for each.
// Many fields are used by booking-form flows (Session B), not the calendar.
export interface BookingSettings {
  // ── Club DJ fields ───────────────────────────────────────────
  booking_enabled?: boolean;
  booking_days?: BookingDays;
  booking_window_months?: number; // default 12 — how far ahead visitors can navigate

  // Equipment selection — exactly ONE of these three should be true at a time.
  // Vanilla saves them as separate booleans rather than a single enum, so we
  // mirror that for round-trip safety with existing rows.
  equip_full?: boolean;          // "I provide Sound System & Decks/Controller"
  equip_full_detail?: string;    // free text describing the system
  equip_decks?: boolean;         // "I provide Decks/Controller only"
  equip_decks_detail?: string;   // free text describing the decks
  equip_none?: boolean;          // "I require all equipment from venue"
  equip_none_detail?: string;    // free text — specific equipment the DJ needs the venue to provide

  // Rate config — global default for every available date unless overridden
  // per-day in booking_days[key].rate*. Vanilla supports 3 rate types and
  // per-equipment pricing within flat/hourly modes.
  global_rate_type?: 'flat' | 'hourly' | 'offers' | string;
  allow_offers?: boolean;        // mirror of global_rate_type === 'offers'
  rate_currency?: string;        // ISO 4217 code (USD/EUR/GBP/...)
  // Club/bar DJ Rider — the DJ's default rider boxes (Technical/Visuals/
  // Beverages + any custom boxes) that seed each booking's rider. Persisted as a
  // FLAT array: field rows are { label, value }; box order + disabled state ride
  // along as marker rows ({ type:'box', title?, disabled? }). Legacy rows may
  // still carry { text } and are upgraded by normalizeRiderItems.
  rider_default?: { id: string; section: string; label?: string; value?: string; text?: string; type?: 'box' | 'field'; title?: string; disabled?: boolean }[];
  rider_mode?: 'upload' | 'custom'; // club/bar: how the default rider is built
  rider_pdf_url?: string | null;    // club/bar: default uploaded rider PDF (upload mode)
  rider_name?: string | null;       // club/bar: default rider name (both modes)
  rider_enabled?: boolean;       // club/bar: rider step turned on
  guestlist_enabled?: boolean;   // club/bar: guest-list step turned on
  base_rate?: number | string;
  // Flat-rate fields — used when global_rate_type === 'flat'.
  // These are the original fields (legacy code may still write/read them
  // ignoring rate type, so the public booking form does a fallback when
  // the hourly fields are missing).
  rate_with_system?: number | string;  // when DJ provides full system
  rate_with_decks?: number | string;   // when DJ provides only decks
  rate_no_equip?: number | string;     // when venue provides everything
  // Hourly-rate fields — used when global_rate_type === 'hourly'.
  // Stored independently so switching rate types doesn't overwrite the
  // other set of values; both can sit dormant and come back when the DJ
  // switches back. New accounts default to empty / 0.
  rate_hourly_with_system?: number | string;
  rate_hourly_with_decks?: number | string;
  rate_hourly_no_equip?: number | string;

  // ── Mobile DJ fields (mob_* prefix) ──────────────────────────
  // Same boolean booking_enabled controls both — vanilla checks this
  // alongside dj_type to decide which calendar to render.
  mob_booking_days?: MobileBookingDays;
  mob_booking_window?: number;      // default 24 — mobile DJs typically book further out
  mob_bookings_per_day?: number;    // default 1 — capacity per date
  // When true, the public calendar fills a day's red proportionally to how many
  // of that day's booking slots are taken (e.g. 1 of 3 = ~1/3 red). Off by
  // default: a day shows no red until it's completely booked, then fully red.
  mob_partial_fill?: boolean;
  mob_packages?: Record<string, MobilePackage[]>;  // 'general' | 'wedding' | 'mitzvah'
  mob_deposit_pct?: number;
  // Optional extras a host can add to ANY package at booking time (uplighting,
  // photo booth, extra hour, etc.). One global list across all event types —
  // not per-package. Each has a title, a single flat price, a photo and a
  // description. Selected add-ons' prices are folded into the booking's single
  // quoted_rate server-side (never a separate money column); the booking stores
  // only the chosen items (title + price) in its own `addons` jsonb for the
  // itemized display on the card, emails and contract. Mobile DJs only.
  mob_addons?: MobAddon[];

  // Club DJ daily capacity — how many bookings the DJ will accept on a
  // single date (1–3, default 1). A specific date can override this via
  // the per-day calendar editor (DayData.day_capacity).
  club_bookings_per_day?: number;
  // When true, days with some (but not all) capacity booked show a
  // proportional diagonal red fill on the public calendar. Default off.
  club_partial_fill?: boolean;

  // ── Discounts (both DJ types) ────────────────────────────────
  // Promo codes: DJ-created, entered by the client at booking. Sale: a
  // DJ-wide automatic % off applied to every quote while active. They do
  // NOT stack — the better of an applicable code and an active sale wins
  // (see computeDiscount). Both live here in booking_settings.
  promo_codes?: PromoCode[];
  sale?: Sale;
  // Past sales that have ended — archived automatically so the DJ can review
  // what they ran and start a fresh sale. Most recent first.
  sale_history?: Sale[];
  // Dates where discounts are blocked. Per date the DJ can turn off the
  // automatic sale and/or promo codes independently (e.g. peak dates that
  // shouldn't be discounted). Checked against the booking's EVENT date.
  exclusions?: DiscountExclusion[];
}

// A date on which discounts are blocked. `sale`/`codes` are independent so the
// DJ can, say, still honor codes on a date but suppress the site-wide sale.
export interface DiscountExclusion {
  date: string;   // ISO date (YYYY-MM-DD)
  sale?: boolean; // block the automatic sale on this date
  codes?: boolean; // block promo codes on this date
}

// A DJ-created promo code. Codes are matched case-insensitively.
export interface PromoCode {
  code: string;                 // e.g. "SPRING10" (stored/compared uppercased)
  type: 'percent' | 'flat';     // % off or flat amount off
  value: number;                // 10 (percent) or 100 (flat, in the DJ's currency)
  active?: boolean;             // on/off toggle (default true)
  expires?: string | null;      // ISO date (YYYY-MM-DD); null = no expiry
  maxUses?: number | null;      // usage cap; null = unlimited
  uses?: number;                // times redeemed so far
}

// A DJ-wide automatic sale — applies to every auto-quote while active.
export interface Sale {
  active?: boolean;
  percent?: number;            // % off (1–100)
  starts?: string | null;      // ISO date the DJ chooses; null = starts immediately
  ends?: string | null;        // ISO date; null = no end date
  started_at?: string | null;  // ISO timestamp set when the sale is activated
  ended_at?: string | null;    // ISO timestamp set when the sale is archived — the
                               // precise cutoff for attributing redemptions, so two
                               // sales that ran on the SAME day don't share a list
  // Whether to advertise the sale on the public profile. The sale still APPLIES
  // to quotes either way — this only controls the "X% off" badge. Undefined is
  // treated as true (shown), so existing sales keep advertising.
  show_on_profile?: boolean;
}

// Result of resolving the best discount for a quote.
export interface DiscountResult {
  amount: number;              // dollars off (already rounded)
  kind: 'sale' | 'code' | null; // which one applied
  label: string;               // e.g. "15% OFF" / "SPRING10 (10% off)"
}

// Today's date as YYYY-MM-DD in the given IANA timezone. Sale/promo windows
// are whole dates (starts/ends/expires are date-only), so the "is it active
// now?" test is a DATE comparison, not a timestamp one. Comparing date STRINGS
// against this key avoids the drift the old `new Date("…T00:00:00")` parse
// produced — that parsed in the runtime's local zone, so a UTC server and a
// browser in another zone could disagree about today near midnight. Passing
// the DJ's timezone makes every surface agree on the DJ's own calendar day;
// with no tz it falls back to the runtime's local date (previous behaviour).
export function todayKey(tz?: string, d: Date = new Date()): string {
  if (tz) {
    try {
      // en-CA formats as YYYY-MM-DD.
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(d);
    } catch { /* invalid tz → fall through to local */ }
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Is a promo code currently usable? (active, not expired, uses remaining)
export function isPromoUsable(p: PromoCode, tz?: string): boolean {
  if (!p || p.active === false) return false;
  // Expires at the END of its day: usable through p.expires inclusive.
  if (p.expires && p.expires < todayKey(tz)) return false;
  if (p.maxUses != null && (p.uses || 0) >= p.maxUses) return false;
  return true;
}

// Is a sale currently active?
export function isSaleActive(s: Sale | null | undefined, tz?: string): boolean {
  if (!s || !s.active) return false;
  if (!s.percent || s.percent <= 0) return false;
  // A start date is required: a percent with no start date is a draft, and a
  // start date in the future means the sale is only scheduled — neither is
  // active yet. This mirrors the DJ-facing status readout.
  if (!s.starts) return false;
  const today = todayKey(tz);
  if (s.starts > today) return false;        // scheduled (starts in the future)
  if (s.ends && s.ends < today) return false; // ended (last active day was s.ends)
  return true;
}

// Resolve the best discount for a subtotal. No stacking: the larger of the
// (optionally supplied) valid promo code and an active sale wins. Returns a
// zero/null result when nothing applies. `enteredCode` is what the client
// typed (may be empty). Discount never exceeds the subtotal.
export function computeDiscount(
  subtotal: number,
  settings: Pick<BookingSettings, 'promo_codes' | 'sale' | 'exclusions' | 'rate_currency'> | null | undefined,
  enteredCode?: string | null,
  eventDate?: string | null,
  // IANA timezone of the DJ whose discounts these are. Threaded through so the
  // sale/code windows resolve on the DJ's own calendar day (see todayKey).
  tz?: string
): DiscountResult {
  const none: DiscountResult = { amount: 0, kind: null, label: '' };
  if (!settings || !Number.isFinite(subtotal) || subtotal <= 0) return none;

  // Currency symbol for the flat-code label — the DJ's rate currency, not a
  // hardcoded "$" (a DJ priced in £/€ showed the wrong symbol on their receipt).
  const sym = currencySymbol(settings.rate_currency);

  // Date exclusions — if the booking's event date is flagged, block the sale
  // and/or codes independently on that day.
  const excl = eventDate
    ? (settings.exclusions || []).find((e) => e.date === eventDate)
    : undefined;
  const saleExcluded = !!excl?.sale;
  const codesExcluded = !!excl?.codes;

  const candidates: DiscountResult[] = [];

  // Sale
  if (!saleExcluded && isSaleActive(settings.sale, tz)) {
    const pct = Math.min(100, Math.max(0, settings.sale!.percent || 0));
    candidates.push({
      amount: (subtotal * pct) / 100,
      kind: 'sale',
      label: `${pct}% OFF`,
    });
  }

  // Promo code (only if the client entered one that matches + is usable)
  const typed = (enteredCode || '').trim().toUpperCase();
  if (!codesExcluded && typed && Array.isArray(settings.promo_codes)) {
    const match = settings.promo_codes.find(
      (p) => (p.code || '').trim().toUpperCase() === typed && isPromoUsable(p, tz)
    );
    if (match) {
      // Clamp here so the LABEL reflects what actually comes off: a percent is
      // 0–100, and a flat amount can never exceed the subtotal.
      const pct = Math.min(100, Math.max(0, match.value));
      const flat = Math.max(0, Math.min(subtotal, match.value));
      const amount = match.type === 'percent' ? (subtotal * pct) / 100 : flat;
      candidates.push({
        amount,
        kind: 'code',
        label:
          match.type === 'percent'
            ? `${match.code.toUpperCase()} (${pct}% off)`
            : `${match.code.toUpperCase()} (${sym}${flat.toLocaleString()} off)`,
      });
    }
  }

  if (candidates.length === 0) return none;
  // Better one wins.
  const best = candidates.reduce((a, b) => (b.amount > a.amount ? b : a));
  best.amount = Math.min(subtotal, Math.round(best.amount));
  return best;
}

// Mobile DJ package — used by the booking form (Session B) but declared
// here so the type lives with the rest of booking_settings.
export interface MobilePackage {
  title?: string;
  details?: string;          // HTML-formatted package details
  photo?: string;            // main sample photo URL (slot 1, shown on card)
  photos?: string[];         // additional sample photos (slots 2-4), shown as
                             // thumbnails in the booking-form lightbox
  price4?: number | string;  // 4hr rate (legacy; kept in sync with priceTiers)
  price5?: number | string;  // 5hr rate (legacy)
  price6?: number | string;  // 6hr rate (legacy)
  // Generalized hour-based pricing. When present, this is the source of truth;
  // price4/5/6 are kept in sync for backward compatibility. Each entry is an
  // hour count and the flat price for an event up to that length.
  priceTiers?: Array<{ hours: number; price: number | string }>;
  overtime?: number | string; // per-hour overtime rate
  reqAll?: boolean;          // "Price on request" — no auto-quote
  // Wedding cocktail-hour add-on. When cocktailIncluded is false, the
  // cocktailPrice is charged on top of the package price if the booker opts
  // into cocktail-hour music. When true/undefined, cocktail hour is bundled.
  cocktailIncluded?: boolean;
  cocktailPrice?: number | string;
  // General/Mitzvah only: when true, DJ does not offer a separate cocktail-hour
  // price, and the booking form hides the "Add Cocktail Hour" option.
  cocktailNotOffered?: boolean;
  // Hours the DJ needs to set up before the event start time (per package).
  setupHours?: string | number;
}

// An optional extra a mobile host can add to ANY package at booking time
// (uplighting, photo booth, extra hour, monogram, etc.). One flat price each.
// Stored in booking_settings.mob_addons. When the host selects one, its price
// is folded into the booking's single quoted_rate server-side — there is no
// separate add-ons money column; the booking keeps the chosen items (title +
// price) in its own `addons` jsonb only for the itemized display.
export interface MobAddon {
  title?: string;
  price?: number | string; // single flat price for this add-on
  photo?: string;          // one sample photo URL
  details?: string;        // description (plain text or light HTML)
  // Only ACTIVE add-ons are offered to hosts at booking. The DJ activates each
  // one explicitly (per card) once it's filled in; inactive ones stay saved but
  // hidden from the booking form.
  active?: boolean;
}

// Canonical, sorted list of valid pricing tiers for a package. Uses
// priceTiers when present; otherwise falls back to the legacy price4/5/6
// fields so existing packages keep working. Only tiers with a positive
// price and positive hours are returned, ascending by hours.
export function packageTiers(pkg: MobilePackage | null | undefined): Array<{ hours: number; price: number }> {
  if (!pkg) return [];
  const raw: Array<{ hours: unknown; price: unknown }> =
    Array.isArray(pkg.priceTiers) && pkg.priceTiers.length
      ? pkg.priceTiers
      : [
          { hours: 4, price: pkg.price4 },
          { hours: 5, price: pkg.price5 },
          { hours: 6, price: pkg.price6 },
        ];
  return raw
    .map((t) => ({ hours: Number(t.hours), price: Number(t.price) }))
    .filter((t) => Number.isFinite(t.hours) && t.hours > 0 && Number.isFinite(t.price) && t.price > 0)
    .sort((a, b) => a.hours - b.hours);
}

// Vanilla stores booking_settings as a JSON string. This helper parses it
// safely — returns null on missing data or invalid JSON.
export function parseBookingSettings(raw: unknown): BookingSettings | null {
  if (!raw) return null;
  // A jsonb column — or a route that (incorrectly) stored a raw object — hands
  // us an OBJECT, not a string. Accept it directly so equipment/rates aren't
  // silently lost just because the value wasn't stringified. This RECOVERS any
  // account whose booking_settings was written as an object.
  if (typeof raw === 'object') return raw as BookingSettings;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      // Guard the double-encoded case: a JSON string stored inside the blob.
      if (typeof parsed === 'string') {
        try { const again = JSON.parse(parsed); if (again && typeof again === 'object') return again as BookingSettings; } catch { /* fall through */ }
      }
      if (parsed && typeof parsed === 'object') return parsed as BookingSettings;
    } catch {
      // Bad JSON — vanilla silently swallows errors here too
    }
  }
  return null;
}

// Format "13:30" → "1:30 PM" — matches vanilla formatTime12.
export function formatTime12(t: string | null | undefined): string {
  if (!t) return '';
  const [h, mi] = t.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(mi)) return '';
  const p = h < 12 ? 'AM' : 'PM';
  const h12 = (h % 12) || 12;
  return `${h12}:${String(mi).padStart(2, '0')} ${p}`;
}

// Strip "X County" + trailing country names from location strings —
// vanilla does this to show cleaner location labels.
// E.g. "Brooklyn, Kings County, New York, United States" → "Brooklyn, New York"
export function cleanLocation(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/,\s*[^,]+ County/i, '')
    .replace(
      /,\s*(United States|USA|UK|United Kingdom|Canada|Australia|Germany|France|Spain|Italy|Netherlands|Sweden|Norway|Denmark|New Zealand|Singapore|South Africa|UAE|India|Japan|Mexico|Brazil|Switzerland|Ireland)\s*$/i,
      ''
    )
    .trim();
}

// Window label: "12 Months" / "1 Year" / "3 Years" — matches vanilla pubCalWindowLabel.
export function windowLabel(months: number): string {
  if (months < 12) {
    return `${months} Month${months > 1 ? 's' : ''}`;
  }
  const years = months / 12;
  return `${years} Year${years > 1 ? 's' : ''}`;
}
