// /admin — admin panel for the platform owner.
// Faithful port of vanilla admin.html.
//
// Auth: gated by ADMIN_EMAIL constant in admin-auth.ts. Anyone else gets
// bounced to /login. Admin signs in via /login normally — Supabase auth.
//
// Initial data:
//   - Stats (DJ / Host / Venue counts, pending claim count)
//   - Initial DJ list, Host list, Venue list (cached server-side so the
//     client renders synchronously on first paint)
//   - Initial pending claims
//   - Initial email map (so user lists show emails)
//
// Tabs (rendered client-side):
//   1. Create Account
//   2. Pending Claims
//   3. Manage DJs
//   4. Manage Hosts
//   5. Manage Venues

import { redirect } from 'next/navigation';
import { adminMfaState, ADMIN_EMAIL } from '@/lib/supabase/admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import AdminClient from './AdminClient';

export const dynamic = 'force-dynamic';

export interface AdminUserRow {
  id: string;
  name: string | null;
  slug: string | null;
  role: string;
  dj_type: string | null;
  venue_name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  country: string | null;
  bio: string | null;
  phone: string | null;
  website: string | null;
  instagram: string | null;
  soundcloud: string | null;
  tiktok: string | null;
  facebook: string | null;
  twitch: string | null;
  travel_distance: string | null;
  profile_private: boolean | null;
  claimed: boolean | null;
  email_verified: boolean | null;
  // Account creation timestamp (from select('*')). Optional to keep the
  // cast from the generated types happy.
  created_at?: string | null;
  // Subscription + comp (from the gating spine). Fetched via select('*').
  // Optional because the generated Supabase types don't include these columns
  // yet (types weren't regenerated), so a required declaration would break the
  // `as AdminUserRow[]` cast on the query result.
  sub_tier?: number | null;
  sub_status?: string | null;
  sub_period_end?: string | null;
  comp_tier?: number | null;
  comp_expires_at?: string | null;
  comp_source?: string | null;
  // Set when the USER self-deleted their account (90-day soft delete). Admins
  // can filter to these and reactivate them.
  deletion_requested_at?: string | null;
  // Email is fetched separately from auth.users and merged in by the client
  email?: string;
}

export interface AdminClaimRow {
  id: string;
  target_user_id: string | null;
  target_slug: string | null;
  target_biz_name: string;
  claimant_name: string;
  claimant_email: string;
  verify_msg: string | null;
  status: string;
  created_at: string;
  reviewed_at: string | null;
  reviewed_notes: string | null;
}

