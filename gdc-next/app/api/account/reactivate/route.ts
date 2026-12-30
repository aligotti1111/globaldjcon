// POST /api/account/reactivate
//
// Called by the login page right after a successful sign-in. If the account is
// in the 90-day self-deletion grace window, logging back in UNDOES the deletion:
// we clear deletion_requested_at + disabled and the account is live again.
//
// If the 90-day window has already elapsed (the purge cron hasn't run yet, or
// is lagging), we do NOT revive it — we sign the session out and report
// `expired` so the login page can show "this account was deleted".
//
// Idempotent: for an account that was never flagged, this is a no-op that
// returns { reactivated: false }.

import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

const GRACE_DAYS = 90;

export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: 'not-signed-in' }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data: row } = await admin
    .from('users')
    .select('deletion_requested_at')
    .eq('id', user.id)
    .maybeSingle<{ deletion_requested_at: string | null }>();

  const stamp = row?.deletion_requested_at;
  if (!stamp) {
    // Not pending deletion — nothing to do.
    return NextResponse.json({ ok: true, reactivated: false });
  }

  const requestedAt = new Date(stamp).getTime();
  const elapsedDays = (Date.now() - requestedAt) / (1000 * 60 * 60 * 24);

  if (isNaN(requestedAt) || elapsedDays >= GRACE_DAYS) {
    // Grace window gone — treat as deleted. Don't revive; end the session.
    try { await supabase.auth.signOut(); } catch { /* best-effort */ }
    return NextResponse.json({ ok: true, reactivated: false, expired: true });
  }

  // Within the window — undo the deletion.
  const { error } = await admin
    .from('users')
    .update({ deletion_requested_at: null, disabled: false } as unknown as never)
    .eq('id', user.id);
  if (error) {
    return NextResponse.json({ ok: false, error: 'reactivate-failed' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, reactivated: true });
}
