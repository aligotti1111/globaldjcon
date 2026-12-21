'use server';

// Admin "All Bookings" server actions. Every export calls requireAdmin() first,
// then uses the service-role client to read across ALL DJs (bypassing RLS).
//
//   searchAdminBookings(query) — list/search bookings by DJ name/email or host
//     name/email (empty query → most recent bookings).
//   getAdminBookingDetail(id)  — one booking + DJ/host info + a read-only pipeline
//     and the field values the admin edit modal needs.
//   updateWeddingExtras(id, …) — admin-only edit of a wedding's ceremony &
//     cocktail-hour fields. Does NOT touch the locked price/total.
//
// Editing itself is NOT done here — the admin UI posts to /api/bookings/edit with
// { admin:true }, which applies changes immediately and emails NO ONE.

import { requireAdmin } from '@/lib/supabase/admin-auth';
import { createAdminClient, resolveUserEmail } from '@/lib/supabase/admin';
import { Resend } from 'resend';
import { FROM } from '@/lib/emails/constants';
import { emailTemplate } from '@/lib/emails/layout';
import { canUsePro } from '@/lib/access';
import { parseBookingSettings } from '@/app/(main)/[slug]/bookingSettings';
import { plannerProgress } from '@/lib/planner';
import type { BookingPayment, BookingPlannerSummary } from '@/app/(main)/upcoming-bookings/page';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface AdminBookingRow {
  id: string;
  djId: string | null;
  djName: string;
  djEmail: string;
  djSlug: string | null;
  hostName: string;
  hostEmail: string;
  eventType: string | null;
  eventDate: string | null;
  startTime: string | null;
  endTime: string | null;
  venueName: string | null;
  // Club/bar bookings carry a venue_type ('bar' | 'club' | 'other'); used by the
  // admin list's Club/Bar sub-filter. Null/absent on mobile bookings.
  venueType: string | null;
  packageTitle: string | null;
  bookingType: 'club' | 'mobile' | null;
  // True when the DJ added this booking by hand (not a host-submitted request).
  isManual: boolean;
  status: string | null;
  contractStatus: string | null;
  createdAt: string | null;
}

export interface AdminBookingDetail extends AdminBookingRow {
  guestCount: string;
  roomDetails: string | null;
  venueAddress: string | null;
  packageDetails: string | null;
  hasHostAccount: boolean; // requester_id present → host email is their login
  djType: 'club' | 'mobile';
  // Everything the DJ's own pipeline builder (buildBookingSteps) needs. The
  // steps themselves are built CLIENT-SIDE (they carry action handlers that
  // can't cross the server boundary), so the admin view renders the exact same
  // pipeline the DJ sees — read-only.
  rawBooking: Record<string, unknown>;
  payments: BookingPayment[];
  planner: BookingPlannerSummary | null;
  flags: { canPro: boolean; riderEnabled: boolean; guestlistEnabled: boolean; needsContract: boolean; taxPct: number };
  // Field values keyed exactly as the edit modal expects (EDIT_FIELDS keys + __id).
  editValues: Record<string, string>;
}

// Build a PostgREST ilike value: a double-quoted string (so commas/parens in a
// name don't split the .or() filter list) with the SQL LIKE wildcards escaped.
function likeValue(q: string): string {
  const sql = q.replace(/[\\%_]/g, (c) => `\\${c}`); // escape LIKE wildcards
  return `"%${sql.replace(/[\\"]/g, (c) => `\\${c}`)}%"`; // quote + escape quotes
}

