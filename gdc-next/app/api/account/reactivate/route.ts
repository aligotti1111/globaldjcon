// POST /api/account/reactivate
//
// Called by the login page right after a successful sign-in — PURELY to decide
// whether to flash the "welcome back" banner and to sign out an expired account.
// It does NOT clear the deletion or send the email itself:
//
//  - The actual un-delete (clearing deletion_requested_at + disabled) AND the
//    reactivation email are done by middleware on the first authenticated page
//    load. Middleware is the single dependable place — it runs server-side and
//    can't be aborted by a client redirect race.
//  - SELF-REACTIVATION (account still flagged, within 90 days) → report
//    `reactivated: true` for the banner; middleware does the rest.
//  - EXPIRED (past 90 days) → sign out and report `expired`.
//  - ADMIN REACTIVATION (already cleared, `reactivated_notice` set) → clear the
//    notice and report `reactivated: true` (the admin action already emailed).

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
  // Read only always-present columns here so this never fails on a DB that
  // hasn't applied the reactivated_notice migration.
  const { data: row } = await admin
    .from('users')
    .select('deletion_requested_at, name')
    .eq('id', user.id)
    .maybeSingle<{ deletion_requested_at: string | null; name: string | null }>();

  const stamp = row?.deletion_requested_at;

  // ── Case 1: self-reactivation inside the grace window ──
  // NOTE: this route is READ-ONLY for the clear + email. The actual un-delete
  // (and the reactivation email) is performed by middleware on the first
  // authenticated page load, which is the single dependable place for it (it
  // can't be aborted by a client redirect race). Here we only report
  // `reactivated: true` so the login page can flash the welcome-back banner,
  // or `expired` so it signs out an account past the 90-day window.
  if (stamp) {
    const requestedAt = new Date(stamp).getTime();
    const elapsedDays = (Date.now() - requestedAt) / (1000 * 60 * 60 * 24);

    if (isNaN(requestedAt) || elapsedDays >= GRACE_DAYS) {
      // Grace window gone — treat as deleted. Don't revive; end the session.
      try { await supabase.auth.signOut(); } catch { /* best-effort */ }
      return NextResponse.json({ ok: true, reactivated: false, expired: true });
    }

    return NextResponse.json({ ok: true, reactivated: true });
  }

  // ── Case 2: admin already reactivated — show the one-time notice ──
  // This path depends on the reactivated_notice column; if it's missing, the
  // read throws and we simply skip the banner (no error to the user).
  try {
    const { data: noticeRow, error: noticeErr } = await admin
      .from('users')
      .select('reactivated_notice')
      .eq('id', user.id)
      .maybeSingle<{ reactivated_notice: boolean | null }>();
    if (!noticeErr && noticeRow?.reactivated_notice) {
      await admin.from('users').update({ reactivated_notice: false } as unknown as never).eq('id', user.id);
      return NextResponse.json({ ok: true, reactivated: true });
    }
  } catch { /* column may not exist yet — no notice to show */ }

  // Not pending deletion and no pending notice — nothing to do.
  return NextResponse.json({ ok: true, reactivated: false });
}
