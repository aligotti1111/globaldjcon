// DJ Profile page at /[slug]
//
// SERVER COMPONENT: fetches profile data on the server, then hands off to
// ProfileView (Client Component) for interactive parts (tabs, lightbox).
//
// Vanilla parity:
//   - Slug match → render DJ
//   - UUID slug → look up by id (legacy /uuid links still work)
//   - Venue role → "Venue profiles coming soon" placeholder
//   - Host role → 404 (hosts don't have public profiles)
//   - Private profile + not the owner → "Private Profile" block
//   - Anything else → "DJ Not Found" page with link back to directory
//
// What this DOES NOT include yet (deferred to later sessions):
//   - Booking calendar (Session 4)
//   - Booking request form / Message Me modal (Session 5)
//   - Owner-mode editing (Session 6)
//   - Mobile DJ vs Club DJ specialized layouts (Session 2)
//   - SEO metadata via generateMetadata (Session 6)
// Everything that IS here matches vanilla 1:1 in markup, styling, and behavior.

import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { preload } from 'react-dom';
import { optimizedImageUrl } from '@/lib/img';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import ProfileView, { type DjProfileData } from './ProfileView';
import styles from './profile.module.css';
import type { Metadata } from 'next';
import { canBook, canUsePro, effectiveTier, type AccessFields } from '@/lib/access';
import { BOT_MIN_TIER } from '@/lib/bookingBot';
import { getActingContext, canEditProfile as roleCanEditProfile } from '@/lib/acting';
import JsonLd from '@/components/JsonLd';
import { SITE_URL, locationLabel, djKindLabel } from '@/lib/seo';

// Render fresh on every request. The DJ's booking_settings (deposit %,
// per-day limits, calendar, packages) can change at any time, and a
// booker must always see the current values — a statically cached page
// would let them submit a request against a stale deposit % or an
// out-of-date calendar.
export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ slug: string }>;
}

// Vanilla regex for "is this a UUID slug" — used for legacy direct-id links
const UUID_REGEX = /^[0-9a-f-]{36}$/;

// Single source of truth for the profile row. React's cache() dedupes this
// across generateMetadata() and the page component WITHIN the same request,
// so a profile visit now hits the users table ONCE instead of twice (the
// metadata lookup and the page body used to run as two separate round-trips).
const getProfileRow = cache(async (slug: string) => {
  const supabase = await createClient();
  const isUUID = UUID_REGEX.test(slug);
  const builder = isUUID
    ? supabase.from('users').select('*').eq('id', slug)
    : supabase.from('users').select('*').eq('slug', slug);
  return builder.maybeSingle<DjProfileData>();
});

// Vanilla effective-slug fallback: if a row's slug column is null, derive one
// from the name (lowercase, alpha-numeric + dashes). Matches dj-profile.html
// line 429 verbatim.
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

// Strip HTML tags from a bio for use in a plain-text meta description.
function stripHtml(s: string | null | undefined): string {
  if (!s) return '';
  return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

// generateMetadata runs on the server before render and supplies the
// Open Graph + Twitter Card tags that messaging apps, social networks, and
// search engines read to build a link preview. The DJ's profile image
// (avatar) is set as the preview thumbnail so shared profile links show
// their photo. Falls back to the banner image, then to no image.
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  // Shares the one cached row with the page component below (no second query).
  const { data } = await getProfileRow(slug);

  // No profile, not a DJ, or private → generic metadata, no image leak.
  if (!data || data.role !== 'dj' || data.profile_private) {
    return {
      title: { absolute: 'Global DJ Connect' },
      description: 'Connecting party hosts and venues to premium DJs.',
    };
  }

  const djName = data.name || 'DJ';
  const kind = djKindLabel(data.dj_type);
  const loc = locationLabel(
    (data as { city?: string | null }).city,
    (data as { state?: string | null }).state,
    (data as { country?: string | null }).country,
  );
  // Location in the title is the single biggest lever for ranking a DJ on
  // "<service> in <city>" searches. The brand is appended by the root
  // title.template, so we don't repeat it here.
  const title = loc
    ? `${djName} — ${kind} in ${loc}`
    : `${djName} — ${kind}`;
  const bioText = stripHtml(data.bio).slice(0, 180);
  const description =
    (bioText ? `${bioText} ` : '') +
    `Book ${djName}, a ${kind}${loc ? ` based in ${loc}` : ''}, on Global DJ Connect.`;

  // NOTE: the preview image itself is produced by opengraph-image.tsx in this
  // same folder (banner if set, otherwise the avatar centered on black).
  // Next wires the og:image / twitter:image tags from that file automatically,
  // so we only set title/description/card here.
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: 'profile',
      siteName: 'Global DJ Connect',
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
    },
  };
}