function toRow(
  b: Record<string, unknown>,
  dj: { name: string | null; email: string | null; slug: string | null } | undefined,
): AdminBookingRow {
  const bt = b.booking_type === 'club' ? 'club' : b.booking_type === 'mobile' ? 'mobile' : null;
  return {
    id: String(b.id),
    djId: (b.dj_id as string) ?? null,
    djName: dj?.name || '—',
    djEmail: dj?.email || '—',
    djSlug: dj?.slug ?? null,
    hostName: (b.requester_name as string) || '—',
    hostEmail: (b.host_email as string) || '—',
    eventType: (b.event_type as string) ?? null,
    eventDate: (b.event_date as string) ?? null,
    // Display start = the EARLIEST of reception / ceremony / cocktail (a wedding
    // with a cocktail hour at 2pm "starts" at 2pm even if the reception is 3pm).
    // With no ceremony/cocktail it falls back to the regular booking start_time.
    startTime: (() => {
      const times: string[] = [];
      if (b.start_time) times.push(String(b.start_time));
      if (b.ceremony_needed === true && b.ceremony_start_time) times.push(String(b.ceremony_start_time));
      if (b.cocktail_needed === true && b.cocktail_start_time) times.push(String(b.cocktail_start_time));
      return times.length ? times.sort()[0] : null; // HH:MM[:SS] sorts lexically
    })(),
    endTime: (b.end_time as string) ?? null,
    venueName: (b.venue_name as string) ?? null,
    venueType: (b.venue_type as string) ?? null,
    packageTitle: (b.package_title as string) ?? null,
    bookingType: bt,
    isManual: b.is_manual === true,
    status: (b.status as string) ?? null,
    contractStatus: (b.contract_status as string) ?? null,
    createdAt: (b.created_at as string) ?? null,
  };
}

const LIST_COLS =
  'id, dj_id, requester_id, requester_name, host_email, event_type, event_date, start_time, end_time, ceremony_needed, ceremony_start_time, cocktail_needed, cocktail_start_time, venue_name, venue_type, package_title, booking_type, is_manual, status, contract_status, created_at';

// Filters + pagination the admin booking list accepts. All optional. Filtering
// and paging happen IN THE QUERY (server-side), so the result is unlimited and
// stable — nothing is capped or dropped client-side.
export interface AdminBookingSearch {
  query?: string;
  page?: number;                          // 0-based page index
  pageSize?: number;                      // default 50
  djType?: 'all' | 'mobile' | 'club';
  // mobile only: the list of raw event_type values to match (one "Wedding"
  // bucket can map to several stored spellings — "Wedding", "weddings", …).
  eventTypes?: string[];
  venueBucket?: 'all' | 'club' | 'bar' | 'other'; // club only
  when?: 'all' | 'upcoming' | 'past';
  // A specific event date (YYYY-MM-DD). When set, only bookings ON that date.
  // Works alongside the search term and every other filter.
  on?: string;
  // Result order. 'recent' = newest-created first (default, stable). 'date_asc'
  // / 'date_desc' sort by the EVENT date so the admin can scan chronologically
  // while still searching/filtering.
  sort?: 'recent' | 'date_asc' | 'date_desc';
  // Booking status bucket:
  //   confirmed   → status = 'approved' (a live, accepted booking)
  //   cancelled   → status = 'cancelled'
  //   unconfirmed → everything else (pending request, denied, …)
  status?: 'all' | 'confirmed' | 'unconfirmed' | 'cancelled';
}

export interface AdminBookingPage {
  rows: AdminBookingRow[];
  total: number;      // total matching the filters, across all pages
  page: number;       // 0-based page returned
  pageSize: number;
}

