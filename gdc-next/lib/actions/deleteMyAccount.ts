'use server';

// deleteMyAccountAction — self-service account deletion for the signed-in user.
//
// This is a SOFT delete with a 90-day grace window, not an immediate erase:
//   1. Re-auth with the account password (same guard as name/email changes).
//   2. Block if there are UPCOMING (future, non-cancelled) bookings — the user
//      must cancel/settle those first so no host is left with an orphaned event.
//   3. Block if a PAID subscription is still active — they must cancel it first
//      (otherwise they'd keep being billed with the account offline).
//   4. Stamp users.deletion_requested_at = now() and disabled = true. The stamp
//      starts the 90-day clock; `disabled` drops the profile from the directory
//      and takes it offline. We deliberately DO NOT ban the auth user, because
//      logging back in within 90 days reactivates the account (see
//      /api/account/reactivate).
//   5. Sign the user out.
//
// A daily cron (/api/cron/purge-accounts) hard-deletes anything still stamped
// after 90 days. While stamped, no app email is sent to them (resolveUserEmail
// returns null for a pending-deletion row, and the DJ-facing crons skip them).

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export interface DeleteMyAccountResult {
  success: boolean;
  error?: string;
  // A machine-readable reason so the UI can tailor the message / link.
  blocker?: 'password' | 'bookings' | 'subscription' | 'unknown';
}

export async function deleteMyAccountAction(input: {
  currentPassword: string;
  // Cloudflare Turnstile token — required because the re-auth below hits
  // signInWithPassword, which account-wide bot protection gates.
  captchaToken?: string;
}): Promise<DeleteMyAccountResult> {
  if (!input.currentPassword) {
    return { success: false, error: 'Current password is required.', blocker: 'password' };
  }

  // Step 1: confirm there's a logged-in user.
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email) {
    return { success: false, error: 'Not signed in.', blocker: 'unknown' };
  }

  // Step 2: verify the current password by attempting a sign-in. Server-side,
  // so a wrong password leaks nothing beyond the error.
  const { error: authErr } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: input.currentPassword,
    options: { captchaToken: input.captchaToken },
  });
  if (authErr) {
    return { success: false, error: 'Current password is incorrect.', blocker: 'password' };
  }

  const admin = createAdminClient();

  // Step 3: block on UPCOMING, non-cancelled bookings — on either side (the
  // user may be the DJ or the host). "Upcoming" = event_date today or later.
  // Soft-deleted booking rows (deleted_at) don't count.
  const todayStr = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  const { data: upcoming, error: bookErr } = await admin
    .from('bookings')
    .select('id, dj_id, requester_id, status, event_date, deleted_at')
    .or(`dj_id.eq.${user.id},requester_id.eq.${user.id}`)
    .is('deleted_at', null)
    .neq('status', 'cancelled')
    .gte('event_date', todayStr)
    .limit(1);
  if (bookErr) {
    return { success: false, error: 'Could not verify your bookings. Please try again.', blocker: 'unknown' };
  }
  if (upcoming && upcoming.length > 0) {
    return {
      success: false,
      error: 'You still have upcoming bookings. Cancel or complete them before deleting your account.',
      blocker: 'bookings',
    };
  }

  // Step 4: block on an active PAID subscription. A comped/free account has
  // nothing to cancel, so it doesn't block.
  const { data: acct } = await admin
    .from('users')
    .select('sub_tier, sub_status')
    .eq('id', user.id)
    .maybeSingle<{ sub_tier: number | null; sub_status: string | null }>();
  const subActive =
    (acct?.sub_status === 'active' || acct?.sub_status === 'grace') &&
    Number(acct?.sub_tier ?? 0) > 0;
  if (subActive) {
    return {
      success: false,
      error: 'Cancel your subscription first, then come back to delete your account.',
      blocker: 'subscription',
    };
  }

  // Step 5: stamp the deletion + take the account offline. We do NOT ban the
  // auth user — logging back in within 90 days reactivates the account.
  const { error: updErr } = await admin
    .from('users')
    .update({ deletion_requested_at: new Date().toISOString(), disabled: true } as unknown as never)
    .eq('id', user.id);
  if (updErr) {
    return { success: false, error: 'Could not delete your account. Please try again.', blocker: 'unknown' };
  }

  // Step 6: sign out of this session. If sign-out fails the account is still
  // flagged (the important part); the stale cookie clears on next navigation.
  try { await supabase.auth.signOut(); } catch { /* best-effort */ }

  return { success: true };
}