export default async function DjProfilePage({ params }: PageProps) {
  const { slug } = await params;
  const supabase = await createClient();

  // ── Step 1: try slug → users.slug match for a DJ ─────────────────────
  // The vanilla code does a venue-check first then queries .role='dj'. We
  // do a single lookup by slug WITHOUT the role filter so we can branch on
  // role afterward. This reuses the SAME cached row generateMetadata() read,
  // so the users table is hit once per request, not twice.
  const { data: profile, error } = await getProfileRow(slug);

  if (error) {
    // Real query error — log it but show the same not-found UX
    console.error('[dj-profile] Supabase query error:', error);
  }

  // ── Step 2: not found at all → vanilla "DJ Not Found" page ──────────
  if (!profile) {
    return (
      <div className={styles.statusWrap}>
        <div className={styles.statusBox}>
          <h2>DJ Not Found</h2>
          <p>This profile doesn&apos;t exist or has been removed.</p>
          <Link
            href="/"
            style={{
              display: 'inline-block',
              marginTop: '1.5rem',
              color: 'var(--neon)',
              fontFamily: "'Space Mono',monospace",
              fontSize: '.72rem',
              letterSpacing: '.08em',
              textTransform: 'uppercase',
            }}
          >
            ← Back to Directory
          </Link>
        </div>
      </div>
    );
  }

  // ── Step 3: role-based routing ──────────────────────────────────────
  // Venue → placeholder until we port the venue-profile page
  if (profile.role === 'venue') {
    return (
      <div className={styles.statusWrap}>
        <div className={styles.statusBox}>
          <h2>{profile.name || 'Venue'}</h2>
          <p>Venue profile pages are coming soon.</p>
          <Link
            href="/"
            style={{
              display: 'inline-block',
              marginTop: '1.5rem',
              color: 'var(--neon)',
              fontFamily: "'Space Mono',monospace",
              fontSize: '.72rem',
              letterSpacing: '.08em',
              textTransform: 'uppercase',
            }}
          >
            ← Back to Directory
          </Link>
        </div>
      </div>
    );
  }

  // Host → no public profile, real 404
  if (profile.role !== 'dj') {
    notFound();
  }

  // Admin-disabled account → not publicly reachable, with a clear message
  // rather than a bare 404.
  if ((profile as { disabled?: boolean | null }).disabled) {
    return (
      <div className={styles.statusWrap}>
        <div className={styles.statusBox}>
          <h2>Profile not available</h2>
          <p>This profile is no longer active.</p>
          <Link
            href="/djs"
            style={{
              display: 'inline-block',
              marginTop: '1.5rem',
              color: 'var(--neon)',
              fontFamily: "'Space Mono',monospace",
              fontSize: '.72rem',
              letterSpacing: '.08em',
              textTransform: 'uppercase',
            }}
          >
            ← Back to Directory
          </Link>
        </div>
      </div>
    );
  }

  // ── Step 4: privacy check ───────────────────────────────────────────
  // Determine if the viewer IS the profile owner. Only the owner can view
  // a private profile; everyone else gets a block message.
  const { data: { user: authUser } } = await supabase.auth.getUser();
  const isOwnProfile = !!authUser && authUser.id === profile.id;
  const isLoggedIn = !!authUser;

  // Team members with a profile-editing seat can edit this DJ's profile (all
  // tabs except Booking). Resolve the acting context: an active member of THIS
  // owner whose role grants profile editing gets canEditProfile.
  let canEditProfile = false;
  if (authUser && !isOwnProfile) {
    try {
      const acting = await getActingContext(authUser.id);
      canEditProfile = acting.isMember && acting.djId === profile.id && roleCanEditProfile(acting.role);
    } catch { /* fall back to no access */ }
  }

  // Owner OR a permitted team member may view a private profile.
  if (profile.profile_private && !isOwnProfile && !canEditProfile) {
    return (
      <div className={styles.statusWrap}>
        <div className={styles.statusBox}>
          <h2>Private Profile</h2>
          <p>This DJ has chosen to keep their profile private.</p>
          <Link
            href="/"
            style={{
              display: 'inline-block',
              marginTop: '1.5rem',
              color: 'var(--neon)',
              fontFamily: "'Space Mono',monospace",
              fontSize: '.72rem',
              letterSpacing: '.08em',
              textTransform: 'uppercase',
            }}
          >
            ← Back to Directory
          </Link>
        </div>
      </div>
    );
  }

  // ── Step 5: render the profile ──────────────────────────────────────
  // Effective slug = the column value if set, otherwise derived from name.
  // Used by claim links + share-URL copy.
  const effectiveSlug = profile.slug || deriveSlugFromName(profile.name);

  // Booking access gate (paywall). The Book button / booking tab only goes
  // live when the DJ has an active subscription or comp (Tier 1+). This is
  // ADDITIVE to the existing completeness + enabled checks inside ProfileView
  // — both must be satisfied. Sub/comp columns come from the select('*') above.
  const hasBookingAccess = canBook(profile as unknown as AccessFields);

  // Phone paywall. A free DJ can still enter their number, but it only shows to
  // visitors once they're on a paid (or comped) plan — same Pro gate as the
  // rest of the pro suite. Computed here so no subscription columns leak to the
  // client beyond this single boolean.
  const ownerIsPro = canUsePro(profile as unknown as AccessFields);

  // Booker-facing AI assistant on the profile — Premium Pro and up, DJ's own
  // on/off switch, and only for mobile/club DJs (the two booking flows the bot
  // quotes ranges for). One boolean to the client; no subscription columns leak.
  const botEnabled =
    profile.role === 'dj' &&
    (profile.dj_type === 'mobile' || profile.dj_type === 'club') &&
    effectiveTier(profile as unknown as AccessFields) >= BOT_MIN_TIER &&
    (profile as unknown as { booking_bot_enabled?: boolean }).booking_bot_enabled === true;

  // Preload the banner as a high-priority image as the HTML streams. The banner
  // is a CSS background-image, which the browser can't discover until stylesheets
  // parse — so on mobile it fetched late and popped in. This tells the browser to
  // start fetching it right away, hoisted into <head> by Next.
  if (profile.banner_url) {
    // Preload the OPTIMIZED url (same one the banner background uses), so the
    // browser fetches the small resized/WebP version, not the raw upload.
    preload(optimizedImageUrl(profile.banner_url), { as: 'image', fetchPriority: 'high' });
  }

  // Structured data (schema.org) describing this DJ as a local service
  // provider. Only emitted for a public DJ profile — never for a private one or
  // a non-DJ. This is what lets Google/LLMs associate the DJ with their city and
  // surface them for "<service> in <city>" queries and rich results.
  const djLd = profile.role === 'dj' && !profile.profile_private
    ? buildDjJsonLd(profile, effectiveSlug)
    : null;

  return (
    <>
      {djLd && <JsonLd data={djLd} />}
      <ProfileView
        data={profile}
        effectiveSlug={effectiveSlug}
        isLoggedIn={isLoggedIn}
        isOwnProfile={isOwnProfile}
        canEditProfile={canEditProfile}
        hasBookingAccess={hasBookingAccess}
        ownerIsPro={ownerIsPro}
        botEnabled={botEnabled}
      />
    </>
  );
}