export async function searchAdminBookings(args: AdminBookingSearch = {}): Promise<AdminBookingPage> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;
  const q = (args.query || '').trim();
  const pageSize = Math.max(1, Math.min(200, args.pageSize ?? 50));
  const page = Math.max(0, args.page ?? 0);
  const from = page * pageSize;
  const to = from + pageSize - 1;
  const todayStr = new Date().toISOString().slice(0, 10);

  // Users whose name/email matches the search term — the booking's DJ (dj_id)
  // OR its account host (requester_id). Capped so the id list stays a sane
  // length for the .or() filter.
  let matchedUserIds: string[] = [];
  if (q) {
    const term = likeValue(q);
    const { data: us } = await admin
      .from('users')
      .select('id')
      .or(`name.ilike.${term},email.ilike.${term},contact_email.ilike.${term}`)
      .limit(200);
    matchedUserIds = ((us as { id: string }[] | null) || []).map((u) => u.id);
  }

  // count:'exact' returns the TOTAL matching rows (ignoring the page range), so
  // the client can show "Page X of Y" without a second query.
  let qb = admin
    .from('bookings')
    .select(LIST_COLS, { count: 'exact' });
  // Ordering. Default: newest-created first (stable). The admin can instead sort
  // by the EVENT date, ascending or descending. `id` is always the final
  // tiebreaker so a row never jumps between pages when two share a sort value.
  if (args.sort === 'date_asc') {
    qb = qb.order('event_date', { ascending: true }).order('id', { ascending: false });
  } else if (args.sort === 'date_desc') {
    qb = qb.order('event_date', { ascending: false }).order('id', { ascending: false });
  } else {
    qb = qb.order('created_at', { ascending: false }).order('id', { ascending: false });
  }

  if (q) {
    const term = likeValue(q);
    const ors = [`requester_name.ilike.${term}`, `host_email.ilike.${term}`];
    if (matchedUserIds.length) {
      ors.push(`dj_id.in.(${matchedUserIds.join(',')})`);
      ors.push(`requester_id.in.(${matchedUserIds.join(',')})`);
    }
    qb = qb.or(ors.join(','));
  }

  // ── Filters, all applied in the query ──
  if (args.djType === 'mobile' || args.djType === 'club') {
    qb = qb.eq('booking_type', args.djType);
  }
  if (args.djType === 'mobile' && args.eventTypes && args.eventTypes.length > 0) {
    qb = qb.in('event_type', args.eventTypes);
  }
  if (args.djType === 'club' && args.venueBucket && args.venueBucket !== 'all') {
    if (args.venueBucket === 'club') qb = qb.eq('venue_type', 'club');
    else if (args.venueBucket === 'bar') qb = qb.eq('venue_type', 'bar');
    else qb = qb.not('venue_type', 'in', '("club","bar")'); // "other" = anything else
  }
  if (args.when === 'upcoming') qb = qb.gte('event_date', todayStr);
  else if (args.when === 'past') qb = qb.lt('event_date', todayStr);
  // A specific date wins over the upcoming/past window, and ANDs with search +
  // every other filter.
  if (args.on && /^\d{4}-\d{2}-\d{2}$/.test(args.on)) qb = qb.eq('event_date', args.on);
  // Status bucket — ANDs with everything else.
  if (args.status === 'confirmed') qb = qb.eq('status', 'approved');
  else if (args.status === 'cancelled') qb = qb.eq('status', 'cancelled');
  else if (args.status === 'unconfirmed') qb = qb.not('status', 'in', '("approved","cancelled")');

  qb = qb.range(from, to);

  const { data: rows, count } = await qb;
  const bookings = (rows as Record<string, unknown>[] | null) || [];

  // DJ user rows for just this page, mapped.
  const ids = Array.from(new Set(bookings.map((b) => b.dj_id).filter(Boolean))) as string[];
  const djMap = new Map<string, { name: string | null; email: string | null; slug: string | null }>();
  if (ids.length) {
    const { data: djUsers } = await admin.from('users').select('id, name, email, slug').in('id', ids);
    for (const u of (djUsers as { id: string; name: string | null; email: string | null; slug: string | null }[] | null) || []) {
      djMap.set(u.id, { name: u.name, email: u.email, slug: u.slug });
    }
  }

  // Host account fallback: rows whose requester_name / host_email is blank but
  // which link a host account (requester_id). Batch-fetch those accounts and
  // fill the booking's name/email so the admin list shows the host instead of a
  // dash. (The booking row itself is left unchanged in the DB.)
  const hostIds = Array.from(new Set(
    bookings
      .filter((b) => b.requester_id && (!String(b.requester_name || '').trim() || !String(b.host_email || '').trim()))
      .map((b) => b.requester_id),
  )) as string[];
  if (hostIds.length) {
    const { data: hostUsers } = await admin.from('users').select('id, name, email').in('id', hostIds);
    const hostMap = new Map<string, { name: string | null; email: string | null }>();
    for (const u of (hostUsers as { id: string; name: string | null; email: string | null }[] | null) || []) {
      hostMap.set(u.id, { name: u.name, email: u.email });
    }
    for (const b of bookings) {
      const h = b.requester_id ? hostMap.get(String(b.requester_id)) : undefined;
      if (!h) continue;
      if (!String(b.requester_name || '').trim() && h.name) b.requester_name = h.name;
      if (!String(b.host_email || '').trim() && h.email) b.host_email = h.email;
    }
  }
  return {
    rows: bookings.map((b) => toRow(b, djMap.get(String(b.dj_id)))),
    total: count ?? bookings.length,
    page,
    pageSize,
  };
}

