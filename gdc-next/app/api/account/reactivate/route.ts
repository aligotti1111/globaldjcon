// POST /api/account/reactivate
//
// Called by the login page right after a successful sign-in. Two things can
// trigger a "your account was reactivated" response:
//
//  1. SELF-REACTIVATION: the account is inside the 90-day self-deletion grace
//     window. Logging back in UNDOES the deletion — we clear the flags, email
//     the user a confirmation, and tell the login page to show the banner.
//
//  2. ADMIN REACTIVATION: an admin already cleared the deletion while the user
//     was offline and set `reactivated_notice`. We clear that flag now so the
//     banner shows exactly once (the email was already sent by the admin
//     action).
//
// IMPORTANT: the CORE clear (deletion_requested_at + disabled) never references
// the newer `reactivated_notice` column, so reactivation works even if that
// migration hasn't been applied yet. The notice flag is handled best-effort.

import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { Resend } from 'resend';
import { FROM } from '@/lib/emails/constants';
import { emailTemplate } from '@/lib/emails/layout';
import { escHtml } from '@/lib/emails/format';

const GRACE_DAYS = 90;

async function sendReactivatedEmail(to: string | null, name: string | null) {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey || !to) return;
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://globaldjconnect.com';
  const html = emailTemplate(`
    <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
    <p>Good news — your Global DJ Connect account has been <strong>reactivated</strong>. Your profile is back online and everything is right where you left it.</p>
    <p>You can sign in any time at <a href="${siteUrl}/login">${siteUrl.replace(/^https?:\/\//, '')}/login</a>.</p>
    <p>Welcome back!</p>
  `);
  try {
    await new Resend(resendKey).emails.send({
      from: FROM,
      to,
      subject: 'Your Global DJ Connect account has been reactivated',
      html,
    });
  } catch (e) {
    console.error('[reactivate] email failed', e);
  }
}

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
  if (stamp) {
    const requestedAt = new Date(stamp).getTime();
    const elapsedDays = (Date.now() - requestedAt) / (1000 * 60 * 60 * 24);

    if (isNaN(requestedAt) || elapsedDays >= GRACE_DAYS) {
      // Grace window gone — treat as deleted. Don't revive; end the session.
      try { await supabase.auth.signOut(); } catch { /* best-effort */ }
      return NextResponse.json({ ok: true, reactivated: false, expired: true });
    }

    // CORE clear — never references reactivated_notice, so it can't fail on a
    // pre-migration DB.
    const { error } = await admin
      .from('users')
      .update({ deletion_requested_at: null, disabled: false } as unknown as never)
      .eq('id', user.id);
    if (error) {
      return NextResponse.json({ ok: false, error: 'reactivate-failed' }, { status: 500 });
    }
    // Best-effort: clear any pending admin notice (ignore if the column is absent).
    try { await admin.from('users').update({ reactivated_notice: false } as unknown as never).eq('id', user.id); } catch { /* column may not exist yet */ }

    await sendReactivatedEmail(user.email || null, row?.name ?? null);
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
