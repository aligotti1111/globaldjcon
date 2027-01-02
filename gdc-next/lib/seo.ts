// lib/seo.ts — shared helpers for local SEO (location labels, slugs) and the
// canonical site URL. Used by DJ profile metadata + JSON-LD, the /djs/<city>
// location landing pages, and the sitemap.

export const SITE_URL =
  (process.env.NEXT_PUBLIC_SITE_URL || 'https://globaldjconnect.com').replace(/\/$/, '');

// "Miami, FL" from the DJ's stored location, falling back to country when no
// city/state. Empty string when we have nothing — callers treat that as "no
// location to advertise".
export function locationLabel(
  city?: string | null,
  state?: string | null,
  country?: string | null,
): string {
  const parts = [city, state].map((p) => (p || '').trim()).filter(Boolean);
  if (parts.length) return parts.join(', ');
  return (country || '').trim();
}

// URL-safe slug for one part of a location, e.g. "St. Louis" → "st-louis".
function slugifyPart(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// The slug that identifies a city landing page, e.g. city "Miami" + state "FL"
// → "miami-fl". Returns '' when there isn't enough to build one. We match on
// this computed slug rather than parsing it back apart, so multi-word cities
// like "New York" are never mis-split.
export function locationSlug(city?: string | null, state?: string | null): string {
  const c = (city || '').trim() ? slugifyPart(city as string) : '';
  const st = (state || '').trim() ? slugifyPart(state as string) : '';
  if (c && st) return `${c}-${st}`;
  return c || st || '';
}

// Human label for the kind of DJ, used in titles/descriptions.
export function djKindLabel(djType?: string | null): string {
  return djType === 'club' ? 'Club & Bar DJ' : 'Mobile & Event DJ';
}
