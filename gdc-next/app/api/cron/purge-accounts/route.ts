// GET /api/cron/purge-accounts  (Bearer CRON_SECRET)
//
// Daily sweep that finalizes accounts a user self-deleted more than 90 days ago
// and never came back to reactivate. Until this fires, a self-deleted account is
// only soft-deleted (deletion_requested_at stamped, disabled = true, no email
// sent) and logging in reverses it — see deleteMyAccount.ts +
// /api/account/reactivate.
//
// WHAT IT DOES, per account (and, importantly, what it does NOT do):
//   1. Deletes the Supabase Auth identity — removes login + the email/phone PII
//      there, AND frees the email so the person can register a fresh account.
//   2. ANONYMIZES the public.users row in place (name → "Deleted account",
//      email/contact_email/zip nulled, stays disabled). It does NOT hard-delete
//      the row.
//   3. Does NOT delete ANY bookings. A booking row belongs to BOTH parties — the
//      DJ and the host — so deleting it would erase the OTHER party's record of a
//      real event (their history, signed contract, payments). The row stays; this
//      account simply shows as "Deleted account" on it. The deleted person's own
//      new account (a new user id) never links to any of it.
//
// Processed in small batches so one run can't stall on a huge backlog.

import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const GRACE_DAYS = 90;
const BATCH = 50;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get('authorization') || '';
  if (!secret || auth !== `Bearer ${secret}`) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const { data: rows, error } = await admin
    .from('users')
    .select('id')
    .not('deletion_requested_at', 'is', null)
    .lt('deletion_requested_at', cutoff)
    .order('deletion_requested_at', { ascending: true })
    .limit(BATCH);

  if (error) {
    console.error('[purge-accounts] scan failed', error);
    return NextResponse.json({ error: 'scan-failed' }, { status: 500 });
  }

  const ids = (rows || []).map((r) => (r as { id: string }).id).filter(Boolean);
  let anonymized = 0;

  for (const id of ids) {
    // 1. Delete the Auth identity — removes login + auth-side PII, and frees the
    //    email so the person can create a brand-new account with it.
    try { await admin.auth.admin.deleteUser(id); } catch (e) { console.error('[purge-accounts] auth', id, e); }

    // 2. ANONYMIZE the profile row in place — never hard-delete it, and never
    //    delete bookings. The row is kept so the booking records that reference
    //    it (on BOTH the DJ's and the host's side) stay intact and simply show
    //    "Deleted account". Clearing deletion_requested_at takes it out of future
    //    sweeps.
    try {
      await admin
        .from('users')
        .update({
          name: 'Deleted account',
          email: null,
          contact_email: null,
          zip: null,
          disabled: true,
          deletion_requested_at: null,
        } as unknown as never)
        .eq('id', id);
      anonymized++;
    } catch (e) {
      console.error('[purge-accounts] anonymize', id, e);
    }
  }

  return NextResponse.json({ ok: true, scanned: ids.length, anonymized });
}
