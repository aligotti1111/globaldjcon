// /planner/[id]/print — the CLIENT's downloadable Planner & Playlist.
//
// NO LOGIN. Keyed on the planner's capability url — the same unguessable id as
// /planner/[id], read with the admin client because there is no session. This
// is what the "Download PDF" button on the planner page opens (with ?download=1
// so it downloads on open). It renders the SAME PlannerSheetView the DJ's
// /sheet page does, so the client's copy and the DJ's copy are identical.
//
// It only ever READS. Opening this link is not evidence of anything — same as
// opening the planner form itself.

import { notFound } from 'next/navigation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { visibleFields, type PlannerField, type PlannerResponses } from '@/lib/planner';
import { MOB_EVENT_TYPE_LABELS } from '@/app/(main)/[slug]/mobileBookingForm';
import PlannerSheetView, { type SheetBooking } from '@/app/sheet/[bookingId]/PlannerSheetView';

// Same legacy time fields the other planner surfaces filter out.
const LEGACY_TIME_FIELD_IDS = new Set(['music_start', 'music_end', 'w_cocktail_start']);

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The browser uses the document <title> as the suggested filename when this page
// is printed/saved as a PDF (the "Download PDF" button opens it with ?download=1).
// Build it from the event type + date so a saved file reads
// "Planner_Birthday-Party_2026-11-26" instead of a generic site title.
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const fallback = { title: 'Planner & Playlist — Global DJ Connect', robots: { index: false, follow: false } };
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fallback;
  try {
    // Cast to the untyped client — the generated Supabase types trip the query
    // builder here (same pattern the page body uses below).
    const db = createAdminClient() as unknown as SupabaseClient;
    const { data: p } = await db.from('booking_planners').select('booking_id').eq('id', id).maybeSingle();
    const bookingId = (p as { booking_id?: string } | null)?.booking_id;
    if (!bookingId) return fallback;
    const { data: b } = await db.from('bookings').select('event_type, event_date').eq('id', bookingId).maybeSingle();
    const bb = b as { event_type?: string | null; event_date?: string | null } | null;
    const label = (bb?.event_type && MOB_EVENT_TYPE_LABELS[bb.event_type]) || bb?.event_type || '';
    const slug = (s: string) => String(s || '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    // Date with the month spelled out, e.g. "Nov-26-2026" (noon-anchored so it
    // never shifts a day across timezones).
    const dateSlug = (() => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(bb?.event_date || '');
      if (!m) return '';
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).replace(/[^a-zA-Z0-9]+/g, '-');
    })();
    const title = ['Planner', slug(label), dateSlug].filter(Boolean).join('_');
    return { title: title || fallback.title, robots: { index: false, follow: false } };
  } catch {
    return fallback;
  }
}

export default async function PlannerPrintPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const admin = createAdminClient();
  const db = admin as unknown as SupabaseClient;

  const { data: pData } = await db
    .from('booking_planners')
    .select('id, booking_id, dj_id, fields, responses, status, submitted_at, logo_hidden')
    .eq('id', id)
    .maybeSingle();
  const planner = pData as unknown as {
    id: string;
    booking_id: string;
    dj_id: string;
    fields: PlannerField[] | null;
    responses: PlannerResponses | null;
    status: string;
    submitted_at: string | null;
    logo_hidden: boolean | null;
  } | null;
  if (!planner) notFound();

  // The DJ's business logo (users.contract_logo_url) — printed at the top, unless
  // the DJ hid it on THIS client's planner.
  const { data: logoData } = await admin
    .from('users')
    .select('contract_logo_url, planner_theme')
    .eq('id', planner.dj_id)
    .maybeSingle();
  const logoRow = logoData as unknown as { contract_logo_url?: string | null; planner_theme?: string | null } | null;
  const logoUrl = planner.logo_hidden ? null : logoRow?.contract_logo_url || null;
  // DJ's planner background isn't white (a dark theme) → their logo is likely
  // light, so shade the download masthead grey to keep it visible on white paper.
  const logoOnPlate = logoRow?.planner_theme === 'dark';

  const { data: bData } = await admin
    .from('bookings')
    .select('event_type, event_details, event_date, start_time, end_time, venue_name, venue_address, guest_count, phone, cocktail_needed, cocktail_start_time, ceremony_needed, ceremony_start_time, ceremony_same_room, requester_name')
    .eq('id', planner.booking_id)
    .maybeSingle();
  const b = bData as unknown as SheetBooking | null;

  const fields = visibleFields(planner.fields ?? []).filter((f) => !LEGACY_TIME_FIELD_IDS.has(f.id));

  return (
    <PlannerSheetView
      b={b}
      fields={fields}
      responses={planner.responses ?? {}}
      status={planner.status}
      submittedAt={planner.submitted_at}
      plannerExists
      logoUrl={logoUrl}
      logoOnPlate={logoOnPlate}
      paper
    />
  );
}
