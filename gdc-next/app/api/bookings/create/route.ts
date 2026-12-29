// POST /api/bookings/create
//
// Server-side booking creation for the public booking forms
// (MobileBookingForm + ClubBookingForm). This route closes a trust-boundary
// hole: bookings used to be INSERTed straight from the browser with
// client-computed money fields (quoted_rate / discount_amount /
// deposit_amount / …) that a logged-in booker could forge in devtools
// before submit — and the forged price then flowed into the DJ's card,
// the emails, and the DocuSeal contract.
//
// The client now sends only its CHOICES — package index, times, promo code,
// equipment, offer amount — and this route re-derives EVERY money field and
// package snapshot from the DJ's own booking_settings, using the SAME pure
// helpers the client uses for its live preview (calcPrice / computeDiscount /
// computeRate). Honest users therefore get numbers identical to what the
// form showed them.
//
// The client may also send `expectedTotal` (the total its preview showed).
// It is used ONLY to detect pricing drift — the DJ changed rates, a sale
// ended, or a promo code expired between page load and submit. On a
// mismatch we return 409 ("pricing changed, please review") instead of
// silently booking at a different price. expectedTotal is NEVER trusted
// for storage.
//
// Body (discriminated by bookingType):
//   { bookingType: 'mobile', djId, dateKey, eventType, eventTypeOther,
//     eventSubType, birthdayAge, surprise, venueName, venueAddress,
//     venueLat, venueLon, room, guests, startTime, endTime, phone,
//     cocktailNeeded, cocktailStart, cocktailSameRoom, packageIndex,
//     promoCode, message, expectedTotal }
//   { bookingType: 'club', djId, dateKey, country, venueType, setType,
//     venueName, venueAddress, phone, venueLat, venueLon, startTime,
//     endTime, equipment, venueEquipDetail, offerAmount, promoCode,
//     notes, expectedTotal }
//
// requester_id ALWAYS comes from the session — never from the body.
// Returns: { ok: true, id, booking: <server-computed money snapshot> }

import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getActingContext } from '@/lib/acting';
import { mobEventLabel, parseCustomEventTypes } from '@/lib/constants';
import {
  type BookingSettings,
  type MobilePackage,
  type DayData,
  type DiscountResult,
  parseBookingSettings,
  computeDiscount,
} from '@/app/(main)/[slug]/bookingSettings';
import {
  calcPrice,
  applyDayPriceAdjust,
  getPackageCategory,
  resolvePackage,
  buildEventDetails,
} from '@/app/(main)/[slug]/mobileBookingForm';
import { computeRate } from '@/app/(main)/[slug]/clubRate';
import { isFullName, normalizeName } from '@/lib/fullName';
// Shared with /api/account/contact-email — account settings had no check at
// all, which let a host claim a DJ's address. One rule, two callers.
import { contactEmailConflict } from '@/lib/contactEmail';
import { sanitizeRichHtml } from '@/lib/sanitizeBio';

export const runtime = 'nodejs';
export const maxDuration = 15;

// "HH:MM" 24-hour — the only shape MOB_TIME_OPTIONS ever produces.
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// "YYYY-MM-DD" — the calendar's dateKey shape.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Sanity cap for club offers. The offer is genuinely booker-chosen money
// (it can't be recomputed server-side, only bounded), so require a real
// positive amount below an obviously-absurd ceiling. The old client check
// (`offerNum && !isNaN(offerNum)`) let NEGATIVE offers straight through.
const MAX_OFFER = 1_000_000;