// Distinct mobile event types present across ALL bookings — used to populate the
// admin "event type" sub-filter completely (not just from one page). Reads a
// single tiny column; deduped server-side.
export async function getAdminEventTypes(): Promise<string[]> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data } = await admin
    .from('bookings')
    .select('event_type')
    .eq('booking_type', 'mobile')
    .not('event_type', 'is', null)
    .limit(5000);
  const set = new Set<string>();
  for (const r of ((data as { event_type: string | null }[] | null) || [])) {
    if (r.event_type) set.add(r.event_type);
  }
  return Array.from(set).sort();
}

export async function getAdminBookingDetail(bookingId: string): Promise<AdminBookingDetail | null> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;

  // The FULL booking row — the DJ's own pipeline builder (buildBookingSteps)
  // reads ~40 columns off it (deposit snapshot, contract stamps, overrides,
  // tax snapshot, overtime, cancel state…). Selecting '*' is simpler and
  // safer than trying to enumerate every column the builder might touch.
  const { data: b } = await admin
    .from('bookings')
    .select('*')
    .eq('id', bookingId)
    .maybeSingle<Record<string, unknown>>();
  if (!b) return null;

  // Everything past the core booking row is ENRICHMENT — the DJ profile, the
  // parsed settings, the payment/planner/rider reads. Any one of them failing
  // (a malformed settings blob, a transient read error, an unexpected row shape)
  // must NOT null the whole detail and show "Could not load this booking." Wrap
  // it all and fall back to safe defaults so the booking always opens.
  let dj: Record<string, unknown> | null = null;
  let djType: 'club' | 'mobile' = b.booking_type === 'club' ? 'club' : 'mobile';
  let canPro = false;
  let riderEnabled = false;
  let guestlistEnabled = false;
  let needsContract = (b.requires_contract as boolean | null) ?? false;
  let taxPct = 0;
  let payments: BookingPayment[] = [];
  let planner: BookingPlannerSummary | null = null;
  try {
    dj = b.dj_id
      ? (await admin
          .from('users')
          .select('name, email, slug, dj_type, booking_settings, sub_tier, sub_status, sub_period_end, comp_tier, comp_expires_at, comp_source')
          .eq('id', b.dj_id)
          .maybeSingle<Record<string, unknown>>()).data
      : null;

    // Host name fallback: the booking's requester_name is often blank (phone
    // bookings, older rows), but a real host account is linked via requester_id.
    // Pull that account's name so the admin Host field (and the row) show it
    // instead of a dash.
    if (b.requester_id && (!String(b.requester_name || '').trim() || !String(b.host_email || '').trim())) {
      const { data: hu } = await admin.from('users').select('name, email').eq('id', b.requester_id as string).maybeSingle<{ name: string | null; email: string | null }>();
      const hn = (hu?.name || '').trim();
      const he = (hu?.email || '').trim();
      if (hn && !String(b.requester_name || '').trim()) (b as Record<string, unknown>).requester_name = hn;
      if (he && !String(b.host_email || '').trim()) (b as Record<string, unknown>).host_email = he;
    }

    djType = dj?.dj_type === 'club' ? 'club' : 'mobile';
    const settings = (() => {
      try {
        const raw = dj?.booking_settings as unknown;
        if (typeof raw === 'string') return parseBookingSettings(raw);
        return (raw as ReturnType<typeof parseBookingSettings> | null) || null;
      } catch { return null; }
    })();
    const s = (settings || {}) as Record<string, unknown>;
    canPro = dj ? canUsePro(dj as unknown as Parameters<typeof canUsePro>[0]) : false;
    riderEnabled = !!s.rider_enabled;
    guestlistEnabled = !!s.guestlist_enabled;
    needsContract = (b.requires_contract as boolean | null) ?? !!s.require_contract;
    taxPct = (() => { if (!s.tax_enabled) return 0; const t = Number(s.tax_pct); return Number.isFinite(t) && t > 0 ? t : 0; })();

    // Full payment rows — buildBookingSteps needs amount/amount_paid/method/
    // client_intent, not just kind/status, to compute partials and the rails.
    const { data: pays } = await admin
      .from('booking_payments')
      .select('id, booking_id, kind, label, amount, amount_paid, currency, status, method, client_intent, due_date, requested_at, marked_sent_at, confirmed_at')
      .eq('booking_id', bookingId)
      .order('requested_at', { ascending: true });
    payments = (pays as unknown as BookingPayment[] | null) || [];

    // Planner summary (mobile) — same fraction the DJ's row shows. limit(1), not
    // maybeSingle: a booking can have >1 planner row, and maybeSingle THROWS on
    // >1. Take the first row.
    const { data: pls } = await admin
      .from('booking_planners')
      .select('id, status, fields, responses')
      .eq('booking_id', bookingId)
      .limit(1);
    const pl = ((pls as { id: string; status: 'sent' | 'partial' | 'submitted'; fields: unknown; responses: unknown }[] | null) || [])[0];
    if (pl) {
      const { answered, total } = plannerProgress(
        (pl.fields as Parameters<typeof plannerProgress>[0]) || [],
        (pl.responses as Parameters<typeof plannerProgress>[1]) || {},
      );
      planner = { id: pl.id, status: pl.status, answered, total };
    }

    // Club rider "sent" + guest-list confirmation. limit(1) for the same
    // throw-on-duplicate reason as the planner read above.
    if (djType === 'club') {
      const { data: rds } = await admin.from('booking_riders').select('id, confirmed_at').eq('booking_id', bookingId).limit(1);
      (b as Record<string, unknown>).__riderSent = (((rds as unknown[] | null) || []).length > 0);
      const { data: gls } = await admin.from('booking_guestlists').select('confirmed_at').eq('booking_id', bookingId).limit(1);
      const gl = ((gls as { confirmed_at: string | null }[] | null) || [])[0];
      if (gl?.confirmed_at) (b as Record<string, unknown>).guestlist_confirmed_at = gl.confirmed_at;
    }
  } catch {
    // Enrichment failed — the booking still opens with safe defaults above.
  }

  const str = (v: unknown) => (v == null ? '' : String(v));
  const editValues: Record<string, string> = {
    __id: String(b.id),
    event_type: str(b.event_type),
    guest_count: str(b.guest_count),
    event_date: str(b.event_date).slice(0, 10),
    start_time: str(b.start_time),
    end_time: str(b.end_time),
    venue_name: str(b.venue_name),
    venue_type: str(b.venue_type),
    room_details: str(b.room_details),
    venue_address: str(b.venue_address),
    requester_name: str(b.requester_name),
    host_email: str(b.host_email),
    package_title: str(b.package_title),
    package_details: str(b.package_details),
  };

  const row = toRow(b, dj ? { name: dj.name as string | null, email: dj.email as string | null, slug: dj.slug as string | null } : undefined);
  return {
    ...row,
    guestCount: str(b.guest_count),
    venueType: (b.venue_type as string) ?? null,
    roomDetails: (b.room_details as string) ?? null,
    venueAddress: (b.venue_address as string) ?? null,
    packageDetails: (b.package_details as string) ?? null,
    hasHostAccount: !!b.requester_id,
    djType,
    rawBooking: b,
    payments,
    planner,
    flags: { canPro, riderEnabled, guestlistEnabled, needsContract, taxPct },
    editValues,
  };
}

