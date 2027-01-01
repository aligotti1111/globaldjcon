'use client';

// MobileBookingForm — booking-request form for mobile DJ profiles.
// Faithful port of vanilla djp-mob-public.js renderMobPubForm + submission
// logic (lines 709–1340).
//
// Renders as a centered popup modal (portaled to document.body), matching
// ClubBookingForm. The parent (MobilePublicCalendar) controls visibility
// by mounting/unmounting based on selectedDate, and provides onClose to
// dismiss. The X button in the header invokes onClose; backdrop click
// does NOT close (intentional — long forms shouldn't be lost by a stray
// tap), again matching ClubBookingForm.
//
// On submit, if the booker picked a Nominatim suggestion we capture the
// venue lat/lon and store them on the booking row. The DJ's booking-
// requests page (built in a later session) uses those coords + the DJ's
// own zip to flag out-of-range events. The booker is never warned —
// per Anthony's UX direction the warning is for the DJ only.
//
// DEFERRED:
//   - International phone formats (this session is US-only)
//   - mob_booking_request / mob_booking_confirm email types — these aren't
//     even in vanilla send-email.js (calls fail silently in prod). When the
//     email types are added in a later session, uncomment the fetch calls
//     near the bottom of handleSubmit. For now booking inserts succeed but
//     no email is sent — same behavior as vanilla.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/components/AuthProvider';
import { isFullName, normalizeName, FULL_NAME_ERROR } from '@/lib/fullName';
import { sanitizeRichHtml } from '@/lib/sanitizeBio';
import styles from './mobileBookingForm.module.css';
import { currencySymbol } from '@/lib/constants';
import {
  type BookingSettings,
  type MobilePackage,
  computeDiscount,
  isSaleActive,
  isPromoUsable,
  type DiscountResult,
} from './bookingSettings';
import { mobEventLabel, parseCustomEventTypes } from '@/lib/constants';
import { readBookingPrefill, saveBookingPrefill, clearBookingPrefill, prefillSummary } from '@/lib/bookingPrefill';
import { isVideoUrl } from '@/lib/mediaUrl';
import {
  MOB_EVENT_TYPE_LABELS,
  EVENT_SUBFIELDS,
  buildEventDetails,
  MOB_TIME_OPTIONS,
  buildMobEndTimeOptions,
  formatUSPhone,
  getPackageCategory,
  resolvePackage,
  calcPrice,
  applyDayPriceAdjust,
  hoursBetween,
  halfHoursBetween,
  durationLabel,
  halfHourLabel,
  formatLongDate,
  searchAddresses,
  type AddressSuggestion,
} from './mobileBookingForm';

// An add-on's rich-text description, clamped to 6 lines with a soft fade at the
// bottom, and an "Expand ⌄ / Less ⌃" toggle on the RIGHT when there's more to
// show. The toggle stops propagation so it never toggles the add-on's selection
// (the whole card is a button). Rendered as spans (role="button"), not nested
// <button>s, since it lives inside the card's button.
// Strip inline styling that rides along when a DJ pastes a description copied
// from another website — background highlights, colors, fonts, alignment, and
// stray class/id hooks — so the add-on reads in our own styling, not the source
// site's. Keeps the tags (p/ul/li/b/…), drops only the presentational attrs.
function AddonDetails({ html }: { html: string }) {
  // Allowlist-sanitize (not just strip attributes): this add-on HTML is
  // authored by the DJ and rendered on their PUBLIC profile, where a host or
  // anonymous visitor sees it — so it must be XSS-safe, not merely de-styled.
  const clean = sanitizeRichHtml(html);
  const ref = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // While clamped, scrollHeight > clientHeight means the text is cut off.
    const check = () => setOverflows(el.scrollHeight - el.clientHeight > 2);
    check();
    // Re-measure if fonts/layout settle after mount.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [clean, expanded]);

  // ~4 lines at 12px / 1.5 line-height. A height clamp (not -webkit-line-clamp)
  // so rich-text block children — <ul>/<li>/<p> — lay out and keep their bullets
  // instead of collapsing on top of each other inside a -webkit-box.
  const COLLAPSED_MAX = 72;
  const clampStyle: React.CSSProperties = expanded ? {} : { maxHeight: COLLAPSED_MAX, overflow: 'hidden' };

  const toggle = (e: React.SyntheticEvent) => { e.stopPropagation(); setExpanded((v) => !v); };

  return (
    <span style={{ display: 'block', marginTop: 2 }}>
      {/* List/paragraph spacing for the add-on's rich text — bullets indented,
          tight but not overlapping. */}
      <style>{`
        .gdc-addon-rtx { font-size: 12px; color: #9aa0b4; line-height: 1.5; }
        .gdc-addon-rtx p { margin: 0 0 4px; }
        .gdc-addon-rtx ul, .gdc-addon-rtx ol { margin: 2px 0; padding-left: 18px; }
        .gdc-addon-rtx li { margin: 1px 0; }
        .gdc-addon-rtx > :last-child { margin-bottom: 0; }
      `}</style>
      <span style={{ position: 'relative', display: 'block' }}>
        <span
          ref={ref}
          className="gdc-addon-rtx"
          style={{ display: 'block', ...clampStyle }}
          dangerouslySetInnerHTML={{ __html: clean }}
        />
        {/* Soft fade over the last line while collapsed + overflowing. */}
        {!expanded && overflows && (
          <span
            aria-hidden
            style={{
              position: 'absolute', left: 0, right: 0, bottom: 0, height: 28, pointerEvents: 'none',
              background: 'linear-gradient(to bottom, rgba(14,14,20,0) 0%, rgba(14,14,20,.85) 85%, #0e0e14 100%)',
            }}
          />
        )}
      </span>
      {overflows && (
        <span style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 3 }}>
          <span
            role="button"
            tabIndex={0}
            onClick={toggle}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); } }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, cursor: 'pointer', color: 'var(--neon,#00e0a4)', fontSize: 11, fontWeight: 700 }}
          >
            {expanded ? 'Less' : 'Expand'}
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" style={{ transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </span>
        </span>
      )}
    </span>
  );
}

// Country list for the venue-address autocomplete scope — same set the
// homepage DJ search uses (idx-filters.js parity). Each entry pairs an
// ISO 3166-1 alpha-2 code (passed to Nominatim's countrycodes= param)
// with a flag emoji + display name. Dropdown shows "🇺🇸 US"; the booker
// picks the country first so address suggestions stay scoped to it.
const BOOKING_COUNTRIES: { code: string; flag: string; name: string }[] = [
  { code: 'us', flag: '🇺🇸', name: 'United States' },
  { code: 'gb', flag: '🇬🇧', name: 'United Kingdom' },
  { code: 'ca', flag: '🇨🇦', name: 'Canada' },
  { code: 'au', flag: '🇦🇺', name: 'Australia' },
  { code: 'de', flag: '🇩🇪', name: 'Germany' },
  { code: 'fr', flag: '🇫🇷', name: 'France' },
  { code: 'nl', flag: '🇳🇱', name: 'Netherlands' },
  { code: 'es', flag: '🇪🇸', name: 'Spain' },
  { code: 'it', flag: '🇮🇹', name: 'Italy' },
  { code: 'br', flag: '🇧🇷', name: 'Brazil' },
  { code: 'mx', flag: '🇲🇽', name: 'Mexico' },
  { code: 'jp', flag: '🇯🇵', name: 'Japan' },
  { code: 'za', flag: '🇿🇦', name: 'South Africa' },
  { code: 'nz', flag: '🇳🇿', name: 'New Zealand' },
  { code: 'ie', flag: '🇮🇪', name: 'Ireland' },
  { code: 'se', flag: '🇸🇪', name: 'Sweden' },
  { code: 'no', flag: '🇳🇴', name: 'Norway' },
  { code: 'dk', flag: '🇩🇰', name: 'Denmark' },
  { code: 'be', flag: '🇧🇪', name: 'Belgium' },
  { code: 'ch', flag: '🇨🇭', name: 'Switzerland' },
  { code: 'pt', flag: '🇵🇹', name: 'Portugal' },
];

interface DjLite {
  id: string;
  name: string | null;
  slug: string | null;
  event_types: string | null;  // comma-separated
  mob_custom_event_types?: unknown; // DJ-defined event types [{key,label}]
  zip: string | null;          // for distance check
  travel_distance: string | null; // 'worldwide' or numeric miles
}

interface CurrentUser {
  id: string;
  email?: string | null;
  name?: string | null;
}

interface Props {
  dateKey: string;
  dj: DjLite;
  bookingSettings: BookingSettings;
  currentUser: CurrentUser;
  onClose: () => void;
  // Fired once the booking row is successfully inserted — lets the parent
  // calendar refresh its pending-dates set so this date flips to "Pending".
  onSubmitted?: () => void;
}