// Build the JSON-LD object for a public DJ profile. Uses schema.org types that
// Google treats as a bookable local service: "MusicGroup" for the act + an
// areaServed/address so it's tied to the DJ's city and travel radius.
function buildDjJsonLd(p: DjProfileData, slug: string): Record<string, unknown> {
  const city = (p as { city?: string | null }).city?.trim() || undefined;
  const state = (p as { state?: string | null }).state?.trim() || undefined;
  const country = (p as { country?: string | null }).country?.trim() || undefined;
  const rate = (p as { rate?: number | null }).rate;
  const url = `${SITE_URL}/${slug}`;
  const img = p.avatar_url || p.banner_url || undefined;

  const ld: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': ['MusicGroup', 'LocalBusiness'],
    name: p.name || 'DJ',
    url,
    '@id': url,
    description: stripHtml(p.bio).slice(0, 300) || `${djKindLabel(p.dj_type)} on Global DJ Connect.`,
    genre: 'DJ',
    knowsAbout: ['DJ services', 'event DJ', 'wedding DJ', 'party DJ', 'club DJ'],
  };
  if (img) ld.image = img;
  if (city || state || country) {
    ld.address = {
      '@type': 'PostalAddress',
      ...(city ? { addressLocality: city } : {}),
      ...(state ? { addressRegion: state } : {}),
      ...(country ? { addressCountry: country } : {}),
    };
    const area = locationLabel(city, state, country);
    if (area) ld.areaServed = area;
  }
  const lat = (p as { home_lat?: number | null }).home_lat;
  const lon = (p as { home_lon?: number | null }).home_lon;
  if (typeof lat === 'number' && typeof lon === 'number') {
    ld.geo = { '@type': 'GeoCoordinates', latitude: lat, longitude: lon };
  }
  if (typeof rate === 'number' && rate > 0) {
    ld.priceRange = `From $${rate}`;
    ld.makesOffer = {
      '@type': 'Offer',
      priceCurrency: 'USD',
      price: rate,
      itemOffered: { '@type': 'Service', name: 'DJ services' },
    };
  }
  return ld;
}
