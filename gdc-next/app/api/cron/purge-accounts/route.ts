// GET /api/cron/purge-accounts  (Bearer CRON_SECRET)
//
// Daily sweep that HARD-deletes accounts a user self-deleted more than 90 days
// ago and never came back to reactivate. Until this fires, a self-deleted
// account is only soft-deleted (deletion_requested_at stamped, disabled = true,
// no email sent) and logging in reverses it — see deleteMyAccount.ts +
// /api/account/reactivate.
//
// What "complete deletion" removes, per account:
//   1. The user's own bookings (dj_id = them). By the delete-time guard these
//      are all past or cancelled, so nothing live is affected.
//   2. The Supabase Auth identity (removes login + the email/phone PII there).
//   3. The public.users profile row (which also carries all the jsonb settings).
//      If a foreign key blocks the row delete, we fall back to anonymizing the
//      PII in place so nothing identifying survives.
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
  let purged = 0;
  let anonymized = 0;

  for (const id of ids) {
    // 1. The user's own bookings (past/cancelled only, per the delete guard).
    try { await admin.from('bookings').delete().eq('dj_id', id); } catch (e) { console.error('[purge-accounts] bookings', id, e); }

    // 2. Auth identity — removes login + auth-side PII.
    try { await admin.auth.admin.deleteUser(id); } catch (e) { console.error('[purge-accounts] auth', id, e); }

    // 3. Profile row. If an FK blocks it, anonymize in place instead so no PII
    //    survives (the row is re-found next run — a harmless idempotent retry).
    const { error: delErr } = await admin.from('users').delete().eq('id', id);
    if (delErr) {
      // A foreign key kept the row. Scrub the PII in place AND clear the
      // deletion flag so this stuck row isn't re-scanned every day forever
      // (which would starve the batch). It stays disabled + anonymized.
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
    } else {
      purged++;
    }
  }

  return NextResponse.json({ ok: true, scanned: ids.length, purged, anonymized });
}