// What the admin ceremony/cocktail editor sends. All optional — only the fields
// the admin touched. Times are "HH:MM" (or ''), prices numbers (or null).
export interface WeddingExtrasInput {
  ceremony_needed?: boolean;
  ceremony_start_time?: string | null;
  ceremony_same_room?: boolean;
  ceremony_price?: number | null;
  ceremony_included?: boolean;
  cocktail_needed?: boolean;
  cocktail_start_time?: string | null;
  cocktail_same_room?: boolean;
  cocktail_price?: number | null;
  cocktail_included?: boolean;
}

// Admin-only: update a wedding's ceremony + cocktail-hour fields. Does NOT touch
// the locked price/total (ceremony/cocktail prices are stored as the per-item
// snapshot only). Applies immediately, emails NO ONE.
export async function updateWeddingExtras(bookingId: string, input: WeddingExtrasInput): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;

  const { data: b } = await admin.from('bookings').select('id, event_type').eq('id', bookingId).maybeSingle<{ id: string; event_type: string | null }>();
  if (!b) return { ok: false, error: 'Booking not found.' };

  // Build the update from only the keys provided. Normalize empty strings to
  // null for the time/price columns so a cleared field clears the column.
  const upd: Record<string, unknown> = {};
  const setBool = (k: keyof WeddingExtrasInput) => { if (input[k] !== undefined) upd[k] = !!input[k]; };
  const setTime = (k: keyof WeddingExtrasInput) => { if (input[k] !== undefined) { const v = String(input[k] ?? '').trim(); upd[k] = v || null; } };
  const setPrice = (k: keyof WeddingExtrasInput) => {
    if (input[k] !== undefined) { const n = Number(input[k]); upd[k] = Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; }
  };
  setBool('ceremony_needed'); setTime('ceremony_start_time'); setBool('ceremony_same_room'); setPrice('ceremony_price'); setBool('ceremony_included');
  setBool('cocktail_needed'); setTime('cocktail_start_time'); setBool('cocktail_same_room'); setPrice('cocktail_price'); setBool('cocktail_included');

  if (Object.keys(upd).length === 0) return { ok: true };

  const { error } = await admin.from('bookings').update(upd as never).eq('id', bookingId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// Admin-cancel a booking. Sets it to 'cancelled' (same state the normal flow
// lands in), emails BOTH the DJ and the host, and needs no reason. Idempotent:
// an already-cancelled booking just returns ok. Admin-only.
export async function adminCancelBooking(bookingId: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;

  const { data: bData } = await admin
    .from('bookings')
    .select('id, dj_id, requester_id, host_email, requester_name, venue_name, event_date, start_time, end_time, status')
    .eq('id', bookingId)
    .maybeSingle();
  const b = bData as {
    id: string; dj_id: string | null; requester_id: string | null; host_email: string | null;
    requester_name: string | null; venue_name: string | null; event_date: string | null;
    start_time: string | null; end_time: string | null; status: string | null;
  } | null;
  if (!b) return { ok: false, error: 'Booking not found.' };
  if (b.status === 'cancelled') return { ok: true };

  const nowIso = new Date().toISOString();
  const { error } = await admin
    .from('bookings')
    .update({
      status: 'cancelled',
      cancel_status: 'accepted',
      cancel_requested_by: 'admin',
      cancel_requested_at: nowIso,
      cancel_responded_at: nowIso,
      updated_at: nowIso,
    } as unknown as never)
    .eq('id', bookingId);
  if (error) return { ok: false, error: error.message };

  // Notify both sides (best-effort — a failed email never fails the cancel).
  try {
    if (process.env.RESEND_API_KEY) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const dateStr = b.event_date
        ? new Date(`${b.event_date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : '';
      const where = (b.venue_name || '').trim();
      const line = `A booking${dateStr ? ` for ${dateStr}` : ''}${where ? ` at ${where}` : ''} has been cancelled by Global DJ Connect.`;
      const djEmail = b.dj_id ? await resolveUserEmail(b.dj_id) : null;
      const hostEmail = (b.host_email || '').trim() || (b.requester_id ? await resolveUserEmail(b.requester_id) : null);
      const body = (who: string) => emailTemplate(
        `<h1 style="margin:0 0 10px;font-size:20px;color:#111;">Booking cancelled</h1>
<p style="margin:0;color:#333;font-size:15px;line-height:1.6;">Hi ${who}, ${line} If you believe this was a mistake, reply to this email and we'll help.</p>`,
      );
      if (djEmail) { try { await resend.emails.send({ from: FROM, to: djEmail, subject: `Booking cancelled${dateStr ? ` — ${dateStr}` : ''}`, html: body('there') }); } catch { /* non-fatal */ } }
      if (hostEmail && hostEmail !== djEmail) {
        const hostName = (b.requester_name || '').trim().split(' ')[0] || 'there';
        try { await resend.emails.send({ from: FROM, to: hostEmail, subject: `Booking cancelled${dateStr ? ` — ${dateStr}` : ''}`, html: body(hostName) }); } catch { /* non-fatal */ }
      }
    }
  } catch { /* non-fatal */ }

  return { ok: true };
}