function bad(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const boolOrNull = (v: unknown): boolean | null =>
  v === true ? true : v === false ? false : null;

// Drift check between the client's previewed total and our recomputed one.
// Both sides compute in plain JS floats from the same inputs, so honest
// submissions match exactly; the epsilon only absorbs JSON round-tripping.
function totalsDiffer(expected: number | null, actual: number | null): boolean {
  if (expected == null || actual == null) {
    return (expected == null) !== (actual == null);
  }
  return Math.abs(expected - actual) > 0.005;
}

// Vanilla effective-slug fallback — mirrors deriveSlugFromName in
// app/(main)/[slug]/page.tsx (dj-profile.html line 429). The forms used to
// insert dj_slug from the ProfileView prop, which is users.slug with this
// derivation as fallback; we reproduce that here so dj_slug can come from
// the server instead of the request body.
function deriveSlugFromName(name: string | null | undefined): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// Make the per-code `maxUses` cap real and exact. isPromoUsable() refuses a
// code once `uses >= maxUses`, but `uses` is never otherwise maintained — so
// instead of trusting a stored counter (which a lost increment or a race could
// desync), we count how many existing bookings already redeemed this code for
// this DJ and feed THAT into the matching code's `uses` before the discount is
// computed. The count is the bookings that already consumed the code, so the
// cap check runs against the true redemption total. No-op for uncapped codes.
async function applyLiveUsageCount(
  djId: string,
  code: string,
  settings: BookingSettings,
): Promise<void> {
  const target = (code || '').trim().toUpperCase();
  if (!target || !Array.isArray(settings.promo_codes)) return;
  const capped = settings.promo_codes.find(
    (p) => (p.code || '').trim().toUpperCase() === target && p.maxUses != null,
  );
  if (!capped) return; // uncapped → nothing to enforce
  try {
    const admin = createAdminClient();
    const { count } = await admin
      .from('bookings')
      .select('id', { count: 'exact', head: true })
      .eq('dj_id', djId)
      // discount_code isn't in the generated column union (it's written via the
      // same untyped-insert cast the payload uses), so cast the filter.
      .eq('discount_code' as never, target as never);
    capped.uses = count || 0;
  } catch (e) {
    // On a count failure, leave `uses` as stored rather than fail the booking.
    console.warn('[bookings/create] promo usage count failed:', e);
  }
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  // Staff logins (active team members) may not book DJs — booking is for
  // owners and hosts only. Mirrors the hidden Book Now tab in the UI.
  const acting = await getActingContext(user.id);
  if (acting.isMember) {
    return NextResponse.json(
      { error: 'Team member accounts cannot book DJs. Use a personal host account to book.' },
      { status: 403 },
    );
  }

  // DJs can't book other DJs — booking is for hosts (and venue/club accounts).
  // Only role 'dj' is blocked here; teammates are already stopped above.
  {
    const { data: me } = await supabase
      .from('users')
      .select('role, slug, email_verified')
      .eq('id', user.id)
      .maybeSingle<{ role: string | null; slug: string | null; email_verified: boolean | null }>();
    // A DJ/venue profile has a slug; hosts don't. Block anyone with a slug
    // that isn't a venue (catches old DJ accounts with a legacy/blank role).
    if (me?.slug && me.role !== 'venue') {
      return NextResponse.json(
        { error: "DJ accounts can't book other DJs. Use a host account to book." },
        { status: 403 },
      );
    }
    // Require a confirmed email before booking. This was only ever enforced in
    // the UI (the booking form is hidden until verified), so a stale client or
    // a direct request could still create a booking with an unverified address
    // — the exact thing verification exists to prevent. Enforce it here too.
    // A phone-signup host has NO auth email (nothing to verify) and is exempt,
    // matching AuthProvider's rule; they give an email at their first booking.
    if (user.email && me?.email_verified !== true) {
      return NextResponse.json(
        { error: 'Please confirm your email before sending a booking request. Check your inbox for the verification link.' },
        { status: 403 },
      );
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad('Invalid JSON body');
  }

  const bookingType = str(body.bookingType);
  if (bookingType !== 'mobile' && bookingType !== 'club') {
    return bad('Invalid bookingType');
  }


  /**
   * Remember where to send this host's paperwork.
   *
   * Only ever called with a value when the account had no email — a host who
   * signed up by phone. Written once and then reused forever, which is why the
   * booking form only asks the first time.
   *
   * Deliberately does NOT overwrite an existing contact_email: if they already
   * gave us one, a later booking shouldn't silently redirect their contracts
   * to a different address just because they typed something else.
   *
   * Best-effort. A failed profile write must never lose a booking that already
   * inserted — they can still be reached on the number they signed up with.
   */
  async function saveContactEmail(userId: string, email: string): Promise<void> {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    try {
      const adminDb = createAdminClient();
      const { data: existing } = await adminDb
        .from('users')
        .select('contact_email')
        .eq('id', userId)
        .maybeSingle<{ contact_email: string | null }>();
      if (existing?.contact_email) return; // already known — leave it alone
      await adminDb
        .from('users')
        .update({ contact_email: email } as unknown as never)
        .eq('id', userId);
    } catch (e) {
      console.warn('[bookings/create] contact_email save failed:', e);
    }
  }

  /**
   * Remember the booker's phone on their profile so the next booking prefills
   * it instead of asking again. The form reads users.sms_phone as the "known
   * phone"; without this write it stays empty and every booking re-asks.
   *
   * Writes only when sms_phone is currently empty — a later booking with a
   * different number typed in shouldn't silently overwrite the number their
   * account (and text notifications) are tied to. Best-effort: a failed write
   * never loses the booking that already inserted.
   */
  async function saveSmsPhone(userId: string, phoneVal: string): Promise<void> {
    if (!phoneVal) return;
    try {
      const adminDb = createAdminClient();
      const { data: existing } = await adminDb
        .from('users')
        .select('sms_phone')
        .eq('id', userId)
        .maybeSingle<{ sms_phone: string | null }>();
      if (existing?.sms_phone) return; // already known — leave it alone
      await adminDb
        .from('users')
        .update({ sms_phone: phoneVal } as unknown as never)
        .eq('id', userId);
    } catch (e) {
      console.warn('[bookings/create] sms_phone save failed:', e);
    }
  }

  const djId = str(body.djId);
  const dateKey = str(body.dateKey);
  if (!djId) return bad('Missing djId');
  if (!DATE_RE.test(dateKey)) return bad('Invalid event date');


  // Load the DJ server-side — booking_settings is the single source of
  // truth for every money field. It's a JSON *string* on users.
  const admin = createAdminClient();
  const { data: djRow, error: djErr } = await admin
    .from('users')
    .select('id, name, slug, booking_settings, mob_custom_event_types, mob_specialty_types, timezone, blocked_users, no_request_users, email_verified')
    .eq('id', djId)
    .maybeSingle<{
      id: string;
      name: string | null;
      slug: string | null;
      booking_settings: string | null;
      mob_custom_event_types: unknown;
      timezone: string | null;
      blocked_users: string[] | null;
      no_request_users: string[] | null;
      email_verified: boolean | null;
    }>();
  if (djErr) return bad('DJ lookup failed: ' + djErr.message, 500);
  if (!djRow) return bad('DJ not found.', 404);

  // The DJ's booking engine is not live until their own email is confirmed.
  // The public profile hides the calendar in this state, but guard the API too
  // so a direct POST (embed link, saved form) can't slip a booking through.
  if (djRow.email_verified !== true) {
    return bad('This DJ isn’t accepting bookings yet.', 403);
  }

  // The DJ can turn off incoming requests from a specific host. Two levels:
  //   • blocked_users     — full block (also cuts messaging).
  //   • no_request_users  — requests off only; messaging + any existing
  //                         confirmed booking stay intact.
  // Either one stops a NEW request here. Enforced server-side (the booking form
  // never sees these lists), and phrased generically so we don't reveal which.
  {
    const noReq = djRow.no_request_users || [];
    const blk = djRow.blocked_users || [];
    if (blk.includes(user.id) || noReq.includes(user.id)) {
      return bad(
        'This DJ is not accepting new booking requests from you at this time.',
        403,
      );
    }
  }

  const settings: BookingSettings = parseBookingSettings(djRow.booking_settings) || {};
  const djSlug = djRow.slug || deriveSlugFromName(djRow.name) || null;
  // The DJ's own timezone decides whether a sale/code window is "active today"
  // (see computeDiscount / isSaleActive). Without it the server would judge the
  // window in UTC while the booker's browser judged it locally — they could
  // disagree near midnight and trip the price-drift guard below.
  const djTz = djRow.timezone || undefined;

  // Shared non-money fields
  const venueName = str(body.venueName).trim();
  const venueAddress = str(body.venueAddress).trim();
  const phone = str(body.phone).trim();
  // Per-booking text-notification opt-in (checkbox next to the phone field).
  // When true, the host gets a text on accept/deny/contract/deposit for THIS
  // booking. Stored on the booking, so it works even for hosts with no account.
  const smsOptIn = body.smsOptIn === true || body.smsOptIn === 'true';
  // Sent only by hosts whose account has no email (phone signups). Stored on
  // their profile so every email after this — offer, confirmation, contract,
  // planner, cancellation — has somewhere to go. See the write below.
  const contactEmail = str(body.contactEmail).trim().toLowerCase();
  // Sent only when the account's stored name was missing a surname. Validated
  // here as well as in the browser — the form is a convenience, this is the
  // boundary, and a contract with half a name on it is the thing being
  // prevented.
  const fullName = normalizeName(str(body.fullName));

  // Refuse the booking if the delivery address belongs to someone else.
  // Runs before either insert — a booking that exists but whose paperwork is
  // addressed to a stranger is exactly the failure this prevents.
  const emailConflict = await contactEmailConflict(user.id, contactEmail);
  if (emailConflict) return bad(emailConflict);
  // Only enforced when the client sent one. An account that already has a
  // complete name sends null, and this is skipped — the browser decided that,
  // but the write below re-reads the stored name anyway, so a client lying
  // either way can't do damage.
  if (fullName && !isFullName(fullName)) {
    return bad('Please enter your first and last name.');
  }
  const startTime = str(body.startTime);
  const endTime = str(body.endTime);
  const venueLat = numOrNull(body.venueLat);
  const venueLon = numOrNull(body.venueLon);
  // Capped so a hostile client can't send a megabyte "code" into the matcher.
  const promoCode = str(body.promoCode).trim().toUpperCase().slice(0, 64);
  const hasExpected = Object.prototype.hasOwnProperty.call(body, 'expectedTotal');
  const expectedTotal = hasExpected ? numOrNull(body.expectedTotal) : null;

  if (!venueName) return bad('Please enter the venue name.');
  if (!venueAddress) return bad('Please enter the venue address.');
  if (!phone) return bad('Please enter your phone number.');
  if (!startTime || !TIME_RE.test(startTime)) return bad('Please select a valid start time.');
  if (endTime && !TIME_RE.test(endTime)) return bad('Please select a valid end time.');

  // ────────────────────────────────────────────────────────────────────
  // MOBILE branch — package-priced bookings (MobileBookingForm)
  // ────────────────────────────────────────────────────────────────────
  if (bookingType === 'mobile') {
    const eventType = str(body.eventType);
    const eventTypeOther = str(body.eventTypeOther);
    const eventSubType = str(body.eventSubType);
    const birthdayAge = str(body.birthdayAge);
    const surprise = body.surprise === true;
    const room = str(body.room);
    const guests = str(body.guests);
    const message = str(body.message);
    const cocktailNeeded = boolOrNull(body.cocktailNeeded);
    const cocktailStart = str(body.cocktailStart);
    const cocktailSameRoom = boolOrNull(body.cocktailSameRoom);
    const ceremonyNeeded = boolOrNull(body.ceremonyNeeded);
    const ceremonyStart = str(body.ceremonyStart);
    const ceremonySameRoom = boolOrNull(body.ceremonySameRoom);
    const rawPackageIndex = body.packageIndex;
    const packageIndex =
      typeof rawPackageIndex === 'number' && Number.isInteger(rawPackageIndex)
        ? rawPackageIndex
        : null;

    if (!eventType) return bad('Please select an event type.');
    if (cocktailStart && !TIME_RE.test(cocktailStart)) {
      return bad('Please select a valid cocktail hour start time.');
    }
    if (ceremonyStart && !TIME_RE.test(ceremonyStart)) {
      return bad('Please select a valid ceremony start time.');
    }

    // ── DUPLICATE-REQUEST GUARDRAIL (mobile only) ───────────────────────────
    // A host can't send ANOTHER request for the SAME date + start time at the
    // SAME venue while a prior request is still live. Two cases:
    //   • same DJ   → they're re-requesting a slot they already have in flight.
    //   • other DJ  → they've already asked a DIFFERENT DJ for that exact slot.
    // Both are blocked with a clear message so a host can't double-book a time
    // and place across DJs. A declined or cancelled prior request does NOT block
    // — they're free to try again. Keyed by the session user, the date, the
    // start time and the venue (name + address, as typed on the form).
    try {
      // 'counter' (DJ sent a price back) and 'approved' are live too, not just
      // 'pending'. Only 'denied'/'cancelled' free the host to re-request.
      // Fetch up to a few matches (not just one) so the same-DJ vs other-DJ
      // message is accurate even if the host somehow has live rows for both.
      const { data: liveDup, error: dupErr } = await admin
        .from('bookings')
        .select('id, dj_id')
        .eq('requester_id', user.id)
        .eq('booking_type', 'mobile')
        .eq('event_date', dateKey)
        .eq('start_time', startTime)
        .eq('venue_name', venueName)
        .eq('venue_address', venueAddress)
        .in('status', ['pending', 'counter', 'approved'])
        .limit(10);
      // Fail open — a broken guardrail must never block a real booking — but log
      // it so a silently-failing check is visible.
      if (dupErr) {
        console.warn('[bookings/create] duplicate-request check failed:', dupErr.message);
      } else if (Array.isArray(liveDup) && liveDup.length > 0) {
        const rows = liveDup as Array<{ dj_id?: string }>;
        const sameDj = rows.some((r) => r.dj_id === djRow.id);
        return NextResponse.json(
          {
            error: sameDj
              ? 'You already have an active request with this DJ for that date, time and venue. Check your bookings instead of sending another one.'
              : 'You already have an active request with another DJ for that date, time and venue. Resolve or cancel that one before requesting a different DJ for the same slot.',
            code: 'DUPLICATE_REQUEST',
          },
          { status: 409 },
        );
      }
    } catch (e) {
      // Any thrown error (network/fetch) also fails open — never block a booking
      // because the guardrail check itself broke.
      console.warn('[bookings/create] duplicate-request check threw:', e);
    }

    // Derivations — EXACT mirror of MobileBookingForm's submit handler.
    const isWedding = eventType === 'weddings';
    const wantsCocktail = isWedding && cocktailNeeded === true;
    const wantsCeremony = isWedding && ceremonyNeeded === true;
    const cat = getPackageCategory(eventType);
    const packagesAll = settings.mob_packages || {};
    // Event types the DJ marked as "specialty" — they own their packages and
    // never inherit General's prices. A specialty type with no priced list of
    // its own resolves to a quote (price computed as null), so the booking is
    // stored as a quote request, matching what the host saw on the form.
    const specialtyTypes: string[] = (() => {
      const raw = (djRow as { mob_specialty_types?: unknown }).mob_specialty_types;
      let arr: unknown = raw;
      if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { arr = null; } }
      if (Array.isArray(arr)) return arr.filter((x): x is string => typeof x === 'string');
      return ['weddings', 'mitzvah'];
    })();
    // Wedding/Mitzvah packages INHERIT title, details and main photo from the
    // General package at the SAME index when their own field is blank — that's
    // exactly what the booking form displays. Without mirroring that here we
    // stored package_title: null for a package the booker clearly saw named
    // (package_index was set, title wasn't), and the emails/contract showed no
    // package at all.
    const generalPkgs: MobilePackage[] = packagesAll.general || [];
    const hasAnyPackages = Object.values(packagesAll).some((arr) =>
      Array.isArray(arr) && arr.some((p) => p && p.title && p.title.trim())
    );
    const depositPct = settings.mob_deposit_pct || 0;

    if (wantsCocktail) {
      if (!cocktailStart) return bad('Please select a cocktail hour start time.');
      if (cocktailSameRoom == null) {
        return bad('Please choose whether the cocktail hour is in the same room as the reception.');
      }
    }
    if (wantsCeremony) {
      if (!ceremonyStart) return bad('Please select a ceremony start time.');
      if (ceremonySameRoom == null) return bad('Please choose whether the ceremony is in the same room as the reception.');
    }
    // cocktailWarn — same condition as the client (cocktail must start
    // before the reception/event start).
    if (cocktailNeeded === true && cocktailStart && startTime && cocktailStart >= startTime) {
      return bad(`Cocktail hour start time must be before the ${isWedding ? 'reception' : 'event'} start time.`);
    }

    // Package selection — only validated when the DJ has packages at all.
    // No-packages mode → pure quote request (price/deposit/package null).
    let selectedPkg: MobilePackage | null = null;
    if (hasAnyPackages) {
      if (packageIndex == null || packageIndex < 0) return bad('Please select a package.');
      selectedPkg = (resolvePackage(packagesAll, eventType, packageIndex, specialtyTypes) as unknown as MobilePackage | null) ?? null;
      if (!selectedPkg) return bad('Invalid package selected.');
    }

    // Resolve the package's display fields the SAME way the booking form does:
    // a Wedding/Mitzvah package with a blank title/details/photo inherits from
    // the General package at the same index. Storing the raw (blank) value is
    // what produced bookings with a package_index but no package_title.
    const pkgFallback: MobilePackage =
      (packageIndex != null && packageIndex >= 0 ? generalPkgs[packageIndex] : undefined) || {};
    const pkgTitleResolved =
      (selectedPkg?.title?.trim() || pkgFallback.title?.trim()) || null;
    // Snapshot the package's rich-text details onto the booking, but run the
    // allowlist sanitizer first. This HTML is authored by the DJ and later
    // rendered (dangerouslySetInnerHTML) in host-facing surfaces — booking
    // cards, emails, invoices — so a different user sees it. Sanitizing here,
    // at the authoritative snapshot, means every host-facing read of this
    // booking's details is XSS-safe regardless of the render site.
    const pkgDetailsRaw = (selectedPkg?.details || pkgFallback.details) || null;
    const pkgDetailsResolved = pkgDetailsRaw ? sanitizeRichHtml(pkgDetailsRaw) : null;
    const pkgMainPhoto = selectedPkg?.photo || pkgFallback.photo || null;

    // The DJ's per-date price nudge (signed %, 0 when unset). Applied via the
    // SAME helper the client uses, so the authoritative quoted_rate matches the
    // client's previewed total and never trips the drift guard below.
    const dayAdjustPct = settings.mob_booking_days?.[dateKey]?.price_adjust_pct ?? 0;

    // Recompute EVERYTHING money-related server-side — same helpers, same
    // order, same rounding as the client's submit handler.
    const finalPrice = hasAnyPackages && selectedPkg
      ? applyDayPriceAdjust(
          calcPrice(selectedPkg, startTime, endTime, depositPct, wantsCocktail, cocktailStart, wantsCeremony),
          dayAdjustPct,
        )!
      : { isQuote: true, price: null, overtimeHours: 0, depositAmount: null, cocktailAddon: 0, ceremonyAddon: 0 };

    // ADD-ONS — the host's selected extras. The client sends only the chosen
    // INDEXES; we re-read each add-on's price from the DJ's own
    // booking_settings.mob_addons (never trust a client-sent price) and fold the
    // total into the subtotal before discount/tax/deposit, exactly like the
    // client preview. A snapshot (title + price, frozen now) is stored on the
    // booking's `addons` jsonb for the itemized display — there is no separate
    // add-ons money column; the price lives inside quoted_rate.
    const settingsAddons: Array<{ title?: string; price?: number | string; active?: boolean }> =
      Array.isArray((settings as { mob_addons?: unknown }).mob_addons)
        ? ((settings as { mob_addons?: Array<{ title?: string; price?: number | string; active?: boolean }> }).mob_addons as Array<{ title?: string; price?: number | string; active?: boolean }>)
        : [];
    const rawAddonIdx = Array.isArray(body.addonIndexes) ? body.addonIndexes : [];
    const chosenAddonIdx = Array.from(
      new Set(
        rawAddonIdx
          .map((v) => (typeof v === 'number' && Number.isInteger(v) ? v : -1))
          // Only ACTIVE add-ons can be priced — never trust a client that sends
          // an inactive (or out-of-range) index.
          .filter((i) => i >= 0 && i < settingsAddons.length && settingsAddons[i]?.active === true),
      ),
    );
    const addonSnapshot = chosenAddonIdx
      .map((i) => {
        const a = settingsAddons[i];
        const title = str(a?.title).trim();
        const price = Number(a?.price);
        return title ? { title, price: Number.isFinite(price) && price > 0 ? price : 0 } : null;
      })
      .filter((a): a is { title: string; price: number } => !!a);
    const addonsTotal = addonSnapshot.reduce((sum, a) => sum + a.price, 0);

    // Fold add-ons into the subtotal (package price + add-ons), mirroring the
    // client. A quote (price null) can't be priced on the PACKAGE, but the
    // add-ons the host chose DO have real prices — so when the package is
    // request-only and a promo code / site-wide sale applies, the discount is
    // applied to the ADD-ONS and sent to the DJ with the quote request. The
    // package itself stays `is_quote` (quoted_rate null); only the add-on side
    // carries a price + discount.
    const subtotalWithAddons = finalPrice.price != null ? finalPrice.price + addonsTotal : null;

    // Load the code's true redemption count into `settings` so the usage cap
    // is enforced against reality before this quote is computed.
    await applyLiveUsageCount(djRow.id, promoCode, settings);
    const finalDiscount: DiscountResult =
      subtotalWithAddons != null
        // Priced package → discount on package + add-ons together.
        ? computeDiscount(subtotalWithAddons, settings, promoCode, dateKey, djTz)
        // Quote package WITH priced add-ons → discount applies to the add-ons.
        : (addonsTotal > 0
            ? computeDiscount(addonsTotal, settings, promoCode, dateKey, djTz)
            : { amount: 0, kind: null, label: '' });
    // finalTotal is the PACKAGE+add-ons total; it stays null for a quote so the
    // booking remains a price request. The add-on discount lives on
    // discount_amount / original_rate (below) for the DJ to see.
    const finalTotal =
      subtotalWithAddons != null ? Math.max(0, subtotalWithAddons - finalDiscount.amount) : null;

    // Sales-tax SNAPSHOT — computed once here and frozen onto the booking
    // row, so a DJ later changing their tax settings can never re-price an
    // existing booking (or an already-signed contract). Same formulas as
    // the form's live preview (MobileBookingForm): tax on the post-discount
    // total, to the cent; then the deposit on the TAX-INCLUSIVE total, to
    // the cent. (The old code took the deposit on the PRE-tax total, which
    // stored a different number than the one the client agreed to.)
    // tax_pct is stored even when 0, so "no tax at booking time" is itself
    // frozen; the amounts stay null only when there's no price (quote mode).
    const taxPct = (settings as { tax_enabled?: boolean }).tax_enabled
      ? Number((settings as { tax_pct?: number }).tax_pct) || 0
      : 0;
    const taxAmount =
      finalTotal != null ? Number(((finalTotal * taxPct) / 100).toFixed(2)) : null;
    const totalWithTax =
      finalTotal != null && taxAmount != null
        ? Number((finalTotal + taxAmount).toFixed(2))
        : null;
    const finalDeposit =
      totalWithTax != null && depositPct > 0
        ? Number(((totalWithTax * depositPct) / 100).toFixed(2))
        : null;

    // Price drift — the DJ edited packages / a sale ended / the promo code
    // expired between page load and submit. Ask the booker to review
    // instead of silently booking at a different number.
    if (hasExpected && totalsDiffer(expectedTotal, finalTotal)) {
      return NextResponse.json(
        {
          error: 'Pricing for this booking has changed since you loaded the page. Please review the updated price and try again.',
          code: 'PRICE_MISMATCH',
        },
        { status: 409 },
      );
    }

    const eventDetails = buildEventDetails(eventType, {
      subType: eventSubType,
      birthdayAge,
      surprise,
    });

    const parsedGuests = guests ? parseInt(guests, 10) : NaN;

    const djCustomTypes = parseCustomEventTypes(djRow.mob_custom_event_types);
    const eventTypeStored = eventType === 'other'
      ? (eventTypeOther.trim() || 'other')
      : (djCustomTypes.some((c) => c.key === eventType)
          ? mobEventLabel(eventType, djCustomTypes)
          : eventType);

    const insertPayload = {
      dj_id: djRow.id,
      requester_id: user.id, // session-derived — NEVER from the body
      // The booker's name for THIS booking. Stored on the row — NOT written
      // back to their account — so editing it on the booking form never
      // changes their profile. The contract + card read this first.
      requester_name: fullName || null,
      dj_slug: djSlug,
      booking_type: 'mobile',
      event_date: dateKey,
      // Store a human label for the event type so every display surface
      // (cards, planner, emails) shows it. Custom types resolve to their
      // saved label; 'other' keeps its free text; built-ins store their key.
      event_type: eventTypeStored,
      event_details: eventDetails,
      venue_name: venueName,
      venue_address: venueAddress,
      venue_lat: venueLat,
      venue_lon: venueLon,
      room_details: room.trim() || null,
      // parseInt(guests) like the client did — supabase-js serialized NaN
      // to null on the wire, so NaN → null here matches the old behavior.
      guest_count: Number.isFinite(parsedGuests) ? parsedGuests : null,
      start_time: startTime,
      end_time: endTime || null,
      phone,
      sms_opt_in: smsOptIn,
      cocktail_needed: wantsCocktail ? true : (isWedding ? !!cocktailNeeded : null),
      cocktail_start_time: wantsCocktail ? cocktailStart : null,
      cocktail_same_room: wantsCocktail ? !!cocktailSameRoom : null,
      // Cocktail add-on snapshot: the separately-charged cocktail price
      // (0 when bundled/included) and the package's included flag.
      cocktail_price: wantsCocktail && finalPrice.cocktailAddon > 0 ? finalPrice.cocktailAddon : null,
      cocktail_included: wantsCocktail
        ? (selectedPkg?.cocktailIncluded !== false)
        : null,
      ceremony_needed: wantsCeremony ? true : (isWedding ? !!ceremonyNeeded : null),
      ceremony_start_time: wantsCeremony ? ceremonyStart : null,
      ceremony_same_room: wantsCeremony ? !!ceremonySameRoom : null,
      ceremony_price: wantsCeremony && (finalPrice.ceremonyAddon ?? 0) > 0 ? finalPrice.ceremonyAddon : null,
      ceremony_included: wantsCeremony ? (((selectedPkg as { ceremonyIncluded?: boolean } | null)?.ceremonyIncluded) !== false) : null,
      setup_hours: selectedPkg?.setupHours
        ? String(selectedPkg.setupHours)
        : null,
      // Resolved against the General package at the same index (see above), so
      // an inheriting Wedding/Mitzvah package stores the name the booker saw.
      package_title: pkgTitleResolved,
      package_details: pkgDetailsResolved,
      // Snapshot the selected package's photos (main + extras) so the
      // booking's photo view doesn't change if the DJ edits the package later.
      package_photos: JSON.stringify(
        [
          // Main photo inherits from General at the same index (like the form);
          // extra photos are this package's own and never inherit.
          pkgMainPhoto,
          ...(((selectedPkg as { photos?: string[] } | null)?.photos) ?? []),
        ].filter((u): u is string => !!u)
      ),
      package_category: cat,
      package_index: hasAnyPackages ? packageIndex : null,
      quoted_rate: finalTotal,
      deposit_pct: depositPct || null,
      deposit_amount: finalDeposit,
      // Frozen tax snapshot (see above) — every display surface and the
      // contract read THESE, never the DJ's current settings.
      tax_pct: taxPct,
      tax_amount: taxAmount,
      total_with_tax: totalWithTax,
      // Discount snapshot — what was applied, for the DJ's records + usage
      // history. original_rate keeps the pre-discount total for reference. On a
      // quote package the discount applies to the add-ons, so original_rate is
      // the pre-discount ADD-ONS subtotal (the package is still unpriced).
      original_rate: finalDiscount.amount > 0
        ? (subtotalWithAddons ?? (addonsTotal > 0 ? addonsTotal : null))
        : null,
      discount_code: finalDiscount.kind === 'code' ? promoCode : null,
      // Chosen add-ons snapshot (title + price, frozen now). Priced into
      // quoted_rate above; stored here only for the itemized display. Null when
      // none were selected.
      addons: addonSnapshot.length ? addonSnapshot : null,
      discount_label: finalDiscount.amount > 0 ? finalDiscount.label : null,
      discount_amount: finalDiscount.amount > 0 ? finalDiscount.amount : null,
      overtime_rate: !finalPrice.isQuote && selectedPkg && Number(selectedPkg.overtime) > 0
        ? Number(selectedPkg.overtime)
        : null,
      is_quote: finalPrice.isQuote,
      notes: message.trim() || null,
      status: 'pending',
      /**
       * The DJ's currency, frozen onto the booking.
       *
       * The club path has always done this (`currency: rateInfo.currency`);
       * the mobile payload had 45 fields and this wasn't one of them, so every
       * mobile booking stored null. That's invisible today because the mobile
       * screens print a hardcoded "$" — accidentally correct while every DJ is
       * American, and wrong the day one isn't.
       *
       * Storing it now means the eventual display fix is cosmetic. Leaving it
       * null would mean back-filling rows later and guessing what old bookings
       * were denominated in.
       */
      currency: (settings as { rate_currency?: string }).rate_currency || 'USD',
    };

    // Insert with the SESSION client (not admin) so bookings RLS applies
    // exactly as it did for the old browser-side insert.
    const { data: createdRow, error: insertError } = await supabase
      .from('bookings')
      .insert(insertPayload as unknown as never)
      .select('id')
      .single<{ id: string }>();
    if (insertError || !createdRow) {
      return bad(insertError?.message || 'Booking insert failed.', 500);
    }

    await saveContactEmail(user.id, contactEmail);
    await saveSmsPhone(user.id, phone);

    // Server-computed money snapshot — the client uses this (not its own
    // preview) for the notification emails so they always match the DB row.
    return NextResponse.json({
      ok: true,
      id: createdRow.id,
      booking: {
        quoted_rate: insertPayload.quoted_rate,
        original_rate: insertPayload.original_rate,
        discount_code: insertPayload.discount_code,
        discount_label: insertPayload.discount_label,
        discount_amount: insertPayload.discount_amount,
        deposit_pct: insertPayload.deposit_pct,
        deposit_amount: insertPayload.deposit_amount,
        tax_pct: insertPayload.tax_pct,
        tax_amount: insertPayload.tax_amount,
        total_with_tax: insertPayload.total_with_tax,
        is_quote: insertPayload.is_quote,
        cocktail_price: insertPayload.cocktail_price,
        ceremony_price: insertPayload.ceremony_price,
        addons: insertPayload.addons,
      },
    });
  }

  // ────────────────────────────────────────────────────────────────────
  // CLUB branch — rate/offer-based bookings (ClubBookingForm)
  // ────────────────────────────────────────────────────────────────────
  const country = str(body.country) || 'US';
  const venueType = str(body.venueType);
  const venueTypeOther = str(body.venueTypeOther);
  const venueTypeOtherDesc = str(body.venueTypeOtherDesc);
  const setType = str(body.setType);
  const equipment = str(body.equipment);
  const venueEquipDetail = str(body.venueEquipDetail);
  const offerAmountRaw = str(body.offerAmount);
  const notes = str(body.notes);

  if (venueType !== 'bar' && venueType !== 'club' && venueType !== 'other') return bad('Please select an event type.');
  if (venueType === 'other' && !venueTypeOther.trim()) return bad('Please name your event type.');
  if (!setType) return bad('Please select a set type.');
  if (!endTime) return bad('Please select an end time.');
  if (!['sound_system', 'decks_only', 'venue_provides'].includes(equipment)) {
    return bad('Please select an equipment option.');
  }

  // Equipment-supported check — same rules the form enforces:
  //   sound_system   → DJ supports it if equip_full
  //   decks_only     → DJ supports it if equip_full OR equip_decks
  //   venue_provides → always supported
  const equipmentSupported =
    equipment === 'venue_provides' ||
    (equipment === 'sound_system' && !!settings.equip_full) ||
    (equipment === 'decks_only' && !!(settings.equip_full || settings.equip_decks));
  if (!equipmentSupported) {
    return bad("This DJ isn't able to bring that equipment. Please pick another option.");
  }

  // Per-day data (rate overrides etc.) + rate recomputation — the same
  // computeRate the form uses for its live preview.
  const dayData: DayData = settings.booking_days?.[dateKey] || {};
  const rateInfo = computeRate(settings, dayData, equipment, startTime, endTime);
  const isOffers = rateInfo.rateType === 'offers';

  // Offer validation — the offer is booker-chosen money, so it can only be
  // bounded, not recomputed. FIX over the old client code: `offerNum &&
  // !isNaN(offerNum)` allowed negative offers; require > 0 and a sane cap.
  let offerNum: number | null = null;
  if (isOffers) {
    if (!offerAmountRaw.trim()) return bad('Please enter your offer amount.');
    const n = Number(offerAmountRaw.trim());
    if (!Number.isFinite(n) || n <= 0) {
      return bad('Please enter a valid offer amount greater than 0.');
    }
    if (n > MAX_OFFER) {
      return bad('Offer amount is too large. Please enter a realistic offer.');
    }
    offerNum = n;
  }

  // For flat-rate bookings, rateInfo.rate IS the total. For hourly
  // bookings, the total is rate × hours (rateInfo.hourlyTotal). quoted_rate
  // stores the FULL price agreed for the gig.
  const computedTotal = !isOffers && rateInfo.rate
    ? (rateInfo.rateType === 'hourly' && rateInfo.hourlyTotal
        ? rateInfo.hourlyTotal
        : rateInfo.rate)
    : null;

  // Apply discount to the computed total (sale/promo). quoted_rate stores
  // the discounted price; original_rate keeps the pre-discount total.
  // Load the code's true redemption count so the usage cap is enforced.
  await applyLiveUsageCount(djRow.id, promoCode, settings);
  const clubFinalDiscount: DiscountResult = computedTotal != null
    ? computeDiscount(Number(computedTotal), settings, promoCode, dateKey, djTz)
    : { amount: 0, kind: null, label: '' };
  const computedTotalDiscounted = computedTotal != null
    ? Math.max(0, Number(computedTotal) - clubFinalDiscount.amount)
    : null;

  // Quote mode — DJ has booking enabled and (supported) equipment picked,
  // but no rate configured for it and not in offers mode.
  const isQuoteMode = !isOffers && rateInfo.rate == null;

  // Deposit — the DJ's standing club deposit %, applied to the final
  // (discounted) total. club_deposit_pct isn't in the BookingSettings type
  // yet (same cast the form uses).
  const clubDepositPct = (settings as { club_deposit_pct?: number }).club_deposit_pct || 0;

  // Sales-tax SNAPSHOT — same frozen-at-creation rule as the mobile branch:
  // tax on the post-discount total, to the cent; deposit on the
  // TAX-INCLUSIVE total, to the cent. (The old code took the deposit on the
  // PRE-tax total AND Math.round'ed it to whole dollars — two ways to
  // disagree with the number the form showed.) Offers-mode bookings have no
  // agreed price yet, so the amounts stay null until a price exists;
  // tax_pct is still frozen now.
  const clubTaxPct = (settings as { tax_enabled?: boolean }).tax_enabled
    ? Number((settings as { tax_pct?: number }).tax_pct) || 0
    : 0;
  // The taxable base: the fixed/hourly total, OR — in offers mode — the
  // booker's own offer. Without this, a DJ who requires sales tax collected
  // none on offer bookings, and the total the booker saw on the request page
  // (offer + tax) never made it onto the saved booking.
  const clubTaxBase = (isOffers && offerNum && !isNaN(offerNum))
    ? offerNum
    : computedTotalDiscounted;
  const clubTaxAmount = clubTaxBase != null
    ? Number(((clubTaxBase * clubTaxPct) / 100).toFixed(2))
    : null;
  const clubTotalWithTax = clubTaxBase != null && clubTaxAmount != null
    ? Number((clubTaxBase + clubTaxAmount).toFixed(2))
    : null;
  const clubDepositAmount = (clubDepositPct > 0 && clubTotalWithTax != null)
    ? Number(((clubTotalWithTax * clubDepositPct) / 100).toFixed(2))
    : null;

  // Price drift check (see mobile branch). For offers-mode bookings the
  // client previews no quoted total, so expectedTotal is null on both sides.
  if (hasExpected && totalsDiffer(expectedTotal, computedTotalDiscounted)) {
    return NextResponse.json(
      {
        error: 'Pricing for this booking has changed since you loaded the page. Please review the updated price and try again.',
        code: 'PRICE_MISMATCH',
      },
      { status: 409 },
    );
  }

  // Initial negotiation log entry — seeded at insert time so the history
  // modal can replay the full thread (the FIRST price is the booker's offer
  // or the flat/hourly total). Quote-mode bookings have no price yet and
  // get an empty log; sendDraftQuote seeds it later.
  const initialPrice = isOffers && offerNum && !isNaN(offerNum)
    ? offerNum
    : computedTotalDiscounted;
  const initialLog: Array<{ from: 'dj' | 'booker'; amount: number; message: string; created_at: string }> =
    initialPrice != null
      ? [{
          from: 'booker' as const,
          amount: initialPrice,
          message: notes.trim() || '',
          created_at: new Date().toISOString(),
        }]
      : [];

  const insertPayload = {
    dj_id: djRow.id,
    requester_id: user.id, // session-derived — NEVER from the body
    // The booker's name for THIS booking. Stored on the row — NOT written
    // back to their account — so editing it on the booking form never
    // changes their profile. The contract + card read this first.
    requester_name: fullName || null,
    dj_slug: djSlug,
    booking_type: 'club',
    event_date: dateKey,
    country,
    venue_type: venueType === 'other' ? `Other - ${venueTypeOther.trim()}` : venueType,
    venue_type_desc: venueType === 'other' ? (venueTypeOtherDesc.trim() || null) : null,
    set_type: setType,
    venue_name: venueName,
    venue_address: venueAddress,
    phone,
    sms_opt_in: smsOptIn,
    venue_lat: venueLat,
    venue_lon: venueLon,
    start_time: startTime,
    end_time: endTime,
    equipment,
    venue_equip_detail: venueEquipDetail.trim() || null,
    offer_amount: isOffers && offerNum && !isNaN(offerNum) ? offerNum : null,
    // Full computed total — flat: per-event rate; hourly: rate × hours;
    // offers: null (only the visitor's offer exists).
    quoted_rate: computedTotalDiscounted,
    original_rate: clubFinalDiscount.amount > 0 ? Number(computedTotal) : null,
    discount_code: clubFinalDiscount.kind === 'code' ? promoCode : null,
    discount_label: clubFinalDiscount.amount > 0 ? clubFinalDiscount.label : null,
    discount_amount: clubFinalDiscount.amount > 0 ? clubFinalDiscount.amount : null,
    deposit_pct: clubDepositPct > 0 ? clubDepositPct : null,
    deposit_amount: clubDepositAmount,
    // Frozen tax snapshot (see above) — every display surface and the
    // contract read THESE, never the DJ's current settings.
    tax_pct: clubTaxPct,
    tax_amount: clubTaxAmount,
    total_with_tax: clubTotalWithTax,
    currency: rateInfo.currency,
    notes: notes.trim() || null,
    is_quote: isQuoteMode,
    negotiation_log: initialLog,
    status: 'pending',
  };

  const { data: createdRow, error: insertError } = await supabase
    .from('bookings')
    .insert(insertPayload as unknown as never)
    .select('id')
    .single<{ id: string }>();
  if (insertError || !createdRow) {
    return bad(insertError?.message || 'Booking insert failed.', 500);
  }

  await saveContactEmail(user.id, contactEmail);
  await saveSmsPhone(user.id, phone);

  return NextResponse.json({
    ok: true,
    id: createdRow.id,
    booking: {
      offer_amount: insertPayload.offer_amount,
      quoted_rate: insertPayload.quoted_rate,
      original_rate: insertPayload.original_rate,
      discount_code: insertPayload.discount_code,
      discount_label: insertPayload.discount_label,
      discount_amount: insertPayload.discount_amount,
      deposit_pct: insertPayload.deposit_pct,
      deposit_amount: insertPayload.deposit_amount,
      tax_pct: insertPayload.tax_pct,
      tax_amount: insertPayload.tax_amount,
      total_with_tax: insertPayload.total_with_tax,
      is_quote: insertPayload.is_quote,
      currency: insertPayload.currency,
    },
  });
}