export default function MobileBookingForm({
  dateKey,
  dj,
  bookingSettings,
  currentUser,
  onClose,
  onSubmitted,
}: Props) {
  // Full profile from auth context. The `currentUser` prop is a narrowed
  // { id, email, name } from the calendar; anything outside those three fields
  // has to come from here.
  const { user: authUser } = useAuth();
  // "Old" DJ accounts can have a legacy/blank role, so key off the profile
  // slug (every DJ/venue has one; hosts don't). Venues may still book.
  const viewerCannotBook = !!authUser?.isMember || (!!authUser?.slug && authUser?.role !== 'venue');

  // ── Form state ────────────────────────────────────────────────────
  /**
   * Prefilled from the number on the account when there is one.
   *
   * A host who signed up by phone already proved they hold that number three
   * minutes ago — asking them to type it again is the app forgetting something
   * it was just told. Still editable: the booking contact might legitimately
   * be a different number than the one they log in with.
   *
   * Runs through the same formatter as typed input so a stored "+19175551234"
   * shows as "(917) 555-1234" rather than raw E.164.
   *
   * The leading country code has to come off FIRST. formatUSPhone only strips
   * non-digits, so handing it 11 digits shifts every group left and produces
   * "(191) 755-5123" — a plausible-looking wrong number, which is worse than
   * an obviously broken one because nobody proofreads a prefilled field.
   */
  const accountPhone = (() => {
    // NOT from the currentUser prop. The calendars that render this form pass
    // a hand-picked { id, email, name } — sms_phone isn't in it and never was,
    // so reading it from the prop silently produced an empty string. Widening
    // that prop would mean editing both the mobile and desktop calendars;
    // the auth context already has the full profile right here.
    // sms_phone postdates the CurrentUser type, so it's cast rather than
    // regenerating types for one field.
    const stored = (authUser as { sms_phone?: string | null } | null)?.sms_phone || '';
    const digits = stored.replace(/\D/g, '');
    const ten = digits.length === 11 && digits.startsWith('1')
      ? digits.slice(1)
      : digits;
    return ten.length === 10 ? formatUSPhone(ten) : '';
  })();
  const [phone, setPhone] = useState(accountPhone);
  // Per-booking text-notification opt-in (checkbox under the phone field).
  const [smsOptIn, setSmsOptIn] = useState(false);
  /**
   * Whether the number came from the ACCOUNT — not whether the field happens
   * to have something in it. Deriving this from `phone` looked equivalent and
   * wasn't: a host with no stored number would type one digit, this would flip
   * true, and the input they were mid-way through typing into would disappear.
   */
  const knownPhone = accountPhone !== '';
  /**
   * Where this booking's paperwork gets sent.
   *
   * A host who signed up with a phone number has no email on their account,
   * and everything that happens after this form — the offer, the confirmation
   * with the bill, the contract to sign, the planner link, the cancellation
   * link — is an email. Without one they'd book successfully and then never
   * hear anything again, which is worse than not booking at all.
   *
   * So it's asked here, once, at the moment it actually buys them something.
   * Hosts who already have an email never see this field.
   */
  const [contactEmail, setContactEmail] = useState('');
  /**
   * The address the server last refused, so the red ring can lift when they
   * type a genuinely different one — not merely when what's in the box
   * happens to look like a valid email. Without this the highlight clears on
   * the first keystroke, while the address is still the rejected one.
   */
  const [rejectedEmail, setRejectedEmail] = useState('');
  /**
   * Declared up here, not down with the other *Valid flags, because the
   * highlight-clearing effect lists it as a dependency — and dependency arrays
   * are evaluated during render, at the effect's position in the file. Left
   * below, it threw "Cannot access 'emailValid' before initialization" on
   * every render of the form.
   */
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim());
  // Same reasoning as the phone: prefer the full profile, fall back to the
  // narrowed prop so this still behaves if the context isn't there.
  const needsEmail = !(((authUser?.email || currentUser.email) || '').trim());
  /**
   * The host's name, and whether we still need a usable one.
   *
   * A contract names two parties. Hosts were signing up with a first name
   * only, and nothing noticed until a DJ went to generate the contract weeks
   * later — by which point the host is long gone and the DJ is chasing them
   * for a surname. Signup now requires both, but that does nothing for the
   * accounts that already exist, and this form is the one place those hosts
   * reliably come back to.
   *
   * Same shape as the phone above: when the account already has a full name we
   * show it as plain text, because an empty-looking box next to something we
   * already know reads as another chore. Only an incomplete name becomes a
   * field.
   */
  const accountName = normalizeName(
    (authUser as { name?: string | null } | null)?.name || currentUser.name || '',
  );
  const [fullName, setFullName] = useState(accountName);
  // Known name/phone show as static text with a pencil; clicking it turns the
  // field back into an editable input (booking-only — the edit rides with this
  // request but doesn't change the account's stored value).
  const [editingName, setEditingName] = useState(false);
  const [editingPhone, setEditingPhone] = useState(false);
  /**
   * Derived from the ACCOUNT, not from the input — the same trap `knownPhone`
   * documents. Reading `isFullName(fullName)` here would make the field vanish
   * the instant they typed the space before their surname, mid-word.
   */
  const needsFullName = !isFullName(accountName);
  const fullNameValid = isFullName(fullName);
  const [eventType, setEventType] = useState('');
  // Promo code entry (client-typed). appliedCode is set only after a valid
  // code is confirmed via Apply; the actual discount is the better of an
  // active sale and the applied code (no stacking — see computeDiscount).
  const [promoInput, setPromoInput] = useState('');
  const [appliedCode, setAppliedCode] = useState('');
  const [promoError, setPromoError] = useState('');
  const [eventTypeOther, setEventTypeOther] = useState('');
  // Event-type-specific sub-fields (see EVENT_SUBFIELDS). subType covers the
  // six "Type of X" text fields; birthdayAge + surprise cover Birthday Party.
  const [eventSubType, setEventSubType] = useState('');
  // Booking Assistant prefill for the "Type of X" sub-field. setEventType fires a
  // reset effect that clears eventSubType, so we stash the value here and re-apply
  // it in an effect that runs AFTER that reset (see below).
  const pendingSubTypeRef = useRef('');
  const [birthdayAge, setBirthdayAge] = useState('');
  const [surprise, setSurprise] = useState(false);
  const [venueName, setVenueName] = useState('');
  const [venueAddress, setVenueAddress] = useState('');
  // ISO alpha-2 country code scoping the venue-address autocomplete.
  // Defaults to 'us'; Nominatim suggestions are restricted to this country.
  const [venueCountry, setVenueCountry] = useState('us');
  const [room, setRoom] = useState('');
  const [guests, setGuests] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [message, setMessage] = useState('');
  // Close-with-unsaved-details prompt: "save to book later?"
  const [savePromptOpen, setSavePromptOpen] = useState(false);

  // Booking Assistant prefill (Phase 2): if the bot collected details for this
  // DJ, drop the safe free-text fields in and fold event type/date/time into the
  // message. Applies on mount (covers the signup-reload carry-through) and when
  // the bot fires gdc:open-booking. Cleared after applying so it can't re-fill.
  const prefillSlug = ((dj as { slug?: string | null })?.slug) || '';
  useEffect(() => {
    if (!prefillSlug) return;
    const apply = () => {
      const p = readBookingPrefill(prefillSlug);
      if (!p) return;
      if (p.fullName) setFullName(p.fullName);
      if (p.phone) setPhone(p.phone);
      if (p.venueName) setVenueName(p.venueName);
      if (p.venueAddress) setVenueAddress(p.venueAddress);
      if (p.roomDetails) setRoom(p.roomDetails);
      if (p.guestCount) setGuests(p.guestCount);
      if (p.email) setContactEmail(p.email);
      // Event type: only set it if the bot matched one of this DJ's own keys.
      if (p.eventTypeKey && eventTypesAllowed.includes(p.eventTypeKey)) {
        // Stash the "Type of X" detail so the post-reset effect can fill it in
        // once the dropdown change has cleared the sub-field.
        if (p.eventSubType && EVENT_SUBFIELDS[p.eventTypeKey]?.textLabel) {
          pendingSubTypeRef.current = p.eventSubType;
        }
        setEventType(p.eventTypeKey);
      }
      // Times: the draft stores 24-hour "HH:MM" — set only if it's a real option.
      if (p.startTime && MOB_TIME_OPTIONS.some((o) => o.val === p.startTime)) {
        setStartTime(p.startTime);
      }
      if (p.endTime && endTimeOptions.some((o) => o.val === p.endTime)) {
        setEndTime(p.endTime);
      }
      const sum = prefillSummary(p);
      if (sum) setMessage((cur) => (cur ? cur : sum));
      clearBookingPrefill(prefillSlug);
    };
    apply();
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent).detail?.slug;
      if (d && d !== prefillSlug) return;
      apply();
    };
    window.addEventListener('gdc:open-booking', onOpen as EventListener);
    return () => window.removeEventListener('gdc:open-booking', onOpen as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillSlug]);

  // Cocktail-hour fields (all mobile events). For weddings the cocktail
  // prompt shows by default; for other events it's hidden behind an
  // "Add Cocktail Hour" link that expands the section.
  const [cocktailNeeded, setCocktailNeeded] = useState<boolean | null>(null);
  const [cocktailStart, setCocktailStart] = useState('');
  const [cocktailSameRoom, setCocktailSameRoom] = useState<boolean | null>(null);

  // Music-for-ceremony fields (weddings only). Independent add-on that
  // mirrors the cocktail-hour trio: needed? / start time / same room?
  const [ceremonyNeeded, setCeremonyNeeded] = useState<boolean | null>(null);
  const [ceremonyStart, setCeremonyStart] = useState('');
  const [ceremonySameRoom, setCeremonySameRoom] = useState<boolean | null>(null);

  // Package selection (index into packages array)
  const [selectedPkgIdx, setSelectedPkgIdx] = useState<number | null>(null);

  // Photo lightbox (when clicking a package thumbnail)
  const [photoLightboxUrl, setPhotoLightboxUrl] = useState<{ photos: string[]; details: string; active: number } | null>(null);
  const [lbZoom, setLbZoom] = useState(false);

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Id of the field that failed validation — drives scroll-to + a red
  // highlight ring so the booker is taken straight to what they missed.
  const [errorFieldId, setErrorFieldId] = useState<string | null>(null);
  const [successState, setSuccessState] = useState<{ isQuote: boolean } | null>(null);

  // ADD-ONS — optional extras the DJ offers on any package (uplighting, photo
  // booth, extra hour, …). One global list in booking_settings.mob_addons. The
  // host toggles which they want; selected prices fold into the quoted total.
  // Indexes into the add-ons list (server re-reads prices by index — never
  // trusts a client-sent price).
  // Only ACTIVE add-ons are offered. Keep each one's ORIGINAL index (_idx) into
  // settings.mob_addons, because the server re-reads prices by that index — the
  // filter here must never shift what an index points at.
  const mobAddons = useMemo(
    () => ((bookingSettings as { mob_addons?: Array<{ title?: string; price?: number | string; photo?: string; details?: string; active?: boolean }> }).mob_addons || [])
      .map((a, idx) => ({ ...a, _idx: idx }))
      .filter((a) => a && (a.title || '').trim() && a.active),
    [bookingSettings],
  );
  const [selectedAddons, setSelectedAddons] = useState<number[]>([]);
  // Which add-on photo is open full-size in the lightbox (null = closed).
  const [addonZoom, setAddonZoom] = useState<string | null>(null);
  const addonsTotal = useMemo(
    () => selectedAddons.reduce((sum, origIdx) => {
      const a = mobAddons.find((x) => x._idx === origIdx);
      const p = Number(a?.price);
      return sum + (Number.isFinite(p) && p > 0 ? p : 0);
    }, 0),
    [selectedAddons, mobAddons],
  );
  function toggleAddon(i: number) {
    setSelectedAddons((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]));
  }

  // ── Address autocomplete ─────────────────────────────────────────
  // Dropdown of Nominatim suggestions; coords stick to whichever one the
  // user picks (cleared if they type more after picking). Coords are
  // stored on the booking row so the DJ's booking-requests page can flag
  // out-of-range events — booker is never warned.
  const [addrSuggestions, setAddrSuggestions] = useState<AddressSuggestion[]>([]);
  const [showAddrSuggestions, setShowAddrSuggestions] = useState(false);
  const venueCoordsRef = useRef<{ lat: number; lon: number } | null>(null);
  // True once the booker selects an address from the autocomplete
  // dropdown. Used (alongside a 10-char minimum) to decide when the
  // address field's validity checkmark shows. Reset when they edit.
  const [addressPicked, setAddressPicked] = useState(false);
  const addrTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── SSR-safe portal flag — Next.js renders on server where document
  // doesn't exist. Render null until mounted, then portal to body so
  // the modal escapes any parent stacking context. ──────────────────
  const rootRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  // ── Derived data ─────────────────────────────────────────────────
  const dateLabel = formatLongDate(dateKey);
  const isWedding = eventType === 'weddings';
  // Cocktail hour is available for ALL mobile event types (not just weddings),
  // once an event type is chosen. isWedding is still used only for the
  // "Reception" vs "Event" time labels.
  const cocktailEligible = !!eventType;
  const customEventTypes = useMemo(() => parseCustomEventTypes(dj.mob_custom_event_types), [dj.mob_custom_event_types]);
  // Event types the DJ marked as "specialty" — these own their packages and
  // must never inherit General's prices. A specialty type with no priced list
  // of its own is quote-only (host requests a custom quote).
  const specialtyTypes = useMemo(() => {
    const raw = (dj as { mob_specialty_types?: unknown }).mob_specialty_types;
    let arr: unknown = raw;
    if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { arr = null; } }
    if (Array.isArray(arr)) return arr.filter((x): x is string => typeof x === 'string');
    return ['weddings', 'mitzvah'];
  }, [dj]);
  const endTimeOptions = useMemo(() => buildMobEndTimeOptions(dateKey), [dateKey]);
  const eventTypesAllowed = useMemo(() => {
    return (dj.event_types || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }, [dj.event_types]);

  // Packages — picked by category, fall back to general[idx] for shared fields
  const cat = getPackageCategory(eventType);
  const packagesAll = bookingSettings.mob_packages || {};
  const generalPkgs: MobilePackage[] = packagesAll.general || [];
  // Resolve the package list for THIS event type through resolvePackage so it
  // works for both the old {general,wedding,mitzvah} shape and the new
  // {general,overrides} shape (and for pulled-out custom/specialty types).
  // Indexed by original package index; {} at an index the type has none.
  const categoryPkgs: MobilePackage[] = useMemo(() => {
    const ov = (packagesAll as { overrides?: Record<string, unknown[]> }).overrides;
    const hasOwn = !!(ov && Array.isArray(ov[eventType]));
    const ovLen = hasOwn ? (ov![eventType] as unknown[]).length : 0;
    // A specialty type with no own list is quote-only — just one slot.
    if (!hasOwn && specialtyTypes.includes(eventType)) {
      const q = resolvePackage(packagesAll, eventType, 0, specialtyTypes) as unknown as MobilePackage | null;
      return q ? [q] : [];
    }
    const oldLen = Array.isArray((packagesAll as Record<string, unknown>)[cat])
      ? ((packagesAll as Record<string, unknown[]>)[cat] as unknown[]).length : 0;
    const n = Math.max(generalPkgs.length, ovLen, oldLen);
    return Array.from({ length: n }, (_, i) =>
      (resolvePackage(packagesAll, eventType, i, specialtyTypes) as unknown as MobilePackage | null) ?? ({} as MobilePackage),
    );
  }, [packagesAll, eventType, cat, generalPkgs.length, specialtyTypes]);

  // Has the DJ defined ANY usable package across ANY category? When false,
  // we treat the whole booking as a "request a quote" — no package selection,
  // no price, just the booker's event details + a message. The DJ will
  // respond with a price via their booking-requests page (eventually via
  // the Send Quote button — currently a placeholder).
  const hasAnyPackages = Object.values(packagesAll).some((arr) =>
    Array.isArray(arr) && arr.some((p) => p && p.title && p.title.trim())
  );

  // "Form is ready for package preview" — vanilla mobPubFormReady gate.
  // Note: this is what vanilla checks before showing packages, NOT what's
  // required for submit. Submit has its own validation below.
  const formReadyForPackages = !!(
    eventType && venueName.trim() && venueAddress.trim() && startTime && endTime
  );

  // Live price calculation when we have a package + times
  const selectedPkg =
    selectedPkgIdx != null
      ? (resolvePackage(packagesAll, eventType, selectedPkgIdx, specialtyTypes) as unknown as MobilePackage | null)
      : null;
  const depositPct = bookingSettings.mob_deposit_pct || 0;
  // Signed % the DJ set on THIS date (0 when none). Folded silently into every
  // price shown for the date so the client sees only the adjusted number.
  const dayAdjustPct = bookingSettings.mob_booking_days?.[dateKey]?.price_adjust_pct ?? 0;
  const wantsCocktail = isWedding && cocktailNeeded === true;
  const wantsCeremony = isWedding && ceremonyNeeded === true;
  const priceResult = useMemo(() => {
    if (!selectedPkg || !formReadyForPackages) return null;
    const base = calcPrice(selectedPkg, startTime, endTime, depositPct, wantsCocktail, cocktailStart, wantsCeremony);
    return applyDayPriceAdjust(base, dayAdjustPct);
  }, [selectedPkg, startTime, endTime, depositPct, formReadyForPackages, wantsCocktail, cocktailStart, wantsCeremony, dayAdjustPct]);

  // Discount layer — applied on top of the computed price. Better of an active
  // sale and the applied promo code wins (no stacking). Deposit is taken from
  // the DISCOUNTED total.
  const saleOn = isSaleActive(bookingSettings.sale);
  const hasActiveCode = (bookingSettings.promo_codes || []).some((p) => isPromoUsable(p));
  // Discounts the DJ has blocked on this specific date (from Booking Settings →
  // Discounts → Exclusions). Used to explain why a sale/code isn't applying.
  const dateExcl = (bookingSettings.exclusions || []).find((e) => e.date === dateKey);
  const saleExcludedToday = !!dateExcl?.sale;
  const codesExcludedToday = !!dateExcl?.codes;
  // A single message reflecting what the DJ has blocked on this date (only when a
  // sale/code would otherwise apply, so we don't warn about nothing).
  const saleBlocked = saleOn && saleExcludedToday;
  const codesBlocked = hasActiveCode && codesExcludedToday;
  const exclusionMsg = saleBlocked && codesBlocked
    ? 'Promo codes and sales are excluded from bookings for this date.'
    : saleBlocked ? 'Sales are excluded from bookings for this date.'
    : codesBlocked ? 'Promo codes are excluded from bookings for this date.'
    : '';
  // A date-level note that shows whenever the picked date is excluded — even
  // before any sale is running or code is entered — so the booker knows up
  // front that discounts won't apply to this date.
  const dateExclusionNote = (saleExcludedToday && codesExcludedToday)
    ? 'Promo codes and sales don’t apply to bookings on this date.'
    : codesExcludedToday ? 'Promo codes don’t apply to bookings on this date.'
    : saleExcludedToday ? 'Sales don’t apply to bookings on this date.'
    : '';
  // Selected add-ons fold into the subtotal (like the cocktail/ceremony add-ons
  // already do) — so the discount, tax and deposit all compute on the inclusive
  // amount. A quote (price null) can't be priced, so add-ons don't affect it.
  const basePrice = priceResult?.price != null ? priceResult.price + addonsTotal : null;
  const discount: DiscountResult = useMemo(() => {
    if (basePrice == null) return { amount: 0, kind: null, label: '' };
    return computeDiscount(basePrice, bookingSettings, appliedCode, dateKey);
  }, [basePrice, bookingSettings, appliedCode, dateKey]);
  // When the package is a QUOTE (no computable price) but the host chose priced
  // add-ons, any promo code / site sale applies to those add-ons. The package
  // stays "price on request"; only the add-on side is priced + discounted.
  const addonDiscount: DiscountResult = useMemo(() => {
    if (addonsTotal <= 0) return { amount: 0, kind: null, label: '' };
    return computeDiscount(addonsTotal, bookingSettings, appliedCode, dateKey);
  }, [addonsTotal, bookingSettings, appliedCode, dateKey]);
  const discountedTotal = basePrice != null ? Math.max(0, basePrice - discount.amount) : null;
  // Sales tax first (post-discount price), then the tax-inclusive total.
  // The DJ's chosen currency symbol — shown on every price the booker sees,
  // matching what gets frozen onto the booking (bookings.currency).
  const cur = currencySymbol((bookingSettings as { rate_currency?: string }).rate_currency);
  const taxEnabled = !!(bookingSettings as { tax_enabled?: boolean }).tax_enabled;
  const taxPct = taxEnabled ? ((bookingSettings as { tax_pct?: number }).tax_pct || 0) : 0;
  const taxAmount = (taxPct > 0 && discountedTotal != null)
    ? Number(((discountedTotal * taxPct) / 100).toFixed(2))
    : 0;
  const grandTotal = discountedTotal != null ? discountedTotal + taxAmount : null;

  // Deposit taken on the tax-inclusive total.
  const discountedDeposit =
    grandTotal != null && depositPct > 0
      ? Number(((grandTotal * depositPct) / 100).toFixed(2))
      : null;

  // Show the itemized breakdown (Subtotal/Tax/Total…) when there's tax and/or
  // a deposit — otherwise the package price alone is the whole story.
  const showPriceBreakdown = !!priceResult && !priceResult.isQuote && priceResult.price != null
    && discountedTotal != null && grandTotal != null
    && (taxPct > 0 || depositPct > 0 || addonsTotal > 0
        || priceResult.cocktailAddon > 0 || (priceResult.ceremonyAddon ?? 0) > 0);

  // The auto-selected "Request a Quote" card (a specialty / unpriced type with a
  // bare placeholder package) already says "Price on request" and explains the
  // quote flow. In that case the Estimated Price box below would just repeat the
  // same message, so we hide it. A NAMED quote-only package still shows it.
  const selectedIsBareQuote = useMemo(() => {
    if (!selectedPkg) return false;
    const t = (selectedPkg.title || '').trim();
    if (!/^package\s*\d+$/i.test(t)) return false;
    if (selectedPkg.details && String(selectedPkg.details).trim()) return false;
    if ((selectedPkg.photo) || ((selectedPkg as { photos?: string[] }).photos?.length)) return false;
    if (selectedPkg.reqAll) return true;
    return !priceResult || priceResult.isQuote || priceResult.price == null;
  }, [selectedPkg, priceResult]);

  function applyPromo() {
    const code = promoInput.trim().toUpperCase();
    if (!code) return;
    const match = (bookingSettings.promo_codes || []).find(
      (p) => (p.code || '').trim().toUpperCase() === code && isPromoUsable(p)
    );
    if (match && codesExcludedToday) {
      // Real code, but the DJ blocked codes on this date.
      setAppliedCode('');
      setPromoError('Promo codes are excluded from bookings for this date.');
    } else if (match) {
      setAppliedCode(code);
      setPromoError('');
    } else {
      setAppliedCode('');
      setPromoError('Invalid or expired code');
    }
  }

  // Reset selected package when event type changes (vanilla parity —
  // line 874 of djp-mob-public.js sets mobPubSelectedPkg = null)
  useEffect(() => {
    setSelectedPkgIdx(null);
    setCocktailNeeded(null);
    setCeremonyNeeded(null);
    setCeremonyStart('');
    setCeremonySameRoom(null);
    // Clear event-type-specific sub-fields so stale values don't carry over
    // when the booker switches event type.
    setEventSubType('');
    setBirthdayAge('');
    setSurprise(false);
  }, [eventType]);

  // Runs AFTER the reset effect above (declared later = fires later for the same
  // eventType change): if the Booking Assistant stashed a "Type of X" value for
  // the event type it just set, drop it into the now-cleared sub-field.
  useEffect(() => {
    if (pendingSubTypeRef.current && EVENT_SUBFIELDS[eventType]?.textLabel) {
      setEventSubType(pendingSubTypeRef.current);
    }
    pendingSubTypeRef.current = '';
  }, [eventType]);

  // Cocktail-time warning: cocktail must start before reception
  const cocktailWarn =
    cocktailNeeded === true &&
    cocktailStart &&
    startTime &&
    cocktailStart >= startTime;

  // Clear the validation highlight once the booker fixes the flagged
  // field — keeps the red ring from lingering after they've filled it.
  useEffect(() => {
    if (!errorFieldId) return;
    const fixed =
      (errorFieldId === 'mpf-phone' && phone.trim()) ||
      (errorFieldId === 'mpf-event-type' && eventType) ||
      (errorFieldId === 'mpf-venue-name' && venueName.trim()) ||
      (errorFieldId === 'mpf-venue-address' && venueAddress.trim()) ||
      (errorFieldId === 'mpf-start-time' && startTime) ||
      (errorFieldId === 'mpf-cocktail-needed' && cocktailNeeded != null) ||
      (errorFieldId === 'mpf-ceremony-needed' && ceremonyNeeded != null) ||
      (errorFieldId === 'mpf-cocktail-start' && !!cocktailStart && !cocktailWarn) ||
      (errorFieldId === 'mpf-cocktail-room' && cocktailSameRoom != null) ||
      (errorFieldId === 'mpf-ceremony-start' && !!ceremonyStart) ||
      (errorFieldId === 'mpf-ceremony-room' && ceremonySameRoom != null) ||
      // "That address belongs to another account" is only cleared by typing a
      // DIFFERENT address — not merely a valid-looking one. Comparing against
      // what was rejected means the ring stays on while they edit a character
      // and lifts the moment it's genuinely something else.
      (errorFieldId === 'mpf-email' && emailValid && contactEmail.trim().toLowerCase() !== rejectedEmail) ||
      (errorFieldId === 'mpf-full-name' && fullNameValid);
    if (fixed) {
      setErrorFieldId(null);
      setErrorMsg(null);
    }
  }, [errorFieldId, phone, fullNameValid, eventType, venueName, venueAddress, startTime, cocktailNeeded, ceremonyNeeded, cocktailStart, cocktailSameRoom, cocktailWarn, ceremonyStart, ceremonySameRoom, emailValid, contactEmail, rejectedEmail]);

  // ── Phone formatting on input ────────────────────────────────────
  function handlePhoneChange(e: React.ChangeEvent<HTMLInputElement>) {
    setPhone(formatUSPhone(e.target.value));
  }

  // ── Lightbox ESC + body scroll lock ──────────────────────────────
  useEffect(() => {
    if (!photoLightboxUrl) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { setPhotoLightboxUrl(null); return; }
      if (e.key === 'ArrowRight') {
        setLbZoom(false);
        setPhotoLightboxUrl((cur) => (cur ? { ...cur, active: (cur.active + 1) % cur.photos.length } : cur));
      } else if (e.key === 'ArrowLeft') {
        setLbZoom(false);
        setPhotoLightboxUrl((cur) => (cur ? { ...cur, active: (cur.active - 1 + cur.photos.length) % cur.photos.length } : cur));
      }
    }
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [photoLightboxUrl]);
  // Reset zoom whenever the lightbox opens/closes.
  useEffect(() => { if (!photoLightboxUrl) setLbZoom(false); }, [photoLightboxUrl]);

  // ── Submit ────────────────────────────────────────────────────────
  async function handleSubmit() {
    setErrorMsg(null);
    setErrorFieldId(null);

    // DJs can't book other DJs (hosts + venue accounts can). Pop a message
    // instead of proceeding — the create route enforces this server-side too.
    if (viewerCannotBook) {
      setErrorMsg("You need a host account to book a DJ. DJ accounts can't book other DJs.");
      return;
    }

    // Validation. fail() sets the message, then scrolls the offending
    // field into view and focuses it — errorFieldId drives a red ring
    // highlight via the .fieldError class.
    const fail = (msg: string, fieldId?: string): true => {
      setErrorMsg(msg);
      if (fieldId) {
        setErrorFieldId(fieldId);
        // Defer so the highlight class is applied before we scroll/focus.
        setTimeout(() => {
          const el = document.getElementById(fieldId);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            (el as HTMLElement).focus({ preventScroll: true });
          }
        }, 0);
      }
      return true;
    };

    if (needsFullName) {
      const n = normalizeName(fullName);
      if (!n && fail('Please enter your name.', 'mpf-full-name')) return;
      if (!isFullName(n) && fail(FULL_NAME_ERROR, 'mpf-full-name')) return;
    }
    if (!phone.trim() && fail('Please enter your phone number.', 'mpf-phone')) return;
    if (needsEmail) {
      const e = contactEmail.trim();
      if (!e && fail('Please enter an email address for your booking documents.', 'mpf-email')) return;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)
        && fail('That email address doesn’t look right.', 'mpf-email')) return;
    }
    if (!eventType && fail('Please select an event type.', 'mpf-event-type')) return;
    if (!venueName.trim() && fail('Please enter the venue name.', 'mpf-venue-name')) return;
    if (!venueAddress.trim() && fail('Please enter the venue address.', 'mpf-venue-address')) return;
    if (!startTime && fail('Please select a start time.', 'mpf-start-time')) return;
    // On a WEDDING the host must answer the cocktail-hour and ceremony yes/no
    // questions — they're required whether the package is priced or a quote.
    if (isWedding) {
      if (cocktailNeeded == null && fail('Please choose whether you need music for cocktail hour.', 'mpf-cocktail-needed')) return;
      if (ceremonyNeeded == null && fail('Please choose whether you need music for the ceremony.', 'mpf-ceremony-needed')) return;
    }
    // When cocktail-hour music is needed, both the start time and the
    // same-room choice are required (weddings only).
    if (wantsCocktail) {
      if (!cocktailStart && fail('Please select a cocktail hour start time.', 'mpf-cocktail-start')) return;
      if (cocktailSameRoom == null && fail('Please choose whether the cocktail hour is in the same room as the reception.', 'mpf-cocktail-room')) return;
    }
    if (wantsCeremony) {
      if (!ceremonyStart && fail('Please select a ceremony start time.', 'mpf-ceremony-start')) return;
      if (ceremonySameRoom == null && fail('Please choose whether the ceremony is in the same room as the reception.', 'mpf-ceremony-room')) return;
    }
    if (cocktailWarn && fail(`Cocktail hour start time must be before the ${isWedding ? 'reception' : 'event'} start time.`, 'mpf-cocktail-start')) return;
    // Package validation only applies when the DJ has packages defined.
    // No-packages mode → fall through and submit as a quote-style request.
    if (hasAnyPackages) {
      if (selectedPkgIdx == null && fail('Please select a package.')) return;
      if (!selectedPkg && fail('Invalid package selected.')) return;
    }

    // Compute final price. In no-packages mode there's nothing to price —
    // the booking is a pure quote request, same shape vanilla uses for
    // is_quote bookings (price null, deposit null, package_title null).
    const finalPrice = hasAnyPackages && selectedPkg
      ? applyDayPriceAdjust(
          calcPrice(selectedPkg, startTime, endTime, depositPct, wantsCocktail, cocktailStart, wantsCeremony),
          dayAdjustPct,
        )!
      : { isQuote: true, price: null, overtimeHours: 0, depositAmount: null, cocktailAddon: 0, ceremonyAddon: 0 };

    // Apply the discount to the final total; deposit comes off the discounted
    // amount. Stamp the booking with which discount was used so the DJ's
    // usage history can show who booked with it.
    // Fold selected add-ons into the subtotal before discount — mirrors the
    // basePrice preview above and what the server recomputes.
    const finalSubtotal = finalPrice.price != null ? finalPrice.price + addonsTotal : null;
    const finalDiscount: DiscountResult =
      finalSubtotal != null
        ? computeDiscount(finalSubtotal, bookingSettings, appliedCode, dateKey)
        : { amount: 0, kind: null, label: '' };
    const finalTotal =
      finalSubtotal != null ? Math.max(0, finalSubtotal - finalDiscount.amount) : null;
    // NOTE: finalPrice/finalDiscount/finalTotal are now PREVIEW-ONLY. The
    // stored money fields (quoted_rate, discount_*, deposit_amount, package
    // snapshots) are recomputed server-side by /api/bookings/create;
    // finalTotal is sent as expectedTotal purely so the server can detect
    // price drift (and 409 instead of booking at a different number).

    setSubmitting(true);

    try {
      // Compose the event-type-specific detail string (e.g. "25th
      // Anniversary" or "Guest of honor age: 30 · Surprise party: Yes").
      // Null for event types without sub-fields. Shown under Event Type on
      // the DJ's card and in both confirmation emails.
      const eventDetails = buildEventDetails(eventType, {
        subType: eventSubType,
        birthdayAge,
        surprise,
      });
      // Create the booking via the server route — it recomputes ALL money
      // fields (price, discount, deposit, package/discount snapshots) from
      // the DJ's own booking_settings, so a tampered client can't forge
      // amounts. We send only the booker's CHOICES.
      const res = await fetch('/api/bookings/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingType: 'mobile',
          djId: dj.id,
          dateKey,
          eventType,
          eventTypeOther,
          eventSubType,
          birthdayAge,
          surprise,
          venueName: venueName.trim(),
          venueAddress: venueAddress.trim(),
          // Coords from the Nominatim autocomplete pick (null if user typed
          // freehand). Used by the DJ's booking-requests page to show a
          // distance warning when the venue is outside their travel range.
          venueLat: venueCoordsRef.current?.lat ?? null,
          venueLon: venueCoordsRef.current?.lon ?? null,
          room,
          guests,
          startTime,
          endTime,
          phone: phone.trim(),
          smsOptIn,
          // Only sent when the account has none. The server writes it to
          // users.contact_email so every later email has somewhere to go.
          contactEmail: needsEmail ? contactEmail.trim().toLowerCase() : null,
          // Only sent when the stored name was incomplete. The server writes
          // it to users.name so the next booking — and the contract — has a
          // surname to print without asking again.
          fullName: (needsFullName || editingName) ? normalizeName(fullName) : null,
          cocktailNeeded,
          cocktailStart,
          cocktailSameRoom,
          ceremonyNeeded,
          ceremonyStart,
          ceremonySameRoom,
          packageIndex: selectedPkgIdx,
          // Indexes of the add-ons the host selected. The server re-reads each
          // add-on's price from booking_settings.mob_addons by index — the
          // client never sends prices.
          addonIndexes: selectedAddons,
          promoCode: appliedCode,
          message,
          // Preview total — server-verified, never stored as-is. A 409
          // below means pricing changed while the form was open.
          expectedTotal: finalTotal,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (json && typeof json.error === 'string' && json.error) || 'Submission failed'
        );
      }
      // Server-computed money snapshot — used for the emails below so they
      // always match what was actually stored on the booking row.
      // Wedding/Mitzvah packages inherit title/details from the General package
      // at the same index when blank — mirror the card's display logic so the
      // emails name the package the booker actually saw.
      const pkgFallback = (selectedPkgIdx != null ? generalPkgs[selectedPkgIdx] : undefined) || {};
      const pkgTitleForEmail =
        (selectedPkg?.title?.trim() || pkgFallback.title?.trim()) || null;
      const pkgDetailsForEmail =
        (selectedPkg?.details || pkgFallback.details) || null;

      const created: {
        quoted_rate: number | null;
        original_rate: number | null;
        discount_label: string | null;
        discount_amount: number | null;
        is_quote: boolean;
        tax_pct: number | null;
        tax_amount: number | null;
        total_with_tax: number | null;
        deposit_pct: number | null;
        deposit_amount: number | null;
        cocktail_price: number | null;
        ceremony_price: number | null;
        addons: { title: string; price: number }[] | null;
      } = json.booking;

      // Email the DJ that a new booking request came in. The send-email
      // route accepts djUserId and resolves the email server-side via the
      // admin API (fixes the post-Auth-migration djData.email null bug).
      // Failures are swallowed so a DB success isn't undone by an email
      // outage — the booking still appears in the DJ's Booking Requests.
      try {
        await fetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'booking_request',
            bookingId: json.id,
            djUserId: dj.id,
            djName: dj.name,
            requesterName: normalizeName(fullName) || currentUser.name,
            eventDate: dateKey,
            // Event type — already saved to the DB above. We pass either
            // the canonical type ('wedding', 'mitzvah', etc.) or the
            // user-entered "other" label so the email reflects what the
            // booker actually picked.
            eventType: eventType === 'other'
              ? (eventTypeOther.trim() || 'other')
              : mobEventLabel(eventType, customEventTypes),
            eventDetails,
            // Times — DJ wants to know start/end at a glance from the
            // email so they can decide quickly whether they're available.
            startTime,
            endTime: endTime || null,
            // Package title — gives the DJ context on what tier was
            // selected without opening the booking. Null for is_quote
            // bookings where no package is involved.
            packageTitle: pkgTitleForEmail,
            // HTML-formatted package details (bullets / checklists from the
            // DJ's profile editor). Shown under the Package row in the email
            // so the DJ sees exactly what tier was requested.
            packageDetails: pkgDetailsForEmail,
            venueName: venueName.trim(),
            venueAddress: venueAddress.trim(),
            // isWedding drives the "Reception Start/End Time" labelling in the
            // email. Cocktail hour itself is available for all mobile events.
            isWedding,
            cocktailNeeded: wantsCocktail ? true : null,
            cocktailStart: wantsCocktail ? cocktailStart : null,
            cocktailSameRoom: wantsCocktail ? !!cocktailSameRoom : null,
            ceremonyNeeded: wantsCeremony ? true : null,
            ceremonyStart: wantsCeremony ? ceremonyStart : null,
            ceremonySameRoom: wantsCeremony ? !!ceremonySameRoom : null,
            setupHours: selectedPkg?.setupHours ? String(selectedPkg.setupHours) : null,
            // Computed package price for this gig (null for is_quote
            // bookings). The email route reads quotedRate to show the
            // rate box instead of the "respond with a quote" prompt.
            quotedRate: created.quoted_rate,
            originalRate: created.original_rate,
            discountLabel: created.discount_label,
            discountAmount: created.discount_amount,
          }),
        });
      } catch (e) {
        console.warn('DJ email failed:', e);
      }

      // Confirmation copy to the booker — gives them a record of the
      // request they just sent and confirms it landed. Mirrors the
      // ClubBookingForm pattern. Best-effort; failures don't surface to
      // the user since the booking itself already succeeded above.
      try {
        await fetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'booking_request_confirmation',
            bookingId: json.id,
            requesterUserId: currentUser.id,
            requesterName: normalizeName(fullName) || currentUser.name,
            djName: dj.name,
            eventDate: dateKey,
            eventType: eventType === 'other'
              ? (eventTypeOther.trim() || 'other')
              : mobEventLabel(eventType, customEventTypes),
            eventDetails,
            packageTitle: pkgTitleForEmail,
            packageDetails: pkgDetailsForEmail,
            venueName: venueName.trim(),
            venueAddress: venueAddress.trim(),
            startTime,
            endTime: endTime || null,
            isWedding,
            cocktailNeeded: wantsCocktail ? true : null,
            cocktailStart: wantsCocktail ? cocktailStart : null,
            cocktailSameRoom: wantsCocktail ? !!cocktailSameRoom : null,
            ceremonyNeeded: wantsCeremony ? true : null,
            ceremonyStart: wantsCeremony ? ceremonyStart : null,
            ceremonySameRoom: wantsCeremony ? !!ceremonySameRoom : null,
            setupHours: selectedPkg?.setupHours ? String(selectedPkg.setupHours) : null,
            quotedRate: created.quoted_rate,
            originalRate: created.original_rate,
            discountLabel: created.discount_label,
            discountAmount: created.discount_amount,
            // Frozen tax/deposit + add-on snapshot → the confirmation email's
            // itemized bill (sales tax, deposit, balance due day of event).
            taxPct: created.tax_pct,
            taxAmount: created.tax_amount,
            totalWithTax: created.total_with_tax,
            depositPct: created.deposit_pct,
            depositAmount: created.deposit_amount,
            cocktailPrice: created.cocktail_price,
            ceremonyPrice: created.ceremony_price,
            addons: created.addons,
          }),
        });
      } catch {
        // Best-effort
      }

      setSuccessState({ isQuote: created.is_quote });
      // Tell the Booking Assistant the request actually went through, so its
      // "Start my booking request" button can switch to a sent/disabled state.
      if (prefillSlug) {
        window.dispatchEvent(new CustomEvent('gdc:booking-submitted', { detail: { slug: prefillSlug } }));
      }
      // Notify the parent so the calendar can refresh pending dates — the
      // just-requested date should immediately render a "Pending" pill.
      onSubmitted?.();
      // Auto-dismiss the form after a short delay (matches ClubBookingForm)
      setTimeout(() => onClose(), 2500);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Submission failed';
      setErrorMsg(`Error: ${msg}`);
      setSubmitting(false);

      // BRING THE ERROR INTO VIEW.
      //
      // Client-side validation scrolls to the offending field (see fail()),
      // but a SERVER rejection didn't scroll anywhere — and by submit time the
      // booker is at the bottom of a long form, looking at a button that
      // stopped spinning for no visible reason. The message was rendered at
      // the top of the modal, off screen.
      //
      // Rejections that name a field are pointed at that field so it gets the
      // red ring too; everything else scrolls to the banner.
      const emailRejected = /email/i.test(msg) && needsEmail;
      if (emailRejected) setRejectedEmail(contactEmail.trim().toLowerCase());
      setTimeout(() => {
        const target = emailRejected
          ? document.getElementById('mpf-email')
          : document.getElementById('mpf-error');
        if (!target) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (emailRejected) {
          setErrorFieldId('mpf-email');
          (target as HTMLElement).focus({ preventScroll: true });
        }
      }, 50);
    }
  }

  // ── Success state ────────────────────────────────────────────────
  if (successState) {
    if (!mounted) return null;
    const djName = dj.name || 'The DJ';
    return createPortal(
      <div className={styles.formWrap}>
        <div className={styles.successCard}>
          <div className={styles.successCheck}>✓</div>
          <div className={styles.successTitle}>
            {successState.isQuote ? 'Quote Request Sent' : 'Booking Request Sent'}
          </div>
          <div className={styles.successMsg}>
            {djName} will be in touch shortly.
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  // ── Form render ──────────────────────────────────────────────────
  // Submit label: in no-packages mode, the booking is implicitly a quote
  // request (the DJ has nothing priced and will respond with a price).
  // When packages exist, fall back to the priceResult check.
  const submitLabel = !hasAnyPackages
    ? 'Request Quote'
    : priceResult?.isQuote
    ? 'Request Quote'
    : 'Request Booking';

  if (!mounted) return null;

  // Appends the red-ring highlight class to whichever field failed
  // validation. The highlight clears as soon as errorFieldId is reset
  // (on the next submit attempt or when that field is edited).
  const fieldClass = (id: string, base: string): string =>
    errorFieldId === id ? `${base} ${styles.fieldError}` : base;

  // ── Per-field "valid → show checkmark" flags ───────────────────────
  // A green check appears in a field once its value is valid. Rules vary
  // by field (per Anthony): Phone needs a real number; text fields just
  // need content; selects need a non-placeholder choice.
  //   - Phone: 10–15 digits once formatting is stripped (covers US/CA
  //     and international; rejects half-typed numbers).
  //   - Guests: a real positive number.
  //   - Text fields (venue name/address/room): any non-empty text.
  //   - Selects (event type, times): any value other than the
  //     "Select…" placeholder.
  // The Message box is intentionally excluded.
  const phoneValid = (() => {
    const digits = phone.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15;
  })();
  const guestsValid = guests.trim() !== '' && Number(guests) > 0;
  const venueNameValid = venueName.trim() !== '';
  // Address is valid for the checkmark once it's a substantial entry —
  // either 10+ characters typed, or selected from the autocomplete
  // dropdown (a real picked address is inherently complete).
  const venueAddressValid = addressPicked || venueAddress.trim().length >= 10;
  const roomValid = room.trim() !== '';
  const eventTypeValid = eventType !== ''
    && (eventType !== 'other' || eventTypeOther.trim() !== '');
  const startTimeValid = startTime !== '';
  const endTimeValid = endTime !== '';

  // ── Close with "save to book later?" ───────────────────────────────
  // If the host typed any booking details, closing offers to stash them so a
  // later visit (or clicking a date again) lands on a pre-filled form.
  // "Discard" wipes the saved draft; a clean form just closes.
  const formHasData = !!(
    venueName.trim() || venueAddress.trim() || room.trim() || guests.trim()
    || eventType || startTime || endTime || message.trim() || selectedPkgIdx != null
    || contactEmail.trim()
  );
  function requestClose() {
    if (formHasData) setSavePromptOpen(true);
    else onClose();
  }
  function saveForLater() {
    if (prefillSlug) {
      saveBookingPrefill({
        slug: prefillSlug,
        date: dateKey,
        eventTypeKey: eventType || undefined,
        eventSubType: eventSubType || undefined,
        startTime: startTime || undefined,
        endTime: endTime || undefined,
        venueName: venueName || undefined,
        venueAddress: venueAddress || undefined,
        roomDetails: room || undefined,
        guestCount: guests || undefined,
        fullName: fullName || undefined,
        email: contactEmail || undefined,
        phone: phone || undefined,
        notes: message || undefined,
        ts: Date.now(),
      });
    }
    setSavePromptOpen(false);
    onClose();
  }
  function discardAndClose() {
    if (prefillSlug) clearBookingPrefill(prefillSlug);
    setSavePromptOpen(false);
    onClose();
  }

  // DJ-side accounts can't book DJs — show only the message, not the form.
  if (viewerCannotBook) {
    return createPortal(
      <div className={styles.formWrap}>
        <div className={styles.formCard}>
          <div className={styles.formHeaderRow}>
            <div>
              <div className={styles.formHeaderEyebrow}>Booking Request</div>
              <div className={styles.formHeaderDate}>{dateLabel}</div>
            </div>
            <button type="button" onClick={onClose} className={styles.formCloseBtn} aria-label="Close booking form">✕</button>
          </div>
          <div className={`${styles.alert} ${styles.alertError}`}>
            You need a host account to book a DJ. DJ accounts can&apos;t book other DJs.
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div className={styles.formWrap}>
      <div ref={rootRef} className={styles.formCard}>
        <div className={styles.formHeaderRow}>
          <div>
            <div className={styles.formHeaderEyebrow}>Booking Request</div>
            <div className={styles.formHeaderDate}>{dateLabel}</div>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className={styles.formCloseBtn}
            aria-label="Close booking form"
          >
            ✕
          </button>
        </div>

        {/* id is what the submit handler scrolls to when the server rejects
            something that doesn't map to a single field. */}
        {errorMsg && <div id="mpf-error" className={`${styles.alert} ${styles.alertError}`}>{errorMsg}</div>}

        {/* Your Name — the DJ's contract needs a first AND a last name, and
            this is the last moment before one gets generated where the host is
            actually here to supply it. Plain text when the account already has
            a full one; a field only when it's short a surname. */}
        <div className={styles.formRow}>
          {!needsFullName && !editingName ? (
            // Stored name: label + value + edit pencil all on ONE line, same as
            // the known-phone row.
            <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
              <label htmlFor="mpf-full-name" style={{ marginBottom: 0, whiteSpace: 'nowrap' }}>Your Name</label>
              <div style={{ color: 'var(--white,#fff)', fontSize: '.95rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {accountName}
              </div>
              <button
                type="button"
                onClick={() => setEditingName(true)}
                aria-label="Edit your name"
                title="Edit"
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--neon,#00e0a4)', fontSize: '1rem', lineHeight: 1, padding: 2, flex: 'none' }}
              >
                {'✎'}
              </button>
            </div>
          ) : (
            <>
              <label htmlFor="mpf-full-name">Your Name</label>
              <FieldCheck valid={fullNameValid}>
                <input
                  id="mpf-full-name"
                  type="text"
                  placeholder="Jane Smith"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className={`${fieldClass('mpf-full-name', styles.input)} ${styles.hasCheck}`}
                  autoComplete="name"
                  autoFocus={editingName}
                />
              </FieldCheck>
              <small style={{ display: 'block', marginTop: '.35rem', color: 'var(--muted)', fontSize: '.7rem' }}>
                First and last name.
              </small>
            </>
          )}
        </div>

        {/* Phone — shown as plain text when we already have it from the
            account. Nothing to fill in, so nothing that looks fillable: an
            empty-looking input next to a number they just proved they own
            reads as another thing to do. */}
        <div className={styles.formRow}>
          {knownPhone && !editingPhone ? (
            // Label + number + SMS opt-in all on ONE line — the value is
            // read-only (from the account), so a stacked label just burns a row.
            <div style={{ display: 'flex', alignItems: 'center', gap: '.6rem', flexWrap: 'wrap' }}>
              <label htmlFor="mpf-phone" style={{ marginBottom: 0, whiteSpace: 'nowrap' }}>Phone</label>
              <div style={{ color: 'var(--white,#fff)', fontSize: '.95rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
                {phone}
              </div>
              <button
                type="button"
                onClick={() => setEditingPhone(true)}
                aria-label="Edit your phone number"
                title="Edit"
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--neon,#00e0a4)', fontSize: '1rem', lineHeight: 1, padding: 2, flex: 'none' }}
              >
                {'✎'}
              </button>
              {/* Full-width on its own line (flexBasis 100%) so it never runs
                  off the screen on a phone; sits inline beside the number only
                  when there's room on wider screens. */}
              <label style={{ display: 'flex', alignItems: 'center', gap: '.45rem', cursor: 'pointer', userSelect: 'none', marginBottom: 0, flex: '1 1 100%', minWidth: 0 }}>
                <input
                  type="checkbox"
                  checked={smsOptIn}
                  onChange={(e) => setSmsOptIn(e.target.checked)}
                  style={{ accentColor: 'var(--neon,#00f5c4)', width: 16, height: 16, flex: 'none' }}
                />
                <span style={{ fontSize: '.78rem', color: 'var(--muted,#9a9ab0)', textTransform: 'none', letterSpacing: 'normal', fontWeight: 400 }}>
                  Text me updates. Msg &amp; data rates may apply.
                </span>
              </label>
            </div>
          ) : (
            <>
            <label htmlFor="mpf-phone">Phone Number</label>
            <FieldCheck valid={phoneValid}>
              <input
                id="mpf-phone"
                type="tel"
                inputMode="tel"
                placeholder="(555) 555-5555"
                value={phone}
                onChange={handlePhoneChange}
                className={`${fieldClass('mpf-phone', styles.input)} ${styles.hasCheck}`}
                autoComplete="tel"
                autoFocus={editingPhone}
              />
            </FieldCheck>
            </>
          )}
        </div>

        {/* SMS opt-in — standalone row only when the phone is an editable input.
            The known-phone case renders it inline on the phone row above. */}
        {(!knownPhone || editingPhone) && (
          <div className={styles.formRow}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '.55rem', cursor: 'pointer', userSelect: 'none', marginBottom: 0 }}>
              <input
                type="checkbox"
                checked={smsOptIn}
                onChange={(e) => setSmsOptIn(e.target.checked)}
                style={{ accentColor: 'var(--neon,#00f5c4)', width: 16, height: 16, flex: 'none' }}
              />
              {/* Override .formRow label (uppercase + letter-spacing + bold) so
                  the consent line reads as normal sentence-case body text. */}
              <span style={{ fontSize: '.8rem', color: 'var(--muted,#9a9ab0)', textTransform: 'none', letterSpacing: 'normal', fontWeight: 400 }}>
                Text me updates. Msg &amp; data rates may apply.
              </span>
            </label>
          </div>
        )}

        {/* Email — ONLY for accounts that don't have one (phone signups).
            Everything after this booking is an email; without an address the
            host would book and then never hear from anyone again. */}
        {needsEmail && (
          <div className={styles.formRow}>
            <label htmlFor="mpf-email">Email Address</label>
            <FieldCheck valid={emailValid}>
              <input
                id="mpf-email"
                type="email"
                inputMode="email"
                placeholder="your@email.com"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                className={`${fieldClass('mpf-email', styles.input)} ${styles.hasCheck}`}
                autoComplete="email"
              />
            </FieldCheck>
            <small style={{ display: 'block', marginTop: '.35rem', color: 'var(--muted)', fontSize: '.7rem' }}>
              Booking details will be sent to this email address.
            </small>
          </div>
        )}

        {/* Event Type */}
        <div className={styles.formRow}>
          <label htmlFor="mpf-event-type">Type of Event</label>
          <FieldCheck valid={eventTypeValid}>
            <select
              id="mpf-event-type"
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className={`${fieldClass('mpf-event-type', styles.select)} ${styles.hasCheckSelect}`}
            >
              <option value="">—</option>
              {Object.entries(MOB_EVENT_TYPE_LABELS).map(([val, lbl]) =>
                eventTypesAllowed.includes(val) ? (
                  <option key={val} value={val}>{lbl}</option>
                ) : null
              )}
              {eventTypesAllowed
                .filter((v) => !MOB_EVENT_TYPE_LABELS[v])
                .map((v) => (
                  <option key={v} value={v}>{mobEventLabel(v, customEventTypes)}</option>
                ))}
            </select>
          </FieldCheck>
          {eventType === 'other' && (
            <input
              type="text"
              placeholder=""
              value={eventTypeOther}
              onChange={(e) => setEventTypeOther(e.target.value)}
              className={styles.input}
              style={{ marginTop: '.4rem' }}
            />
          )}
          {/* Event-type-specific sub-fields. Six types take a single
              "Type of X" text field; Birthday takes age + surprise. */}
          {EVENT_SUBFIELDS[eventType]?.textLabel && (
            <div style={{ marginTop: '.6rem' }}>
              <label htmlFor="mpf-event-subtype">{EVENT_SUBFIELDS[eventType].textLabel}</label>
              <input
                id="mpf-event-subtype"
                type="text"
                placeholder=""
                value={eventSubType}
                onChange={(e) => setEventSubType(e.target.value)}
                className={styles.input}
                style={{ marginTop: '.3rem' }}
              />
            </div>
          )}
          {EVENT_SUBFIELDS[eventType]?.isBirthday && (
            <div style={{ marginTop: '.6rem' }}>
              <label htmlFor="mpf-birthday-age">Guest of Honor Age?</label>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '1rem',
                  marginTop: '.3rem',
                  flexWrap: 'wrap',
                }}
              >
                <input
                  id="mpf-birthday-age"
                  // text + numeric inputMode: a numeric keypad on mobile but no
                  // up/down spinner arrows (type="number" renders those).
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder=""
                  value={birthdayAge}
                  onChange={(e) => setBirthdayAge(e.target.value.replace(/[^0-9]/g, ''))}
                  className={styles.input}
                  style={{ width: '90px', flexShrink: 0 }}
                />
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '.55rem',
                    cursor: 'pointer',
                    fontSize: '.85rem',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={surprise}
                    onChange={(e) => setSurprise(e.target.checked)}
                    style={{
                      width: 16,
                      height: 16,
                      flexShrink: 0,
                      accentColor: 'var(--neon)',
                      cursor: 'pointer',
                    }}
                  />
                  Is this a Surprise Party?
                </label>
              </div>
            </div>
          )}
        </div>

        {/* Venue Name */}
        <div className={styles.formRow}>
          <label htmlFor="mpf-venue-name">Venue Name</label>
          <FieldCheck valid={venueNameValid}>
            <input
              id="mpf-venue-name"
              type="text"
              placeholder=""
              value={venueName}
              onChange={(e) => setVenueName(e.target.value)}
              className={`${fieldClass('mpf-venue-name', styles.input)} ${styles.hasCheck}`}
            />
          </FieldCheck>
        </div>

        {/* Venue Address — country dropdown + Nominatim autocomplete.
            The country select scopes suggestions; the booker picks it
            first so addresses only populate for the selected country. */}
        <div className={styles.formRow}>
          <label htmlFor="mpf-venue-address">Venue Address</label>
          <div className={styles.addressRow}>
            <select
              aria-label="Venue country"
              className={`${styles.select} ${styles.countrySelect}`}
              value={venueCountry}
              onChange={(e) => {
                setVenueCountry(e.target.value);
                // Country changed — existing suggestions no longer valid.
                setAddrSuggestions([]);
                setShowAddrSuggestions(false);
                venueCoordsRef.current = null;
              }}
            >
              {BOOKING_COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.code.toUpperCase()}
                </option>
              ))}
            </select>
            <div className={styles.addressInputWrap}>
              <input
                id="mpf-venue-address"
                type="text"
                placeholder=""
                value={venueAddress}
                onChange={(e) => {
                  const val = e.target.value;
                  setVenueAddress(val);
                  // User started typing again — invalidate previously picked coords
                  venueCoordsRef.current = null;
                  // No longer a dropdown-selected address.
                  setAddressPicked(false);
                  // Debounce the Nominatim fetch; vanilla uses 350ms
                  if (addrTimerRef.current) clearTimeout(addrTimerRef.current);
                  if (val.trim().length < 3) {
                    setAddrSuggestions([]);
                    setShowAddrSuggestions(false);
                    return;
                  }
                  addrTimerRef.current = setTimeout(async () => {
                    // Scope suggestions to the selected country.
                    const results = await searchAddresses(val.trim(), venueCountry);
                    setAddrSuggestions(results);
                    setShowAddrSuggestions(results.length > 0);
                  }, 350);
                }}
                onBlur={() => {
                  // Delay so click on a suggestion can fire before we hide
                  setTimeout(() => setShowAddrSuggestions(false), 150);
                }}
                onFocus={() => {
                  if (addrSuggestions.length > 0) setShowAddrSuggestions(true);
                }}
                className={`${fieldClass('mpf-venue-address', styles.input)} ${styles.hasCheck}`}
                autoComplete="off"
              />
              {venueAddressValid && (
                <span className={styles.fieldCheckMark} aria-hidden="true">✓</span>
              )}
              {showAddrSuggestions && addrSuggestions.length > 0 && (
                <div className={styles.addrSuggestions}>
                  {addrSuggestions.map((s, i) => (
                    <div
                      key={i}
                      className={styles.addrSuggestion}
                      // Use onMouseDown not onClick — fires before the input's
                      // onBlur, so the suggestion list isn't dismissed first.
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setVenueAddress(s.display);
                        setAddressPicked(true);
                        if (s.lat != null && s.lon != null) {
                          venueCoordsRef.current = { lat: s.lat, lon: s.lon };
                        } else {
                          venueCoordsRef.current = null;
                        }
                        setShowAddrSuggestions(false);
                      }}
                    >
                      {s.display}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Room Details */}
        <div className={styles.formRow}>
          <label htmlFor="mpf-room">
            Room Details <span className={styles.optional}>(optional)</span>
          </label>
          <FieldCheck valid={roomValid}>
            <input
              id="mpf-room"
              type="text"
              placeholder=""
              value={room}
              onChange={(e) => setRoom(e.target.value)}
              className={`${styles.input} ${styles.hasCheck}`}
            />
          </FieldCheck>
        </div>

        {/* Guests */}
        <div className={styles.formRow}>
          <label htmlFor="mpf-guests">Estimated Number of Guests</label>
          <FieldCheck valid={guestsValid}>
            <input
              id="mpf-guests"
              type="number"
              onWheel={(e) => e.currentTarget.blur()}
              min={1}
              placeholder=""
              value={guests}
              onChange={(e) => setGuests(e.target.value)}
              className={`${styles.input} ${styles.smallNumberInput} ${styles.hasCheck}`}
            />
          </FieldCheck>
        </div>

        {/* Times */}
        <div className={styles.timesRow}>
          <div className={styles.timeCol}>
            <label htmlFor="mpf-start-time">
              {isWedding ? 'Reception Start Time' : 'Event Start Time'}
            </label>
            <FieldCheck valid={startTimeValid}>
              <select
                id="mpf-start-time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className={`${fieldClass('mpf-start-time', styles.select)} ${styles.hasCheckSelect}`}
              >
                <option value="">—</option>
                {MOB_TIME_OPTIONS.map(o => (
                  <option key={o.val} value={o.val}>{o.label}</option>
                ))}
              </select>
            </FieldCheck>
          </div>
          <div className={styles.timeCol}>
            <label htmlFor="mpf-end-time">
              {isWedding ? 'Reception End Time' : 'Event End Time'}
            </label>
            <FieldCheck valid={endTimeValid}>
              <select
                id="mpf-end-time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className={`${styles.select} ${styles.hasCheckSelect}`}
              >
                <option value="">—</option>
                {endTimeOptions.map(o => (
                  <option key={o.val} value={o.val}>{o.label}</option>
                ))}
              </select>
            </FieldCheck>
          </div>
        </div>
        {durationLabel(hoursBetween(startTime, endTime)) && (
          <div className={styles.durationNoteRight}>
            {isWedding ? 'Reception Duration' : 'Event Duration'}: {durationLabel(hoursBetween(startTime, endTime))}
          </div>
        )}

        {/* Cocktail-hour subsection — WEDDINGS ONLY. General/Mitzvah and other
            mobile events no longer offer a cocktail-hour add-on. */}
        {cocktailEligible && isWedding && (
          <div className={styles.weddingFields} id="mpf-cocktail-needed" style={{ scrollMarginTop: '90px' }}>
            <div className={styles.cocktailHeaderRow}>
              <div className={styles.weddingHeader} style={errorFieldId === 'mpf-cocktail-needed' ? { color: 'var(--danger, #ff5f5f)' } : undefined}>Cocktail Hour</div>
            </div>
            <div className={styles.weddingPrompt} style={errorFieldId === 'mpf-cocktail-needed' ? { color: 'var(--danger, #ff5f5f)' } : undefined}>Is music needed for cocktail hour?</div>
            <div className={styles.radioGroup}>
              <label className={styles.radioPill}>
                <input
                  type="radio"
                  name="mpf-cocktail-yn"
                  checked={cocktailNeeded === true}
                  onChange={() => setCocktailNeeded(true)}
                />
                <span className={styles.radioPillLabel}>Yes</span>
              </label>
              <label className={styles.radioPill}>
                <input
                  type="radio"
                  name="mpf-cocktail-yn"
                  checked={cocktailNeeded === false}
                  onChange={() => setCocktailNeeded(false)}
                />
                <span className={styles.radioPillLabel}>No</span>
              </label>
            </div>
            {cocktailNeeded === true && (
              <div>
                <div style={{ marginBottom: '.6rem' }}>
                  <label
                    htmlFor="mpf-cocktail-start"
                    style={{
                      fontFamily: "'Space Mono', monospace",
                      fontSize: '.58rem',
                      letterSpacing: '.06em',
                      textTransform: 'uppercase',
                      color: 'var(--white)',
                      display: 'block',
                      marginBottom: '.3rem',
                    }}
                  >
                    Cocktail Start Time
                  </label>
                  <select
                    id="mpf-cocktail-start"
                    value={cocktailStart}
                    onChange={(e) => setCocktailStart(e.target.value)}
                    className={fieldClass('mpf-cocktail-start', styles.select)}
                  >
                    <option value="">—</option>
                    {MOB_TIME_OPTIONS.map(o => (
                      <option key={o.val} value={o.val}>{o.label}</option>
                    ))}
                  </select>
                  {cocktailWarn && (
                    <div className={styles.cocktailWarn}>
                      ⚠ Cocktail hour must start before the {isWedding ? 'reception' : 'event'}. Please select an earlier time.
                    </div>
                  )}
                  {!cocktailWarn && halfHourLabel(halfHoursBetween(cocktailStart, startTime)) && (
                    <div className={styles.cocktailDurationNote}>
                      Cocktail hour duration: {halfHourLabel(halfHoursBetween(cocktailStart, startTime))}
                    </div>
                  )}
                </div>
                <div id="mpf-cocktail-room" style={{ fontSize: '.85rem', color: errorFieldId === 'mpf-cocktail-room' ? 'var(--danger, #ff5f5f)' : 'var(--white)', marginBottom: '.5rem', scrollMarginTop: '90px' }}>
                  Is the cocktail hour in the same room as the {isWedding ? 'reception' : 'event'}?
                </div>
                <div className={styles.radioGroup}>
                  <label className={styles.radioPill}>
                    <input
                      type="radio"
                      name="mpf-cocktail-room"
                      checked={cocktailSameRoom === true}
                      onChange={() => setCocktailSameRoom(true)}
                    />
                    <span className={styles.radioPillLabel}>Yes</span>
                  </label>
                  <label className={styles.radioPill}>
                    <input
                      type="radio"
                      name="mpf-cocktail-room"
                      checked={cocktailSameRoom === false}
                      onChange={() => setCocktailSameRoom(false)}
                    />
                    <span className={styles.radioPillLabel}>No</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Music-for-ceremony subsection — WEDDINGS ONLY. Independent add-on
            that mirrors the cocktail-hour block above. */}
        {isWedding && (
          <div className={styles.weddingFields} id="mpf-ceremony-needed" style={{ scrollMarginTop: '90px' }}>
            <div className={styles.cocktailHeaderRow}>
              <div className={styles.weddingHeader} style={errorFieldId === 'mpf-ceremony-needed' ? { color: 'var(--danger, #ff5f5f)' } : undefined}>Music For Ceremony</div>
            </div>
            <div className={styles.weddingPrompt} style={errorFieldId === 'mpf-ceremony-needed' ? { color: 'var(--danger, #ff5f5f)' } : undefined}>Is music needed for the ceremony?</div>
            <div className={styles.radioGroup}>
              <label className={styles.radioPill}>
                <input
                  type="radio"
                  name="mpf-ceremony-yn"
                  checked={ceremonyNeeded === true}
                  onChange={() => setCeremonyNeeded(true)}
                />
                <span className={styles.radioPillLabel}>Yes</span>
              </label>
              <label className={styles.radioPill}>
                <input
                  type="radio"
                  name="mpf-ceremony-yn"
                  checked={ceremonyNeeded === false}
                  onChange={() => setCeremonyNeeded(false)}
                />
                <span className={styles.radioPillLabel}>No</span>
              </label>
            </div>
            {ceremonyNeeded === true && (
              <div>
                <div style={{ marginBottom: '.6rem' }}>
                  <label
                    htmlFor="mpf-ceremony-start"
                    style={{
                      fontFamily: "'Space Mono', monospace",
                      fontSize: '.58rem',
                      letterSpacing: '.06em',
                      textTransform: 'uppercase',
                      color: 'var(--white)',
                      display: 'block',
                      marginBottom: '.3rem',
                    }}
                  >
                    Ceremony Start Time
                  </label>
                  <select
                    id="mpf-ceremony-start"
                    value={ceremonyStart}
                    onChange={(e) => setCeremonyStart(e.target.value)}
                    className={fieldClass('mpf-ceremony-start', styles.select)}
                  >
                    <option value="">—</option>
                    {MOB_TIME_OPTIONS.map(o => (
                      <option key={o.val} value={o.val}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div id="mpf-ceremony-room" style={{ fontSize: '.85rem', color: errorFieldId === 'mpf-ceremony-room' ? 'var(--danger, #ff5f5f)' : 'var(--white)', marginBottom: '.5rem', scrollMarginTop: '90px' }}>
                  Is the ceremony in the same room as the reception?
                </div>
                <div className={styles.radioGroup}>
                  <label className={styles.radioPill}>
                    <input
                      type="radio"
                      name="mpf-ceremony-room"
                      checked={ceremonySameRoom === true}
                      onChange={() => setCeremonySameRoom(true)}
                    />
                    <span className={styles.radioPillLabel}>Yes</span>
                  </label>
                  <label className={styles.radioPill}>
                    <input
                      type="radio"
                      name="mpf-ceremony-room"
                      checked={ceremonySameRoom === false}
                      onChange={() => setCeremonySameRoom(false)}
                    />
                    <span className={styles.radioPillLabel}>No</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Packages */}
        {hasAnyPackages ? (
          <div className={styles.formRow}>
            <PackagesSection
              formReady={formReadyForPackages}
              eventType={eventType}
              categoryPkgs={categoryPkgs}
              generalPkgs={generalPkgs}
              ownList={
                specialtyTypes.includes(eventType) ||
                ((packagesAll as { model?: string }).model === 'independent' &&
                  Array.isArray((packagesAll as { overrides?: Record<string, unknown[]> }).overrides?.[eventType]))
              }
              selectedPkgIdx={selectedPkgIdx}
              onSelect={(idx) => setSelectedPkgIdx(idx)}
              onPhotoClick={(photos, details, start = 0) => setPhotoLightboxUrl({ photos, details, active: start })}
              startTime={startTime}
              endTime={endTime}
              depositPct={depositPct}
              wantsCocktail={wantsCocktail}
              cocktailStart={cocktailStart}
              wantsCeremony={wantsCeremony}
              dayAdjustPct={dayAdjustPct}
              cur={cur}
            />
          </div>
        ) : (
          // No packages defined → quote-style notice. The DJ will respond
          // with a price via their booking-requests page.
          formReadyForPackages && (
            <div className={styles.formRow}>
              <div className={styles.noPackagesMsg}>
                This DJ accepts custom requests. Submit your details and they&apos;ll
                respond with a quote.
              </div>
            </div>
          )
        )}

        {/* ADD-ONS — optional extras for any package. Shown once a package is
            picked; toggling one adds its price to the estimate below. */}
        {mobAddons.length > 0 && selectedPkgIdx != null && (
          <div style={{ margin: '18px 0' }}>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: '.04em', color: 'var(--neon,#00e0a4)', textTransform: 'uppercase', marginBottom: 8 }}>
              Add-ons/Extras
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 360, overflowY: 'auto', paddingRight: 4 }}>
              {mobAddons.map((addon) => {
                const on = selectedAddons.includes(addon._idx);
                const price = Number(addon.price);
                const hasPrice = Number.isFinite(price) && price > 0;
                return (
                  <button
                    key={addon._idx}
                    type="button"
                    onClick={() => toggleAddon(addon._idx)}
                    aria-pressed={on}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left',
                      width: '100%', padding: 10, borderRadius: 12, cursor: 'pointer',
                      // Selection shows only in the border + checkbox — no text-area tint.
                      background: 'rgba(255,255,255,.03)',
                      border: `1.5px solid ${on ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.12)'}`,
                      color: 'inherit', font: 'inherit',
                    }}
                  >
                    {addon.photo && (
                      isVideoUrl(addon.photo) ? (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label="Expand video"
                          title="Tap to play"
                          onClick={(e) => { e.stopPropagation(); setAddonZoom(addon.photo || null); }}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setAddonZoom(addon.photo || null); } }}
                          style={{ position: 'relative', width: 52, height: 52, flex: '0 0 auto', borderRadius: 8, cursor: 'zoom-in', overflow: 'hidden', display: 'inline-flex' }}
                        >
                          <video src={addon.photo} muted playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onLoadedMetadata={(e) => { const v = e.currentTarget; try { if (v.currentTime < 0.1) v.currentTime = 0.1; } catch { /* ignore */ } }} />
                          <span aria-hidden style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                            <span style={{ width: 18, height: 18, borderRadius: '50%', background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <svg width="9" height="9" viewBox="0 0 24 24" fill="#fff"><polygon points="6 4 20 12 6 20" /></svg>
                            </span>
                          </span>
                        </span>
                      ) : (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label="Expand photo"
                          title="Tap to expand"
                          onClick={(e) => { e.stopPropagation(); setAddonZoom(addon.photo || null); }}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setAddonZoom(addon.photo || null); } }}
                          style={{ width: 52, height: 52, flex: '0 0 auto', borderRadius: 8, cursor: 'zoom-in', background: `center/cover no-repeat url(${addon.photo})` }}
                        />
                      )
                    )}
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 14 }}>{addon.title}</span>
                        {hasPrice && <span style={{ fontWeight: 700, fontSize: 14, whiteSpace: 'nowrap' }}>+{cur}{price.toLocaleString()}</span>}
                      </span>
                      {addon.details && <AddonDetails html={addon.details} />}
                    </span>
                    <span
                      aria-hidden
                      style={{
                        width: 22, height: 22, flex: '0 0 auto', borderRadius: 6,
                        border: `2px solid ${on ? 'var(--neon,#00e0a4)' : 'rgba(255,255,255,.3)'}`,
                        background: on ? 'var(--neon,#00e0a4)' : 'transparent',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        color: '#0b0b10', fontSize: 14, fontWeight: 900,
                      }}
                    >
                      {on ? '✓' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Add-on photo lightbox — tap the thumbnail to see it full-size. */}
        {addonZoom && (
          <div
            onClick={() => setAddonZoom(null)}
            style={{
              position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.85)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, cursor: 'zoom-out',
            }}
          >
            {isVideoUrl(addonZoom) ? (
              <video
                src={addonZoom}
                controls
                autoPlay
                playsInline
                onClick={(e) => e.stopPropagation()}
                style={{ maxWidth: '92vw', maxHeight: '88vh', borderRadius: 12, objectFit: 'contain', boxShadow: '0 10px 40px rgba(0,0,0,.6)' }}
              />
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={addonZoom}
                alt="Add-on"
                onClick={(e) => e.stopPropagation()}
                style={{ maxWidth: '92vw', maxHeight: '88vh', borderRadius: 12, objectFit: 'contain', boxShadow: '0 10px 40px rgba(0,0,0,.6)' }}
              />
            )}
            <button
              type="button"
              onClick={() => setAddonZoom(null)}
              aria-label="Close"
              style={{
                position: 'fixed', top: 16, right: 16, width: 40, height: 40, borderRadius: '50%',
                background: 'rgba(255,255,255,.14)', border: 'none', color: '#fff', fontSize: 22, cursor: 'pointer',
              }}
            >
              ✕
            </button>
          </div>
        )}

        {/* Price display */}
        {priceResult && selectedPkgIdx != null && !selectedIsBareQuote && (
          <div className={styles.priceDisplay}>
            <div className={styles.priceLabel}>Estimated Total Price</div>

            {discount.amount > 0 && (
              <div className={styles.depositText} style={{ color: 'var(--neon,#00e0a4)', fontWeight: 700, marginBottom: 4 }}>
                {discount.label} — you save {cur}{discount.amount.toLocaleString()}
              </div>
            )}

            {/* Package price — big on its own when there's no breakdown;
                demoted to a supporting size when a Total sits below. */}
            <div
              className={
                priceResult.isQuote
                  ? `${styles.priceValue} ${styles.priceValueQuote}`
                  : styles.priceValue
              }
            >
              {priceResult.isQuote || priceResult.price == null ? (
                'Price on Request'
              ) : discount.amount > 0 && grandTotal != null ? (
                <>
                  <span style={{ textDecoration: 'line-through', opacity: 0.5, fontSize: '.7em', marginRight: 8 }}>
                    {cur}{(grandTotal + discount.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  {cur}{grandTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </>
              ) : (
                `${cur}${(grandTotal ?? (priceResult.price + addonsTotal)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              )}
            </div>

            {/* On a quote, explain what "Price on Request" means for the host. */}
            {(priceResult.isQuote || priceResult.price == null) && (
              <div className={styles.depositText} style={{ color: 'var(--muted,#8a8aa0)', maxWidth: 300, margin: '6px auto 0', lineHeight: 1.5 }}>
                The DJ will send back a quote once they review the details of your event and the package you have selected.
              </div>
            )}

            {/* Quote package + priced add-ons: the add-ons ARE priced now, and
                any promo code / site sale applies to them. Show the host their
                discounted add-on subtotal (the package price still comes from
                the DJ's quote). */}
            {(priceResult.isQuote || priceResult.price == null) && addonsTotal > 0 && (() => {
              const money2 = (n: number) => `${cur}${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
              // Per-add-on discount factor (promo/sale applies to the add-ons).
              const discFactor = (addonDiscount.amount > 0 && addonsTotal > 0)
                ? Math.max(0, addonsTotal - addonDiscount.amount) / addonsTotal : 1;
              const chosen = selectedAddons
                .map((origIdx) => mobAddons.find((x) => x._idx === origIdx))
                .filter((a): a is NonNullable<typeof a> => !!a && !!(a.title || '').trim());
              const rowStyle = { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' } as const;
              return (
                <div style={{ maxWidth: 300, margin: '12px auto 0', textAlign: 'left', borderTop: '1px solid var(--border,rgba(255,255,255,.18))', paddingTop: 10 }}>
                  {/* Package price — on request, same format as the add-ons below. */}
                  <div style={{ ...rowStyle, fontWeight: 700, marginBottom: 2 }}>
                    <span>Package price</span><span style={{ color: 'var(--muted,#8a8aa0)' }}>Request</span>
                  </div>
                  {chosen.map((a, i) => {
                    const p = Number(a.price) || 0;
                    const dp = Math.round(p * discFactor * 100) / 100;
                    return (
                      <div key={i} style={rowStyle}>
                        <span>{a.title}</span>
                        <span>
                          {addonDiscount.amount > 0 ? (
                            <s style={{ color: 'var(--muted,#8a8aa0)', textDecorationColor: 'var(--muted,#8a8aa0)', marginRight: 6 }}>{money2(p)}</s>
                          ) : null}
                          {money2(addonDiscount.amount > 0 ? dp : p)}
                        </span>
                      </div>
                    );
                  })}
                  {/* No "You save" summary here — the total saving isn't shown
                      until the package price exists (it comes from the DJ's quote). */}
                  <div style={{ fontSize: '.72rem', color: 'var(--muted,#8a8aa0)', marginTop: 6, lineHeight: 1.5 }}>
                    The DJ will add the package price when they send your quote.
                  </div>
                </div>
              );
            })()}

            {/* Itemized breakdown — package first, each add-on on its own line,
                tax (when it applies), then the big Total. */}
            {showPriceBreakdown && discountedTotal != null && grandTotal != null && (() => {
              const money2 = (n: number) => `${cur}${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
              const rowStyle = { display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' } as const;
              // priceResult.price is the package price (cocktail / ceremony folded
              // in); the chosen mobile add-ons are added on their own lines below.
              const pkgBase = priceResult.price ?? 0;
              const pkgName = ((selectedPkg as { title?: string } | null)?.title || '').trim() || 'Package';
              // When a discount is live, each charge shows its ORIGINAL price
              // struck through next to the discounted price. The discount is
              // spread across the lines in proportion to each (factor = the
              // post-discount subtotal over the pre-discount subtotal), so the
              // struck/discounted lines still sum to the real total below. The
              // separate "Discount" summary line is dropped in that case, since
              // every line already shows its own markdown.
              const hasDisc = discount.amount > 0 && basePrice != null && basePrice > 0;
              const factor = hasDisc ? (discountedTotal as number) / (basePrice as number) : 1;
              const priceCell = (orig: number, prefix = '') => hasDisc ? (
                <span>
                  <s style={{ color: 'var(--muted,#8a8aa0)', textDecorationColor: 'var(--muted,#8a8aa0)', marginRight: 6 }}>{prefix}{money2(orig)}</s>
                  <span style={{ color: 'var(--neon,#00e0a4)' }}>{prefix}{money2(orig * factor)}</span>
                </span>
              ) : (
                <span>{prefix}{money2(orig)}</span>
              );
              return (
              <div style={{ maxWidth: 300, margin: '12px auto 0', textAlign: 'left' }}>
                <div style={rowStyle}>
                  <span>{pkgName}</span>{priceCell(pkgBase)}
                </div>
                {/* Cocktail hour / ceremony music are folded INTO the package
                    price above — shown here as indented "of which" sub-lines so
                    the client sees what's inside the package, not as extra
                    charges on top (they don't add to the total). */}
                {priceResult.cocktailAddon > 0 && (
                  <div style={{ ...rowStyle, paddingLeft: 16, paddingTop: 1, paddingBottom: 1, fontSize: '.78rem', color: 'var(--muted,#8a8aa0)' }}>
                    <span>Cocktail hour</span>{priceCell(priceResult.cocktailAddon, '+')}
                  </div>
                )}
                {(priceResult.ceremonyAddon ?? 0) > 0 && (
                  <div style={{ ...rowStyle, paddingLeft: 16, paddingTop: 1, paddingBottom: 1, fontSize: '.78rem', color: 'var(--muted,#8a8aa0)' }}>
                    <span>Ceremony music</span>{priceCell(priceResult.ceremonyAddon ?? 0, '+')}
                  </div>
                )}
                {selectedAddons.map((origIdx) => {
                  const a = mobAddons.find((x) => x._idx === origIdx);
                  if (!a) return null;
                  const p = Number(a.price);
                  return (
                    <div key={origIdx} style={rowStyle}>
                      <span>{a.title}</span>{priceCell(Number.isFinite(p) ? p : 0, '+')}
                    </div>
                  );
                })}
                {discount.amount > 0 && (
                  <div style={{ ...rowStyle, color: 'var(--neon,#00e0a4)' }}>
                    <span>Total saving</span><span>−{money2(discount.amount)}</span>
                  </div>
                )}
                {taxPct > 0 && (
                  <div style={rowStyle}>
                    <span>Tax ({taxPct.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 })}%)</span><span>{money2(taxAmount)}</span>
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: '1.2rem', fontWeight: 800, color: 'var(--neon,#00e0a4)', borderTop: '1px solid var(--border,rgba(255,255,255,.2))', paddingTop: 8, marginTop: 6, paddingBottom: 10, borderBottom: '1px solid var(--border,rgba(255,255,255,.2))', marginBottom: 10 }}>
                  <span>Total</span><span>{cur}{grandTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                {depositPct > 0 && discountedDeposit != null && (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' }}>
                      <span>Deposit ({depositPct}%)</span><span>{cur}{discountedDeposit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.85rem', color: 'var(--white,#fff)', padding: '3px 0' }}>
                      <span>Balance due day of event</span><span>{cur}{(grandTotal - discountedDeposit).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                  </>
                )}
              </div>
              );
            })()}
            {priceResult.price != null && depositPct === 0 && taxPct === 0 && (
              <div className={styles.depositText}>No deposit required</div>
            )}
            {/* Cocktail hour / ceremony music now appear as indented sub-lines
                under the Package line in the breakdown above — no separate
                "Includes …" notes here. */}
            {!priceResult.isQuote && priceResult.price != null && Number(selectedPkg?.overtime) > 0 && (
              <div className={styles.overtimeNote}>
                Overtime rate: {cur}{Number(selectedPkg?.overtime).toLocaleString()}/hr
              </div>
            )}

            {/* Discounts the DJ has blocked on this date — sits under overtime. */}
            {exclusionMsg && (
              <div className={styles.overtimeNote} style={{ color: 'var(--muted,#8a8aa0)' }}>
                {exclusionMsg}
              </div>
            )}

            {/* Up-front date note: tells the booker when codes/sales are turned
                off for the picked date, before they try one. */}
            {!priceResult.isQuote && priceResult.price != null && dateExclusionNote && !exclusionMsg && (
              <div className={styles.overtimeNote} style={{ color: 'var(--muted,#8a8aa0)' }}>
                {dateExclusionNote}
              </div>
            )}

            {!priceResult.isQuote && priceResult.price != null && hasActiveCode && (
              <div style={{ marginTop: 10, display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  value={promoInput}
                  onChange={(e) => { setPromoInput(e.target.value.toUpperCase()); setPromoError(''); }}
                  placeholder="Promo code"
                  style={{
                    textTransform: 'uppercase',
                    padding: '6px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--border,rgba(255,255,255,.25))',
                    background: 'transparent',
                    color: 'inherit',
                    maxWidth: 150,
                  }}
                />
                <button
                  type="button"
                  onClick={applyPromo}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: '1px solid var(--neon,#00e0a4)',
                    background: 'transparent',
                    color: 'var(--neon,#00e0a4)',
                    cursor: 'pointer',
                    fontSize: '.8rem',
                  }}
                >
                  Apply
                </button>
                {appliedCode && discount.kind === 'code' && (
                  <span style={{ color: 'var(--neon,#00e0a4)', fontSize: '.8rem' }}>✓ Applied</span>
                )}
                {appliedCode && discount.kind === 'sale' && (
                  <span style={{ color: 'var(--muted,#8a8aa0)', fontSize: '.75rem' }}>
                    Sale price is better — applied
                  </span>
                )}
                {promoError && <span style={{ color: '#ff6b6b', fontSize: '.8rem' }}>{promoError}</span>}
              </div>
            )}
          </div>
        )}

        {/* Message */}
        <div className={styles.formRow}>
          <label htmlFor="mpf-message">
            Message <span className={styles.optional}>(optional)</span>
          </label>
          <textarea
            id="mpf-message"
            placeholder=""
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className={styles.textarea}
          />
        </div>

        <button
          type="button"
          onClick={handleSubmit}
          disabled={submitting}
          className={styles.submitBtn}
        >
          {submitting ? 'Submitting...' : submitLabel}
        </button>
      </div>

      {/* Photo lightbox for package thumbnails */}
      {photoLightboxUrl && (
        <div
          className={styles.photoLightbox}
          onClick={() => setPhotoLightboxUrl(null)}
        >
          <div
            className={styles.photoLightboxInner}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.photoLightboxStage}>
              <div className={styles.photoLightboxMain} style={{ position: 'relative', overflow: 'auto' }}>
                {/* Prev / next arrows (desktop + keyboard ← →). */}
                {photoLightboxUrl.photos.length > 1 && (
                  <>
                    <button
                      type="button"
                      aria-label="Previous photo"
                      onClick={(e) => { e.stopPropagation(); setLbZoom(false); setPhotoLightboxUrl((cur) => cur ? { ...cur, active: (cur.active - 1 + cur.photos.length) % cur.photos.length } : cur); }}
                      style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', zIndex: 3, width: 40, height: 40, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,.55)', color: '#fff', fontSize: '1.4rem', lineHeight: 1, cursor: 'pointer' }}
                    >‹</button>
                    <button
                      type="button"
                      aria-label="Next photo"
                      onClick={(e) => { e.stopPropagation(); setLbZoom(false); setPhotoLightboxUrl((cur) => cur ? { ...cur, active: (cur.active + 1) % cur.photos.length } : cur); }}
                      style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', zIndex: 3, width: 40, height: 40, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,.55)', color: '#fff', fontSize: '1.4rem', lineHeight: 1, cursor: 'pointer' }}
                    >›</button>
                  </>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {isVideoUrl(photoLightboxUrl.photos[photoLightboxUrl.active]) ? (
                <video
                  src={photoLightboxUrl.photos[photoLightboxUrl.active]}
                  controls
                  autoPlay
                  playsInline
                  onClick={(e) => e.stopPropagation()}
                  className={styles.photoLightboxImg}
                />
                ) : (
                <>
                <img
                  src={photoLightboxUrl.photos[photoLightboxUrl.active]}
                  alt="Package preview"
                  className={styles.photoLightboxImg}
                  onClick={(e) => { e.stopPropagation(); setLbZoom((z) => !z); }}
                  title={lbZoom ? 'Click to zoom out' : 'Click to zoom in'}
                  style={{ transform: lbZoom ? 'scale(2)' : 'scale(1)', transformOrigin: 'center', transition: 'transform .18s ease', cursor: lbZoom ? 'zoom-out' : 'zoom-in' }}
                />
                {/* Zoom toggle button. */}
                <button
                  type="button"
                  aria-label={lbZoom ? 'Zoom out' : 'Zoom in'}
                  onClick={(e) => { e.stopPropagation(); setLbZoom((z) => !z); }}
                  style={{ position: 'absolute', right: 8, bottom: 8, zIndex: 3, padding: '.35rem .6rem', borderRadius: 8, border: 'none', background: 'rgba(0,0,0,.6)', color: '#fff', fontSize: '.9rem', cursor: 'pointer' }}
                >{lbZoom ? '−' : '+'}</button>
                </>
                )}
              </div>
              {photoLightboxUrl.photos.length > 1 && (
                <div className={styles.photoLightboxThumbs}>
                  {photoLightboxUrl.photos.map((p, i) => (
                    <button
                      key={i}
                      type="button"
                      className={`${styles.photoLightboxThumb} ${i === photoLightboxUrl.active ? styles.photoLightboxThumbActive : ''}`}
                      onClick={() => setPhotoLightboxUrl((cur) => cur ? { ...cur, active: i } : cur)}
                    >
                      {isVideoUrl(p) ? (
                        <video src={p} muted playsInline preload="metadata" onLoadedMetadata={(e) => { const v = e.currentTarget; try { if (v.currentTime < 0.1) v.currentTime = 0.1; } catch { /* ignore */ } }} />
                      ) : (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img src={p} alt={`Photo ${i + 1}`} />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {photoLightboxUrl.details && (
              <div
                className={styles.photoLightboxDetails}
                // Details come from the DJ's profile editor — trusted source.
                // eslint-disable-next-line react/no-danger
                dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(photoLightboxUrl.details) }}
              />
            )}
            <button
              type="button"
              onClick={() => setPhotoLightboxUrl(null)}
              className={styles.photoLightboxClose}
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Save-for-later prompt — shown when the host closes a form that has
          details typed in. "Save" stashes the draft so clicking the date again
          lands on a pre-filled form; "Discard" wipes it. */}
      {savePromptOpen && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 100000,
            background: 'rgba(0,0,0,.72)', display: 'flex',
            alignItems: 'center', justifyContent: 'center', padding: 20,
          }}
          onClick={() => setSavePromptOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#000', border: '1px solid rgba(255,255,255,.14)',
              borderRadius: 16, maxWidth: 380, width: '100%', padding: '26px 24px',
              boxShadow: '0 24px 60px -20px rgba(0,0,0,.9)',
            }}
          >
            <div style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: '1.5rem', letterSpacing: '.03em', color: '#fff' }}>
              Save your details?
            </div>
            <div style={{ marginTop: 8, fontSize: '.86rem', lineHeight: 1.5, color: 'var(--muted,#8b8da3)' }}>
              Keep what you&apos;ve entered so you can pick up where you left off next time you open this date.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 20 }}>
              <button
                type="button"
                onClick={saveForLater}
                style={{
                  width: '100%', padding: '13px 16px', borderRadius: 10, border: 'none',
                  background: 'var(--neon,#00e0a4)', color: '#04241b', fontWeight: 700,
                  fontSize: '.92rem', cursor: 'pointer',
                }}
              >
                Save for later
              </button>
              <button
                type="button"
                onClick={discardAndClose}
                style={{
                  width: '100%', padding: '13px 16px', borderRadius: 10,
                  border: '1px solid rgba(255,255,255,.2)', background: 'transparent',
                  color: '#fff', fontWeight: 600, fontSize: '.92rem', cursor: 'pointer',
                }}
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => setSavePromptOpen(false)}
                style={{
                  width: '100%', padding: '8px', border: 'none', background: 'transparent',
                  color: 'var(--muted,#8b8da3)', fontSize: '.82rem', cursor: 'pointer',
                }}
              >
                Keep editing
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

// ─────────────────────────────────────────────────────────────────────────
// PackagesSection — handles the placeholder, no-packages-found, and the
// package grid when ready. Pulled out for clarity.
// ─────────────────────────────────────────────────────────────────────────

function PackagesSection({
  formReady,
  eventType,
  categoryPkgs,
  generalPkgs,
  ownList,
  selectedPkgIdx,
  onSelect,
  onPhotoClick,
  startTime,
  endTime,
  depositPct,
  wantsCocktail,
  cocktailStart,
  wantsCeremony,
  dayAdjustPct,
  cur,
}: {
  formReady: boolean;
  eventType: string;
  categoryPkgs: MobilePackage[];
  generalPkgs: MobilePackage[];
  ownList: boolean;
  selectedPkgIdx: number | null;
  onSelect: (idx: number) => void;
  onPhotoClick: (photos: string[], details: string, start?: number) => void;
  startTime: string;
  endTime: string;
  depositPct: number;
  wantsCocktail: boolean;
  cocktailStart: string;
  wantsCeremony: boolean;
  dayAdjustPct: number;
  cur: string;
}) {
  // Filter to packages with a usable title (matches vanilla's `if (!title) return`).
  // Computed before the early returns below so the auto-select effect's hook
  // order stays stable; it's cheap and empty when the form isn't ready.
  const usablePackages = (formReady && eventType)
    ? categoryPkgs
        .map((pkg, idx) => {
          // A pulled-out (independent) event type owns its whole list — it must
          // NOT borrow title/details/photos from the General package at the same
          // index. Only General-sharing types fall back to General.
          const fallback = ownList ? ({} as MobilePackage) : (generalPkgs[idx] || {});
          const title = (pkg.title?.trim()) || (fallback.title?.trim());
          if (!pkg || !title) return null;
          return {
            idx,
            pkg,
            fallback,
            title,
            details: pkg.details ?? fallback.details,
            photo: pkg.photo ?? fallback.photo,
            // Extra photos are specific to THIS package — they must not inherit
            // from the general-category package at the same index (doing so made
            // slots 2-4 appear shared across packages in a group). Main photo can
            // still inherit; extras come only from this package's own `photos`.
            photos: Array.from(new Set([
              (pkg.photo ?? fallback.photo),
              ...(((pkg as { photos?: string[] }).photos) ?? []),
            ].filter((u): u is string => !!u))),
          };
        })
        .filter((p): p is NonNullable<typeof p> => p != null)
    : [];

  // Quote-only collapse — when EVERY package for this event type is an
  // untouched placeholder (a default "Package N" name, no details, no photos,
  // and no computable price), the DJ added the event type but never set it up.
  // Rather than show bare "Package 1" cards, present a single, clean
  // "Request a Quote" card.
  const isPlaceholderTitle = (t: string) => /^package\s*\d+$/i.test((t || '').trim());
  const quoteOnly = usablePackages.length > 0 && usablePackages.every(({ pkg, title, details, photos }) => {
    if (!isPlaceholderTitle(title)) return false;
    if (details && String(details).trim()) return false;
    if (photos && photos.length) return false;
    if (pkg.reqAll) return true;
    const pr = applyDayPriceAdjust(
      calcPrice(pkg, startTime, endTime, depositPct, wantsCocktail, cocktailStart, wantsCeremony),
      dayAdjustPct,
    );
    return !pr || pr.isQuote || pr.price == null;
  });
  const quoteIdx = quoteOnly ? usablePackages[0].idx : null;

  // When the only option is a quote (specialty / unpriced type), auto-select it
  // so the host doesn't have to tap the single card themselves.
  useEffect(() => {
    if (quoteIdx != null && selectedPkgIdx !== quoteIdx) onSelect(quoteIdx);
    // onSelect is a fresh arrow each render; the guard above makes the effect
    // idempotent, so it never loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteIdx, selectedPkgIdx]);

  if (!formReady) {
    return (
      <div className={styles.packagesPlaceholder}>
        Available packages will appear once we have all the information about your event.
      </div>
    );
  }
  if (!eventType) {
    return null;
  }

  if (usablePackages.length === 0) {
    return (
      <div className={styles.noPackagesMsg}>
        No packages available for this event type. Message the DJ to discuss your event.
      </div>
    );
  }

  if (quoteOnly) {
    const qi = usablePackages[0].idx;
    const isSelected = selectedPkgIdx === qi;
    return (
      <>
        <div className={styles.packagesLabel}>Request a Quote</div>
        <div className={styles.packagesGrid}>
          <div
            className={`${styles.packageCard} ${isSelected ? styles.packageCardSelected : ''}`}
            onClick={() => onSelect(qi)}
            role="button"
          >
            {isSelected && (
              <div className={styles.packageCheck}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#050507" strokeWidth="3.5">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </div>
            )}
            <div className={`${styles.packageHead} ${styles.packageHeadHasBody}`}>
              <div className={styles.packageTitle}>Request a Quote</div>
              <div className={styles.packagePriceWrap}>
                <div className={styles.packagePriceQuote}>Price on request</div>
              </div>
            </div>
            <div className={styles.packageBody}>
              <div className={styles.packageDetails}>
                Add your event details to the message box below and the DJ will reply with a custom quote.
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className={styles.packagesLabel}>Select a Package</div>
      <div className={styles.packagesGrid}>
        {usablePackages.map(({ idx, pkg, title, details, photos }) => {
          const isSelected = selectedPkgIdx === idx;

          // Price preview on the card head. Dynamic: reflects the actual
          // selected event duration using the same tier logic as the
          // Estimated Price (calcPrice picks 4/5/6hr rate + overtime). Before
          // start/end times are chosen, calcPrice falls back to the base rate.
          let priceEl: React.ReactNode = null;
          if (pkg.reqAll) {
            priceEl = <div className={styles.packagePriceQuote}>Price on request</div>;
          } else {
            const cardPrice = applyDayPriceAdjust(
              calcPrice(pkg, startTime, endTime, depositPct, wantsCocktail, cocktailStart, wantsCeremony),
              dayAdjustPct,
            )!;
            if (cardPrice.isQuote || cardPrice.price == null) {
              // No computable price (quote-only package, or no tiers set) —
              // always show "Price on request" in the banner where the price
              // would go, rather than leaving it blank.
              priceEl = <div className={styles.packagePriceQuote}>Price on request</div>;
            } else {
              priceEl = (
                <div className={styles.packagePrice}>
                  {cur}{cardPrice.price.toLocaleString()}
                </div>
              );
            }
          }

          const hasBody = !!(details || (photos && photos.length));

          return (
            <div
              key={idx}
              className={`${styles.packageCard} ${isSelected ? styles.packageCardSelected : ''}`}
              onClick={() => onSelect(idx)}
              role="button"
            >
              {isSelected && (
                <div className={styles.packageCheck}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#050507" strokeWidth="3.5">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </div>
              )}

              <div
                className={`${styles.packageHead} ${hasBody ? styles.packageHeadHasBody : ''}`}
              >
                <div className={styles.packageTitle}>{title}</div>
                {priceEl && (
                  <div className={styles.packagePriceWrap}>{priceEl}</div>
                )}
              </div>

              {hasBody && (
                <div
                  className={`${styles.packageBody} ${isSelected ? styles.packageBodySelected : ''}`}
                >
                  <div className={styles.packageDetails}>
                    {details ? (
                      // Vanilla preserves the DJ's chosen formatting (bullets,
                      // numbered list, gdj-check-list). Details come from the
                      // DJ's profile editor — trusted source. Render as HTML.
                      // eslint-disable-next-line react/no-danger
                      <div dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(details) }} />
                    ) : (
                      <div className={styles.packageDetailsEmpty}>
                        Details available on request
                      </div>
                    )}
                  </div>
                  {photos && photos.length > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {photos.map((p, pi) => {
                        const thumbStyle: React.CSSProperties = { width: 54, height: 54, objectFit: 'cover', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border, rgba(255,255,255,.18))' };
                        if (isVideoUrl(p)) {
                          return (
                            <span
                              key={pi}
                              onClick={(e) => { e.stopPropagation(); onPhotoClick(photos, details || '', pi); }}
                              style={{ position: 'relative', display: 'inline-flex', cursor: 'pointer' }}
                            >
                              <video src={p} muted playsInline preload="metadata" style={thumbStyle} onLoadedMetadata={(e) => { const v = e.currentTarget; try { if (v.currentTime < 0.1) v.currentTime = 0.1; } catch { /* ignore */ } }} />
                              <span aria-hidden style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                                <span style={{ width: 20, height: 20, borderRadius: '50%', background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                  <svg width="10" height="10" viewBox="0 0 24 24" fill="#fff"><polygon points="6 4 20 12 6 20" /></svg>
                                </span>
                              </span>
                            </span>
                          );
                        }
                        return (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            key={pi}
                            src={p}
                            alt=""
                            onClick={(e) => { e.stopPropagation(); onPhotoClick(photos, details || '', pi); }}
                            style={thumbStyle}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {isSelected && !hasBody && <div style={{ height: '2rem' }} />}
            </div>
          );
        })}
      </div>
    </>
  );
}

// FieldCheck — wraps a form control and shows a green ✓ at its right edge
// once `valid` is true. The wrapper is position:relative so the check can
// be absolutely positioned; the control inside keeps extra right-padding
// (via the .hasCheck class) so long text never runs under the mark.
function FieldCheck({
  valid,
  children,
}: {
  valid: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={styles.fieldCheckWrap}>
      {children}
      {valid && (
        <span className={styles.fieldCheckMark} aria-hidden="true">✓</span>
      )}
    </div>
  );
}