// Admin-reactivate a previously-cancelled booking. Restores it to 'approved'
// (confirmed), clears the cancellation flags, and emails BOTH the DJ and host.
// Idempotent: a booking that isn't cancelled just returns ok. Admin-only.
export async function adminReactivateBooking(bookingId: string): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;

  const { data: bData } = await admin
    .from('bookings')
    .select('id, dj_id, requester_id, host_email, requester_name, venue_name, event_date, status')
    .eq('id', bookingId)
    .maybeSingle();
  const b = bData as {
    id: string; dj_id: string | null; requester_id: string | null; host_email: string | null;
    requester_name: string | null; venue_name: string | null; event_date: string | null; status: string | null;
  } | null;
  if (!b) return { ok: false, error: 'Booking not found.' };
  if (b.status !== 'cancelled') return { ok: true };
  // A past event can't be reactivated.
  if (b.event_date && b.event_date < new Date().toISOString().slice(0, 10)) {
    return { ok: false, error: 'This event has already passed and can’t be reactivated.' };
  }

  const nowIso = new Date().toISOString();
  const { error } = await admin
    .from('bookings')
    .update({
      status: 'approved',
      cancel_status: null,
      cancel_requested_by: null,
      cancel_requested_at: null,
      cancel_responded_at: null,
      updated_at: nowIso,
    } as unknown as never)
    .eq('id', bookingId);
  if (error) return { ok: false, error: error.message };

  try {
    if (process.env.RESEND_API_KEY) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const dateStr = b.event_date
        ? new Date(`${b.event_date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
        : '';
      const where = (b.venue_name || '').trim();
      const line = `A previously cancelled booking${dateStr ? ` for ${dateStr}` : ''}${where ? ` at ${where}` : ''} has been reactivated by Global DJ Connect and is active again.`;
      const djEmail = b.dj_id ? await resolveUserEmail(b.dj_id) : null;
      const hostEmail = (b.host_email || '').trim() || (b.requester_id ? await resolveUserEmail(b.requester_id) : null);
      const body = (who: string) => emailTemplate(
        `<h1 style="margin:0 0 10px;font-size:20px;color:#111;">Booking reactivated</h1>
<p style="margin:0;color:#333;font-size:15px;line-height:1.6;">Hi ${who}, ${line} If you have any questions, reply to this email.</p>`,
      );
      if (djEmail) { try { await resend.emails.send({ from: FROM, to: djEmail, subject: `Booking reactivated${dateStr ? ` — ${dateStr}` : ''}`, html: body('there') }); } catch { /* non-fatal */ } }
      if (hostEmail && hostEmail !== djEmail) {
        const hostName = (b.requester_name || '').trim().split(' ')[0] || 'there';
        try { await resend.emails.send({ from: FROM, to: hostEmail, subject: `Booking reactivated${dateStr ? ` — ${dateStr}` : ''}`, html: body(hostName) }); } catch { /* non-fatal */ }
      }
    }
  } catch { /* non-fatal */ }

  return { ok: true };
}