export default async function AdminPage() {
  const mfa = await adminMfaState();
  if (!mfa.isAdmin) redirect('/login?redirect=/admin');
  // Admin 2FA is mandatory. No factor yet → send them to set one up. Factor
  // enrolled but this session hasn't cleared the second step → make them log
  // in again (the login flow steps the session up to aal2).
  if (!mfa.hasFactor) redirect('/security?admin=1');
  if (!mfa.isAal2) redirect('/login?redirect=/admin');

  const admin = createAdminClient();

  // Fetch all three role lists in parallel + claims + email list
  const [djRes, hostRes, venueRes, claimsRes] = await Promise.all([
    admin.from('users').select('*').eq('role', 'dj').order('created_at', { ascending: false }),
    admin.from('users').select('*').eq('role', 'host').order('created_at', { ascending: false }),
    admin.from('users').select('*').eq('role', 'venue').order('created_at', { ascending: false }),
    admin.from('profile_claims').select('*').eq('status', 'pending').order('created_at', { ascending: false }),
  ]);

  const djsRaw = (djRes.data as AdminUserRow[]) || [];
  const hostsRaw = (hostRes.data as AdminUserRow[]) || [];
  const venuesRaw = (venueRes.data as AdminUserRow[]) || [];
  const claims = (claimsRes.data as AdminClaimRow[]) || [];

  // Build the email + last-login maps. listUsers paginates; we pull up to 5
  // pages. last_sign_in_at lives on auth.users (not public.users), so it's
  // gathered here in the same pass and passed to the client for its own column.
  const emailMap: Record<string, string> = {};
  const lastLoginMap: Record<string, string> = {};
  const disabledMap: Record<string, boolean> = {};
  const nowMs = Date.now();
  try {
    let page = 1;
    while (page <= 5) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) break;
      if (!data.users.length) break;
      for (const u of data.users) {
        emailMap[u.id] = u.email || '';
        lastLoginMap[u.id] = u.last_sign_in_at || '';
        // banned_until is a future ISO timestamp while the account is disabled.
        const bannedUntil = (u as unknown as { banned_until?: string | null }).banned_until;
        disabledMap[u.id] = !!(bannedUntil && new Date(bannedUntil).getTime() > nowMs);
      }
      if (data.users.length < 1000) break;
      page++;
    }
  } catch (e) {
    console.error('Admin: email map fetch error', e);
  }

  // Hide the admin's own account from the user tables. It's identified by email
  // (its role column is just whatever it was created as, e.g. host), so it would
  // otherwise show up in that role's list with an Edit/Disable action on it.
  // Filtering it out here also removes any action against it.
  const adminEmail = ADMIN_EMAIL.toLowerCase();
  const notAdmin = (u: AdminUserRow) => (emailMap[u.id] || '').toLowerCase() !== adminEmail;
  const djs = djsRaw.filter(notAdmin);
  const hosts = hostsRaw.filter(notAdmin);
  const venues = venuesRaw.filter(notAdmin);

  // Comp codes (Promotions tab). Wrapped so a pre-migration missing table just
  // yields an empty list instead of crashing the whole admin page.
  let compCodes: import('./actions').CompCodeRow[] = [];
  try {
    // comp_codes isn't in the generated Supabase types yet — use an untyped
    // client for this read.
    const untypedAdmin = admin as unknown as import('@supabase/supabase-js').SupabaseClient;
    const { data } = await untypedAdmin
      .from('comp_codes')
      .select('*')
      .order('created_at', { ascending: false });
    compCodes = (data as import('./actions').CompCodeRow[]) || [];
  } catch (e) {
    console.warn('Admin: comp_codes fetch skipped (table may not exist yet)', e);
  }

  // Discount codes (Promotions tab). Same guard — a pre-migration missing table
  // just yields an empty list.
  let discountCodes: import('./actions').DiscountCodeRow[] = [];
  try {
    const untypedAdmin = admin as unknown as import('@supabase/supabase-js').SupabaseClient;
    const { data } = await untypedAdmin
      .from('discount_codes')
      .select('*')
      .order('created_at', { ascending: false });
    discountCodes = (data as import('./actions').DiscountCodeRow[]) || [];
  } catch (e) {
    console.warn('Admin: discount_codes fetch skipped (table may not exist yet)', e);
  }

  // Site-wide sales (Promotions tab). Same guard for a pre-migration table.
  let siteSales: import('./actions').SiteSaleRow[] = [];
  try {
    const untypedAdmin = admin as unknown as import('@supabase/supabase-js').SupabaseClient;
    const { data } = await untypedAdmin
      .from('site_sales')
      .select('*')
      .order('created_at', { ascending: false });
    siteSales = (data as import('./actions').SiteSaleRow[]) || [];
  } catch (e) {
    console.warn('Admin: site_sales fetch skipped (table may not exist yet)', e);
  }

  return (
    <AdminClient
      initialDjs={djs}
      initialHosts={hosts}
      initialVenues={venues}
      initialClaims={claims}
      initialEmailMap={emailMap}
      initialLastLoginMap={lastLoginMap}
      initialDisabledMap={disabledMap}
      initialCompCodes={compCodes}
      initialDiscountCodes={discountCodes}
      initialSiteSales={siteSales}
    />
  );
}
