// Location landing page at /djs/<city-state>, e.g. /djs/miami-fl.
//
// These pages are the strongest lever for ranking on a city search ("DJs in
// Miami") because the city is in the URL, the <title>, the heading, and the
// JSON-LD — a single DJ profile competes poorly for that generic term, a page
// built around the city competes well.
//
// It reuses the existing directory UI (HomeClient), pre-filtered to the DJs
// whose registered city/state matches the slug. Only cities that actually have
// a public DJ get a page (others 404), so there are no thin/empty pages. The
// sitemap lists exactly these city slugs.

import { cache } from 'react';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { createClient } from '@/lib/supabase/server';
import HomeClient, { type HomeDj } from '../../HomeClient';
import JsonLd from '@/components/JsonLd';
import { SITE_URL, locationLabel, locationSlug } from '@/lib/seo';

export const revalidate = 600; // 10 min

interface PageProps {
  params: Promise<{ location: string }>;
}

// Fetch all public DJs once (deduped across generateMetadata + the page within
// one request), then keep only those whose city/state slug matches the param.
const getCityDjs = cache(async (location: string) => {
  const supabase = await createClient();
  const { data } = await supabase
    .from('users')
    .select(`
      id, name, slug, dj_type,
      city, state, country, zip,
      home_lat, home_lon,
      avatar_url, banner_url, rate, travel_distance,
      booking_settings, profile_private
    `)
    .eq('role', 'dj')
    .not('slug', 'is', null)
    .or('profile_private.is.null,profile_private.eq.false')
    .or('disabled.is.null,disabled.eq.false')
    .order('created_at', { ascending: false })
    .returns<HomeDj[]>();

  const rows = (data || []) as HomeDj[];
  const want = location.toLowerCase();
  const djs = rows.filter(
    (d) => locationSlug(d.city, d.state) === want,
  );
  const first = djs[0];
  const label = first ? locationLabel(first.city, first.state, first.country) : '';
  return { djs, label };
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { location } = await params;
  const { djs, label } = await getCityDjs(location);
  if (!djs.length || !label) {
    return { title: { absolute: 'Global DJ Connect' } };
  }
  const title = `DJs in ${label} — Book a DJ`;
  const count = djs.length;
  const description = `Find and book ${count === 1 ? 'a DJ' : `${count} DJs`} in ${label}. Browse profiles, compare packages, request a quote, and pay — all on Global DJ Connect.`;
  return {
    title,
    description,
    alternates: { canonical: `/djs/${location}` },
    openGraph: { title: `DJs in ${label} — Book a DJ`, description, type: 'website' },
  };
}

export default async function LocationDjsPage({ params }: PageProps) {
  const { location } = await params;
  const { djs, label } = await getCityDjs(location);

  // No public DJ for this city → 404 rather than an empty, thin page.
  if (!djs.length || !label) notFound();

  // ItemList structured data so Google/LLMs can read the ranked list of DJs
  // serving this city.
  const itemListLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: `DJs in ${label}`,
    url: `${SITE_URL}/djs/${location}`,
    numberOfItems: djs.length,
    itemListElement: djs.slice(0, 50).map((d, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: `${SITE_URL}/${d.slug}`,
      name: d.name || 'DJ',
    })),
  };

  return (
    <>
      <JsonLd data={itemListLd} />
      <HomeClient initialDjs={djs} />
    </>
  );
}
