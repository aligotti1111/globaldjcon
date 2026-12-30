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

import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient, resolveUserEmail } from '@/lib/supabase/admin';
import { getActingContext } from '@/lib/acting';
import { Resend } from 'resend';
import { FROM } from '@/lib/emails/constants';
import { emailTemplate } from '@/lib/emails/layout';
import { escHtml } from '@/lib/emails/format';

// One-time notice sent to each teammate when the account OWNER deletes their
// account. Their seat only exists under the owner, so it's removed too.
async function notifyTeammatesOfOwnerDeletion(ownerId: string, ownerName: string | null) {
  const admin = createAdminClient();
  // team_members isn't in the generated DB types (same as lib/acting.ts), so use
  // an untyped client for those reads/writes.
  const db = admin as unknown as SupabaseClient;

  // Active team members under this owner that have a real account.
  const { data: members } = await db
    .from('team_members')
    .select('member_id, status')
    .eq('owner_id', ownerId)
    .eq('status', 'active');

  const activeIds = Array.from(new Set(
    ((members as { member_id: string | null }[] | null) || [])
      .map((m) => m.member_id)
      .filter((id): id is string => !!id),
  ));

  // Only DEDICATED teammate accounts get deleted + banned. If a pre-existing
  // DJ/host/venue/admin account happened to hold a seat, we just drop the
  // membership below — we never ban or purge their own account.
  let memberIds: string[] = [];
  if (activeIds.length > 0) {
    const { data: roleRows } = await admin
      .from('users')
      .select('id, role')
      .in('id', activeIds);
    memberIds = ((roleRows as { id: string; role: string | null }[] | null) || [])
      .filter((r) => r.role === 'teammate')
      .map((r) => r.id);
  }

  if (memberIds.length === 0) {
    // Nothing to delete, but still clear the seats so they don't dangle.
    try { await db.from('team_members').delete().eq('owner_id', ownerId); } catch (e) { console.error('[deleteMyAccount] team_members cleanup', e); }
    return;
  }

  const resendKey = process.env.RESEND_API_KEY;
  const resend = resendKey ? new Resend(resendKey) : null;
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://globaldjconnect.com';
  const who = ownerName?.trim() ? escHtml(ownerName.trim()) : 'The account owner';

  for (const memberId of memberIds) {
    // Resolve the address BEFORE we flag the member — once flagged,
    // resolveUserEmail suppresses them (that's the no-mail-after-delete rule),
    // so this one closing notice has to go out first.
    const email = await resolveUserEmail(memberId);

    if (resend && email) {
      const html = emailTemplate(`
        <p>Hi,</p>
        <p>${who} has deleted their Global DJ Connect account. Because your access was a team seat on their account, <strong>your team member account is being deleted too</strong> and you’ll no longer be able to log in to it.</p>
        <p>You’re welcome to create a brand-new account with this same email address any time at
          <a href="${siteUrl}/signup">${siteUrl.replace(/^https?:\/\//, '')}</a>.</p>
        <p>Thanks,<br/>Global DJ Connect</p>
      `);
      try {
        await resend.emails.send({
          from: FROM,
          to: email,
          subject: 'Your Global DJ Connect team account has been closed',
          html,
        });
      } catch (e) {
        console.error('[deleteMyAccount] teammate notice failed', memberId, e);
      }
    }

    // Flag for the same 90-day purge window AND ban auth so they truly can't
    // log in (unlike the owner, a teammate is NOT meant to reactivate — their
    // account only existed under the owner that's now gone).
    try {
      await admin
        .from('users')
        .update({ deletion_requested_at: new Date().toISOString(), disabled: true } as unknown as never)
        .eq('id', memberId);
      await admin.auth.admin.updateUserById(
        memberId,
        { ban_duration: '876000h' } as unknown as { ban_duration: string },
      );
    } catch (e) {
      console.error('[deleteMyAccount] teammate flag/ban failed', memberId, e);
    }
  }

  // Drop the membership rows so nothing still links these seats to the owner.
  try { await db.from('team_members').delete().eq('owner_id', ownerId); } catch (e) { console.error('[deleteMyAccount] team_members cleanup', e); }
}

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

  // Step 2b: OWNER-ONLY. A server action is a public endpoint, so the UI gate
  // (teammates never see the button) isn't enough — a team member could POST
  // here directly. Refuse if the caller is acting as a team seat; only the
  // account owner may delete the account.
  const acting = await getActingContext(user.id);
  if (acting.isMember) {
    return { success: false, error: 'Only the account owner can delete the account.', blocker: 'unknown' };
  }

  // Step 3: block on UPCOMING, still-live bookings — on either side (the
  // user may be the DJ or the host). "Upcoming" = event_date today or later.
  // Soft-deleted booking rows (deleted_at) don't count.
  const todayStr = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
  // Block on anything future that ISN'T a dead booking. The status vocabulary
  // is mixed across the codebase (cancelled/declined/denied all mean "dead"),
  // so we exclude those by name and block on everything else — the safe
  // direction for this guard (better to over-block than let a live gig slip).
  const { data: upcoming, error: bookErr } = await admin
    .from('bookings')
    .select('id, dj_id, requester_id, status, event_date, deleted_at')
    .or(`dj_id.eq.${user.id},requester_id.eq.${user.id}`)
    .is('deleted_at', null)
    .not('status', 'in', '("cancelled","canceled","declined","denied")')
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
  const { data: acct, error: acctErr } = await admin
    .from('users')
    .select('sub_tier, sub_status, name')
    .eq('id', user.id)
    .maybeSingle<{ sub_tier: number | null; sub_status: string | null; name: string | null }>();
  // Fail CLOSED: if we can't read the account, don't risk deleting one with a
  // live paid subscription that would keep billing.
  if (acctErr || !acct) {
    return { success: false, error: 'Could not verify your subscription. Please try again.', blocker: 'unknown' };
  }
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

  // Step 5b: one last confirmation email. This is the ONLY mail that goes out
  // after deletion, and the general suppression (resolveUserEmail) would block
  // it — so we send directly to the address captured from the live session,
  // before signing out.
  try {
    const resendKey = process.env.RESEND_API_KEY;
    if (resendKey && user.email) {
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://globaldjconnect.com';
      const html = emailTemplate(`
        <p>Hi${acct.name ? ` ${escHtml(acct.name)}` : ''},</p>
        <p>This confirms that your Global DJ Connect account has been <strong>deleted</strong>. Your profile is offline and we won’t send you any further emails.</p>
        <p>Your data is kept for <strong>90 days</strong> in case you change your mind — just log back in within that window with this email and your account will be fully restored. After 90 days it’s permanently removed.</p>
        <p>If you didn’t request this, log in right away at <a href="${siteUrl}/login">${siteUrl.replace(/^https?:\/\//, '')}/login</a> to restore your account.</p>
        <p>Thanks for using Global DJ Connect.</p>
      `);
      await new Resend(resendKey).emails.send({
        from: FROM,
        to: user.email,
        subject: 'Your Global DJ Connect account has been deleted',
        html,
      });
    }
  } catch (e) {
    console.error('[deleteMyAccount] confirmation email failed', e);
  }

  // Step 5c: cascade to the owner's teammates. Their seats only exist under
  // this owner, so they're emailed, then deleted + banned (they can't log in;
  // they're welcome to make a fresh account). Best-effort — never block the
  // owner's own deletion on a teammate hiccup.
  try { await notifyTeammatesOfOwnerDeletion(user.id, acct?.name ?? null); } catch (e) { console.error('[deleteMyAccount] teammate cascade', e); }

  // Step 6: sign out of this session. If sign-out fails the account is still
  // flagged (the important part); the stale cookie clears on next navigation.
  try { await supabase.auth.signOut(); } catch { /* best-effort */ }

  return { success: true };
}
