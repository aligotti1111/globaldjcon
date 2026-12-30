'use server';

// Admin server actions. Each action calls requireAdmin() first, so an
// unauthenticated/non-admin user invoking these directly gets rejected
// even if they crafted a request manually. Service role calls happen
// inside these functions only.
//
// Faithful port of the vanilla Netlify functions:
//   admin-create-user.js → createUserAction
//   admin-update-user.js → updateUserAction
//   admin-delete-user.js → deleteUserAction
//   admin-list-claims.js → listClaimsAction
//   admin-list-emails.js → listEmailsAction
//   admin-approve-claim.js → approveClaimAction
//   admin-reject-claim.js → rejectClaimAction
//   admin-get-user-email.js → getUserEmailAction

import { requireAdmin } from '@/lib/supabase/admin-auth';
import { createAdminClient, resolveUserEmail } from '@/lib/supabase/admin';
import { Resend } from 'resend';
import { FROM } from '@/lib/emails/constants';
import { emailTemplate } from '@/lib/emails/layout';
import { escHtml } from '@/lib/emails/format';
import { getStripe } from '@/lib/stripe/server';
import { revalidatePath } from 'next/cache';
import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type AccessFields, contractQuotaFor } from '@/lib/access';
import { getContractUsage } from '@/lib/contractQuota';
import { normalizeToIndependent, serializeIndependent, type MobPackagesIndependent, type Pkg } from '@/app/(main)/[slug]/packageModelIndependent';
import { mobEventLabel, type CustomEventType } from '@/lib/constants';

const ACCESS_COLS = 'sub_tier, sub_status, sub_period_start, sub_period_end, comp_tier, comp_expires_at, comp_source';

// The generated Supabase types don't include the new comp_codes tables yet, so
// for those calls we use an untyped client (same pattern as the redeem route).
// Cast at the call sites via this alias.
function untyped(c: ReturnType<typeof createAdminClient>): SupabaseClient {
  return c as unknown as SupabaseClient;
}

// ─────────────────────────────────────────────────────────────────────────
// Whitelist of fields the admin can change on a public.users row.
// Matches vanilla ALLOWED_FIELDS in admin-update-user.js.
// ─────────────────────────────────────────────────────────────────────────
const ALLOWED_USER_FIELDS = [
  'name', 'slug', 'role', 'dj_type',
  'venue_name', 'address',
  'country', 'state', 'city', 'zip',
  'bio',
  'phone', 'website', 'instagram', 'soundcloud', 'tiktok', 'facebook', 'twitch',
  'travel_distance',
  'profile_private',
  'claimed',
  'email_verified',
] as const;

// ─────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────

export interface CreateUserInput {
  role: 'dj' | 'host' | 'venue';
  name: string;
  slug?: string;
  dj_type?: 'mobile' | 'club';
  country?: string;
  state?: string;
  city?: string;
  zip?: string;
  phone?: string;
  website?: string;
  instagram?: string;
  soundcloud?: string;
  venue_name?: string;
  address?: string;
}

export interface CreateUserResult {
  success: boolean;
  user_id?: string;
  placeholder_email?: string;
  error?: string;
}

export interface UpdateUserInput {
  user_id: string;
  updates: Partial<Record<typeof ALLOWED_USER_FIELDS[number] | 'email', unknown>>;
}

export interface UpdateUserResult {
  success: boolean;
  user?: Record<string, unknown>;
  email_updated?: boolean;
  email?: string;
  error?: string;
}

export interface ClaimRow {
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

// ─────────────────────────────────────────────────────────────────────────
// CREATE USER — admin-create-user.js
// ─────────────────────────────────────────────────────────────────────────
export async function createUserAction(input: CreateUserInput): Promise<CreateUserResult> {
  await requireAdmin();
  const admin = createAdminClient();

  // Validation
  if (!['dj', 'host', 'venue'].includes(input.role)) {
    return { success: false, error: 'Invalid role' };
  }
  if (!input.name?.trim()) {
    return { success: false, error: 'Name is required' };
  }
  if ((input.role === 'dj' || input.role === 'venue') && !input.slug?.trim()) {
    return { success: false, error: 'Slug is required for dj/venue' };
  }

  // Slug uniqueness
  if (input.slug) {
    const { data: existing } = await admin
      .from('users')
      .select('id')
      .eq('slug', input.slug)
      .limit(1);
    const existingRows = (existing || []) as Array<{ id: string }>;
    if (existingRows.length > 0) {
      return { success: false, error: 'That slug is already taken.' };
    }
  }

  // Generate placeholder email + random password (account is unclaimed)
  const baseSlug =
    input.slug || input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const placeholderEmail = `${input.role}-${baseSlug}-${Date.now().toString(36)}@globaldjconnect.local`;
  const randomPassword = generateRandomPassword(20);

  // Create the auth user. The handle_new_user() Postgres trigger inserts
  // a base public.users row using the user_metadata we pass here, so we
  // include role + name + slug so the trigger can write them. We patch
  // the rest below.
  const { data: authResult, error: authErr } = await admin.auth.admin.createUser({
    email: placeholderEmail,
    password: randomPassword,
    email_confirm: true,
    user_metadata: {
      role: input.role,
      name: input.name.trim(),
      slug: input.slug,
      dj_type: input.dj_type,
      country: input.country,
      state: input.state,
      city: input.city,
      zip: input.zip,
    },
  });

  if (authErr || !authResult?.user) {
    return { success: false, error: authErr?.message || 'Failed to create auth user' };
  }
  const userId = authResult.user.id;

  // Patch public.users with the rest. Strip undefined to avoid clobbering
  // anything the trigger already filled in.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updates: Record<string, any> = {
    role: input.role,
    name: input.name.trim(),
    slug: input.slug || null,
    dj_type: input.dj_type || null,
    country: input.country || null,
    state: input.state || null,
    city: input.city || null,
    zip: input.zip || null,
    phone: input.phone || null,
    website: input.website || null,
    instagram: input.instagram || null,
    soundcloud: input.soundcloud || null,
    venue_name: input.venue_name || null,
    address: input.address || null,
    claimed: false,
    email_verified: true, // admin-created accounts skip email verification
    // Mobile DJs default to ALL 12 party types selected so they're bookable
    // for every event type immediately. Persisted to the DB (not just a UI
    // default) so the public booking form's event-type dropdown is populated.
    // Club DJs get none. Order matches the editor default in UpdateDjProfileClient.
    event_types: input.dj_type === 'mobile'
      ? 'weddings,corporate,birthday,anniversary,graduation,sweet16,quinceanera,mitzvah,reunion,holiday,school,community,other'
      : null,
  };

  const { error: profErr } = await admin
    .from('users')
    .update(updates as unknown as never)
    .eq('id', userId);

  if (profErr) {
    // Rollback: delete the auth user we just created
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    return { success: false, error: 'Profile update failed: ' + profErr.message };
  }

  revalidatePath('/admin');
  return {
    success: true,
    user_id: userId,
    placeholder_email: placeholderEmail,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// UPDATE USER — admin-update-user.js
// ─────────────────────────────────────────────────────────────────────────
export async function updateUserAction(input: UpdateUserInput): Promise<UpdateUserResult> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!input.user_id) return { success: false, error: 'user_id required' };
  if (!input.updates || typeof input.updates !== 'object') {
    return { success: false, error: 'updates object required' };
  }

  // Pull email out — lives on auth.users not public.users
  const emailRaw = (input.updates.email as string | undefined)?.trim().toLowerCase();
  const updates = { ...input.updates };
  delete updates.email;

  let emailUpdated = false;
  if (emailRaw !== undefined && emailRaw !== '') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      return { success: false, error: 'Email format invalid' };
    }

    // Check the new email isn't already on a different auth user
    try {
      const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const conflict = list.users.find(
        (u) => u.id !== input.user_id && (u.email || '').toLowerCase() === emailRaw
      );
      if (conflict) {
        return { success: false, error: 'That email is already in use by another account' };
      }
    } catch {
      // Non-fatal — let the update below surface a real conflict
    }

    const { error: emailErr } = await admin.auth.admin.updateUserById(input.user_id, {
      email: emailRaw,
      email_confirm: true,
    });
    if (emailErr) {
      return { success: false, error: 'Email update failed: ' + emailErr.message };
    }
    emailUpdated = true;
  }

  // Build patch from allowed fields only
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const patch: Record<string, any> = {};
  for (const k of ALLOWED_USER_FIELDS) {
    if (k in updates) {
      const v = updates[k];
      if (v === '' || v === undefined) patch[k] = null;
      else patch[k] = v;
    }
  }

  if (Object.keys(patch).length === 0) {
    if (emailUpdated) {
      revalidatePath('/admin');
      return { success: true, email_updated: true, email: emailRaw };
    }
    return { success: false, error: 'No allowed fields to update' };
  }

  // Slug uniqueness (if slug is being changed)
  if (patch.slug) {
    const { data: existing } = await admin
      .from('users')
      .select('id')
      .eq('slug', patch.slug)
      .limit(1);
    const existingRows = (existing || []) as Array<{ id: string }>;
    if (existingRows[0] && existingRows[0].id !== input.user_id) {
      return { success: false, error: 'That slug is already taken by another user' };
    }
  }

  const { data, error } = await admin
    .from('users')
    .update(patch as unknown as never)
    .eq('id', input.user_id)
    .select('*');

  if (error) return { success: false, error: 'Update failed: ' + error.message };
  const rows = (data || []) as Array<Record<string, unknown>>;
  if (rows.length === 0) return { success: false, error: 'User not found' };

  revalidatePath('/admin');
  return {
    success: true,
    user: rows[0],
    email_updated: emailUpdated,
    email: emailRaw,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// DELETE USER — admin-delete-user.js
// ─────────────────────────────────────────────────────────────────────────
export async function deleteUserAction(userId: string): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!userId) return { success: false, error: 'user_id required' };

  // Delete the auth user first; the public.users row should be deleted by
  // a CASCADE / trigger, but if not, do it explicitly.
  const { error: authErr } = await admin.auth.admin.deleteUser(userId);
  if (authErr) {
    return { success: false, error: 'Delete failed: ' + authErr.message };
  }

  // Defensive cleanup: delete the public.users row in case CASCADE didn't fire.
  await admin.from('users').delete().eq('id', userId).select();

  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// DISABLE / ENABLE USER — non-destructive alternative to delete.
// Disabling bans the auth user (they can't sign in) but keeps ALL their data;
// enabling lifts the ban. Uses Supabase's ban_duration under the hood.
// ─────────────────────────────────────────────────────────────────────────
export async function setUserDisabledAction(
  userId: string,
  disabled: boolean,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!userId) return { success: false, error: 'user_id required' };

  // ban_duration accepts a Go-style duration ('876000h' ≈ 100 years) to ban,
  // or the literal 'none' to lift a ban. Not in the generated TS type, so cast.
  const { error } = await admin.auth.admin.updateUserById(
    userId,
    { ban_duration: disabled ? '876000h' : 'none' } as unknown as { ban_duration: string },
  );
  if (error) return { success: false, error: 'Update failed: ' + error.message };

  // Banning only blocks sign-in; the public directory + profile read the users
  // table, so also flag the row so a disabled DJ drops out of the directory and
  // their public profile returns not-found until re-enabled.
  await admin
    .from('users')
    .update({ disabled } as unknown as never)
    .eq('id', userId);

  // When an admin DISABLES a DJ, warn the hosts of that DJ's UPCOMING bookings
  // so they can reach out and reconfirm. This is specifically an admin action —
  // it has nothing to do with a lapsed subscription (that never disables the
  // account or emails hosts). Best-effort: a mail failure never fails the
  // disable. Nothing is sent on ENABLE.
  if (disabled) {
    try {
      const { data: djRow } = await admin
        .from('users')
        .select('name, phone, email')
        .eq('id', userId)
        .maybeSingle<{ name: string | null; phone: string | null; email: string | null }>();
      const djName = (djRow?.name || '').trim() || 'your DJ';
      const djPhone = (djRow?.phone || '').trim();
      const djEmail = (djRow?.email || '').trim() || (await resolveUserEmail(userId)) || '';

      const todayStr = new Date().toISOString().slice(0, 10);
      const { data: upRows } = await admin
        .from('bookings')
        .select('id, event_date, venue_name, host_email, requester_id, requester_name, status')
        .eq('dj_id', userId)
        .gte('event_date', todayStr)
        .neq('status', 'cancelled')
        .order('event_date', { ascending: true });
      const bookings = (upRows as { id: string; event_date: string | null; venue_name: string | null; host_email: string | null; requester_id: string | null; requester_name: string | null; status: string | null }[] | null) || [];

      if (bookings.length && process.env.RESEND_API_KEY) {
        const resend = new Resend(process.env.RESEND_API_KEY);
        const contactBits = [
          djEmail ? `Email: <a href="mailto:${djEmail}">${djEmail}</a>` : '',
          djPhone ? `Phone: <a href="tel:${djPhone.replace(/[^0-9+]/g, '')}">${djPhone}</a>` : '',
        ].filter(Boolean).join(' · ') || 'their contact details on your original booking confirmation';

        for (const bk of bookings) {
          const to = (bk.host_email || '').trim() || (bk.requester_id ? (await resolveUserEmail(bk.requester_id)) : null);
          if (!to) continue;
          const dateStr = bk.event_date
            ? new Date(`${bk.event_date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
            : '';
          const name = (bk.requester_name || '').trim().split(' ')[0] || 'there';
          const where = (bk.venue_name || '').trim();
          const html = emailTemplate(
            `<h1 style="margin:0 0 10px;font-size:20px;color:#111;">Please reconfirm your upcoming event</h1>
<p style="margin:0 0 12px;color:#333;font-size:15px;line-height:1.6;">Hi ${name}, the account for <strong>${djName}</strong> on Global DJ Connect is <strong>currently disabled</strong>. This affects your upcoming event${dateStr ? ` on <strong>${dateStr}</strong>` : ''}${where ? ` at ${where}` : ''}.</p>
<p style="margin:0 0 12px;color:#333;font-size:15px;line-height:1.6;">Please reach out to ${djName} directly to reconfirm that your event is still going ahead:</p>
<p style="margin:0 0 12px;color:#111;font-size:15px;line-height:1.6;">${contactBits}</p>
<p style="margin:0;color:#777;font-size:12.5px;line-height:1.6;">This is an account status notice from Global DJ Connect — it is not about any payment.</p>`,
          );
          try {
            await resend.emails.send({
              from: FROM,
              to,
              subject: `Please reconfirm your upcoming event${dateStr ? ` — ${dateStr}` : ''}`,
              html,
            });
          } catch { /* non-fatal — keep notifying the rest */ }
        }
      }
    } catch { /* non-fatal — the disable itself already succeeded */ }
  }

  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// REACTIVATE a self-deleted account. A user who self-deletes is soft-deleted
// (users.deletion_requested_at set, disabled = true, auth banned) for 90 days.
// This lets an admin undo that before the purge cron removes it: lift the ban,
// clear the flag, and re-enable the row so the account is live again.
// ─────────────────────────────────────────────────────────────────────────
export async function reactivateUserAction(userId: string): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!userId) return { success: false, error: 'user_id required' };

  // Lift the auth ban so they can sign in again.
  const { error: banErr } = await admin.auth.admin.updateUserById(
    userId,
    { ban_duration: 'none' } as unknown as { ban_duration: string },
  );
  if (banErr) return { success: false, error: 'Reactivate failed: ' + banErr.message };

  // Clear the deletion flag + bring the profile back online, and set the
  // one-time notice so the user sees a "reactivated" banner on their next login.
  const { data: nameRow } = await admin
    .from('users')
    .select('name')
    .eq('id', userId)
    .maybeSingle<{ name: string | null }>();

  const { error } = await admin
    .from('users')
    .update({ deletion_requested_at: null, disabled: false, reactivated_notice: true } as unknown as never)
    .eq('id', userId);
  if (error) return { success: false, error: 'Reactivate failed: ' + error.message };

  // Email the user now (flags are cleared, so resolveUserEmail returns the
  // real address). Best-effort — a mail failure never fails the reactivation.
  try {
    const email = await resolveUserEmail(userId);
    const resendKey = process.env.RESEND_API_KEY;
    if (email && resendKey) {
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://globaldjconnect.com';
      const html = emailTemplate(`
        <p>Hi${nameRow?.name ? ` ${escHtml(nameRow.name)}` : ''},</p>
        <p>Good news — your Global DJ Connect account has been <strong>reactivated</strong>. Your profile is back online and everything is right where you left it.</p>
        <p>You can sign in any time at <a href="${siteUrl}/login">${siteUrl.replace(/^https?:\/\//, '')}/login</a>.</p>
        <p>Welcome back!</p>
      `);
      await new Resend(resendKey).emails.send({
        from: FROM,
        to: email,
        subject: 'Your Global DJ Connect account has been reactivated',
        html,
      });
    }
  } catch (e) {
    console.error('[reactivateUserAction] email failed', e);
  }

  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// LIST EMAILS — admin-list-emails.js
// Returns an array of { id, email } for all auth users, used to display
// emails alongside the user list in the admin panel.
// ─────────────────────────────────────────────────────────────────────────
export async function listEmailsAction(): Promise<{ users: { id: string; email: string }[] }> {
  await requireAdmin();
  const admin = createAdminClient();

  const result: { id: string; email: string }[] = [];
  try {
    // Pagination: pull pages of 1000 until empty, up to a reasonable cap.
    let page = 1;
    while (page <= 5) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) break;
      if (!data.users.length) break;
      for (const u of data.users) {
        result.push({ id: u.id, email: u.email || '' });
      }
      if (data.users.length < 1000) break;
      page++;
    }
  } catch (e) {
    console.error('listEmailsAction error:', e);
  }

  return { users: result };
}

// ─────────────────────────────────────────────────────────────────────────
// GET ONE USER EMAIL — admin-get-user-email.js
// ─────────────────────────────────────────────────────────────────────────
export async function getUserEmailAction(
  userId: string
): Promise<{ email: string | null; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error || !data?.user) return { email: null, error: error?.message || 'Not found' };
    return { email: data.user.email || null };
  } catch (e) {
    return { email: null, error: (e as Error).message };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// LIST CLAIMS — admin-list-claims.js
// ─────────────────────────────────────────────────────────────────────────
export async function listClaimsAction(
  status: 'pending' | 'approved' | 'rejected' | 'all' = 'pending'
): Promise<{ claims: ClaimRow[]; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  let query = admin
    .from('profile_claims')
    .select('*')
    .order('created_at', { ascending: false });
  if (status !== 'all') query = query.eq('status', status);

  const { data, error } = await query;
  if (error) return { claims: [], error: error.message };
  return { claims: (data as ClaimRow[]) || [] };
}

// ─────────────────────────────────────────────────────────────────────────
// APPROVE CLAIM — admin-approve-claim.js
// ─────────────────────────────────────────────────────────────────────────
export async function approveClaimAction(
  claimId: string,
  reviewedNotes: string,
  siteBase: string
): Promise<{ success: boolean; message?: string; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!claimId) return { success: false, error: 'claim_id required' };

  // Fetch the claim
  const { data: claim, error: claimErr } = await admin
    .from('profile_claims')
    .select('*')
    .eq('id', claimId)
    .single<ClaimRow>();
  if (claimErr || !claim) return { success: false, error: 'Claim not found' };
  if (claim.status !== 'pending') {
    return { success: false, error: `Claim is not pending (status: ${claim.status})` };
  }
  if (!claim.target_user_id) return { success: false, error: 'Claim has no target user' };

  const newEmail = (claim.claimant_email || '').toLowerCase().trim();
  if (!newEmail) return { success: false, error: 'Claim has no claimant email' };

  // Check email isn't already on a different user
  try {
    const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
    const conflict = list.users.find(
      (u) => u.id !== claim.target_user_id && (u.email || '').toLowerCase() === newEmail
    );
    if (conflict) {
      return { success: false, error: 'That email is already registered to another account.' };
    }
  } catch {
    // non-fatal
  }

  // Swap email on auth user (auto-confirmed)
  const { error: emailErr } = await admin.auth.admin.updateUserById(claim.target_user_id, {
    email: newEmail,
    email_confirm: true,
  });
  if (emailErr) {
    return { success: false, error: 'Failed to update email: ' + emailErr.message };
  }

  // Mark user claimed
  await admin.from('users').update({ claimed: true } as unknown as never).eq('id', claim.target_user_id);

  // Mark claim approved
  await admin
    .from('profile_claims')
    .update({
      status: 'approved',
      reviewed_at: new Date().toISOString(),
      reviewed_notes: reviewedNotes || null,
    } as unknown as never)
    .eq('id', claim.id);

  // Fetch target profile for the email
  const { data: targetProfile } = await admin
    .from('users')
    .select('name, venue_name, slug, role')
    .eq('id', claim.target_user_id)
    .single<{ name: string | null; venue_name: string | null; slug: string | null; role: string }>();

  // Generate a one-time password-setup token (24h)
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const { error: tokenErr } = await admin
    .from('password_setup_tokens')
    .insert({
      token,
      user_id: claim.target_user_id,
      email: newEmail,
      expires_at: expiresAt,
    } as unknown as never);

  let emailSent = false;
  if (!tokenErr) {
    const setPasswordLink = `${siteBase}/set-password?token=${encodeURIComponent(token)}`;
    // Send the "Profile Claimed" email via the existing send-email route
    try {
      const emailRes = await fetch(`${siteBase}/api/send-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-secret': process.env.CRON_SECRET || '' },
        body: JSON.stringify({
          type: 'profile_claimed',
          email: newEmail,
          name: targetProfile?.name || null,
          bizName: targetProfile?.venue_name || targetProfile?.name || null,
          slug: targetProfile?.slug || null,
          setPasswordLink,
        }),
      });
      emailSent = emailRes.ok;
    } catch (e) {
      console.error('approveClaimAction: send-email error', e);
    }
  }

  revalidatePath('/admin');
  return {
    success: true,
    message: emailSent
      ? `Claim approved. Profile-claimed email sent to ${newEmail}.`
      : 'Claim approved, but the email send may have failed. Check logs.',
  };
}

// ─────────────────────────────────────────────────────────────────────────
// REJECT CLAIM — admin-reject-claim.js
// ─────────────────────────────────────────────────────────────────────────
export async function rejectClaimAction(
  claimId: string,
  reviewedNotes: string
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!claimId) return { success: false, error: 'claim_id required' };
  if (!reviewedNotes?.trim()) return { success: false, error: 'Reason required' };

  const { error } = await admin
    .from('profile_claims')
    .update({
      status: 'rejected',
      reviewed_at: new Date().toISOString(),
      reviewed_notes: reviewedNotes,
    } as unknown as never)
    .eq('id', claimId)
    .eq('status', 'pending');

  if (error) return { success: false, error: error.message };

  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// GRANT FREE ACCESS (comp) — sets a tier + an explicit expiry date on a user.
// This is admin-issued complimentary access, read by the access module
// alongside any Stripe subscription; effective access is the higher of the
// two. Admin picks the exact expiration date (any future date). Granting
// again replaces the previous grant.
// ─────────────────────────────────────────────────────────────────────────
export async function grantCompAction(input: {
  user_id: string;
  tier: number;
  expires_at: string; // ISO date/datetime the access should end
}): Promise<{ success: boolean; expires_at?: string; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!input.user_id) return { success: false, error: 'user_id required' };
  // Comp tier can be any real paid tier (1=Starter … 4=Enterprise).
  const tier = [1, 2, 3, 4].includes(input.tier) ? input.tier : 1;

  // Parse + validate the chosen date. Accept a YYYY-MM-DD (from a date input)
  // or a full ISO string. Store end-of-day so "expires Aug 15" means access
  // lasts through Aug 15.
  if (!input.expires_at) return { success: false, error: 'Pick an expiration date.' };
  let end: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(input.expires_at)) {
    end = new Date(`${input.expires_at}T23:59:59`);
  } else {
    end = new Date(input.expires_at);
  }
  if (isNaN(end.getTime())) return { success: false, error: 'Invalid date.' };
  if (end.getTime() <= Date.now()) return { success: false, error: 'Pick a future date.' };

  const expiresAt = end.toISOString();

  const { error } = await admin
    .from('users')
    .update({
      comp_tier: tier,
      comp_expires_at: expiresAt,
      comp_source: 'admin',
    } as unknown as never)
    .eq('id', input.user_id);

  if (error) return { success: false, error: error.message };

  revalidatePath('/admin');
  return { success: true, expires_at: expiresAt };
}

// ─────────────────────────────────────────────────────────────────────────
// CLEAR FREE ACCESS (comp) — removes an admin/code comp grant from a user.
// Their Stripe subscription (if any) is untouched.
// ─────────────────────────────────────────────────────────────────────────
export async function clearCompAction(input: {
  user_id: string;
}): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();

  if (!input.user_id) return { success: false, error: 'user_id required' };

  const { error } = await admin
    .from('users')
    .update({
      comp_tier: null,
      comp_expires_at: null,
      comp_source: null,
    } as unknown as never)
    .eq('id', input.user_id);

  if (error) return { success: false, error: error.message };

  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// CONTRACT USAGE — read + admin override of the "contracts used this cycle"
// count. The used count is derived live from signed bookings (lib/contractQuota)
// with no counter column, so to let an admin correct it we store a flat offset
// (users.contract_usage_adjustment) that is added to the derived count. Only
// meaningful for DJs with a live allowance (subscribed, comp, or promo) — a
// free/lapsed DJ has a 0 quota and no meter.
// ─────────────────────────────────────────────────────────────────────────

export interface ContractUsageInfo {
  eligible: boolean;   // has a live allowance (quota > 0) — else nothing to edit
  quota: number;
  used: number;        // derived + adjustment (what the DJ sees)
  rawUsed: number;     // derived from signed bookings alone
  adjustment: number;  // the stored offset
  remaining: number;
  cycleEnd: string | null;
}

async function readUsage(
  admin: SupabaseClient,
  userId: string,
): Promise<ContractUsageInfo> {
  const { data: row } = await admin
    .from('users')
    .select(ACCESS_COLS)
    .eq('id', userId)
    .maybeSingle();
  const access = (row || {}) as unknown as AccessFields;
  const quota = contractQuotaFor(access);
  if (quota <= 0) {
    return { eligible: false, quota: 0, used: 0, rawUsed: 0, adjustment: 0, remaining: 0, cycleEnd: null };
  }
  const u = await getContractUsage(admin, userId, access);
  return {
    eligible: true,
    quota: u.quota,
    used: u.used,
    rawUsed: u.rawUsed,
    adjustment: u.adjustment,
    remaining: u.remaining,
    cycleEnd: u.cycleEnd,
  };
}

// Read a DJ's current contract-usage state for the admin modal.
export async function getContractUsageAction(input: {
  user_id: string;
}): Promise<{ success: boolean; usage?: ContractUsageInfo; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;
  if (!input.user_id) return { success: false, error: 'user_id required' };
  try {
    return { success: true, usage: await readUsage(admin, input.user_id) };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Failed to read usage' };
  }
}

// Set a DJ's "used this cycle" to an exact number. We translate the target into
// an offset over the live-derived count (adjustment = target − rawUsed) so the
// displayed used lands on `used` even as new contracts get signed. Only the
// USED count is editable here — the ALLOWED number (quota) comes from the tier.
export async function setContractUsageAction(input: {
  user_id: string;
  used: number;
}): Promise<{ success: boolean; usage?: ContractUsageInfo; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient() as unknown as SupabaseClient;
  if (!input.user_id) return { success: false, error: 'user_id required' };

  const current = await readUsage(admin, input.user_id);
  if (!current.eligible) {
    return { success: false, error: 'This DJ has no active plan, comp, or promo — there’s no contract allowance to adjust.' };
  }

  const target = Math.trunc(Number(input.used));
  if (!Number.isFinite(target) || target < 0) {
    return { success: false, error: 'Enter a whole number of 0 or more.' };
  }
  if (target > current.quota) {
    return { success: false, error: `Used can’t exceed the plan’s allowance of ${current.quota}.` };
  }

  // Offset over the live-derived count. used = max(0, rawUsed + adjustment),
  // so adjustment = target − rawUsed (may be negative to free slots back).
  const adjustment = target - current.rawUsed;

  const { error } = await admin
    .from('users')
    .update({ contract_usage_adjustment: adjustment } as unknown as never)
    .eq('id', input.user_id);
  if (error) return { success: false, error: error.message };

  revalidatePath('/admin');
  return { success: true, usage: await readUsage(admin, input.user_id) };
}

// ─────────────────────────────────────────────────────────────────────────
// DJ BOOKING DISCOUNTS + PAYMENT METHODS (admin view of a DJ's own settings)
//
// A DJ's sale, promo codes and date exclusions live in users.booking_settings
// (a JSON-stringified object); the payment rails they accept live in
// users.payment_methods, and card availability is users.stripe_connect_ready.
// These let the admin read all of that for any DJ and edit the discount portion
// in place from the Edit Account modal — mirroring /api/dj/discounts, but admin
// -gated and targeting an arbitrary user.
// ─────────────────────────────────────────────────────────────────────────

const DISCOUNT_KEYS = ['promo_codes', 'sale', 'sale_history', 'exclusions'] as const;
type DiscountKey = (typeof DISCOUNT_KEYS)[number];

function parseBookingSettingsRaw(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return { ...(raw as Record<string, unknown>) };
  if (typeof raw === 'string' && raw.trim()) {
    try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
  }
  return {};
}

export interface DjPayDiscountInfo {
  // Discount portion of booking_settings.
  promo_codes: unknown[];
  sale: Record<string, unknown>;
  sale_history: unknown[];
  exclusions: unknown[];
  rate_currency: string;
  // Payment rails.
  payment_methods: unknown[];
  stripe_connect_ready: boolean;
  // Current public profile banner (so the admin modal can show it).
  banner_url: string | null;
}

// Read a DJ's discount settings + accepted payment methods for the admin modal.
export async function getDjPayDiscountAction(input: {
  user_id: string;
}): Promise<{ success: boolean; info?: DjPayDiscountInfo; error?: string }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const admin = untyped(createAdminClient());
  const { data, error } = await admin
    .from('users')
    .select('booking_settings, payment_methods, stripe_connect_ready, banner_url')
    .eq('id', input.user_id)
    .maybeSingle();
  if (error) return { success: false, error: error.message };
  const row = (data as Record<string, unknown> | null) || {};
  const settings = parseBookingSettingsRaw(row.booking_settings);
  return {
    success: true,
    info: {
      promo_codes: Array.isArray(settings.promo_codes) ? (settings.promo_codes as unknown[]) : [],
      sale: (settings.sale && typeof settings.sale === 'object') ? (settings.sale as Record<string, unknown>) : {},
      sale_history: Array.isArray(settings.sale_history) ? (settings.sale_history as unknown[]) : [],
      exclusions: Array.isArray(settings.exclusions) ? (settings.exclusions as unknown[]) : [],
      rate_currency: typeof settings.rate_currency === 'string' ? settings.rate_currency : 'USD',
      payment_methods: Array.isArray(row.payment_methods) ? (row.payment_methods as unknown[]) : [],
      stripe_connect_ready: row.stripe_connect_ready === true,
      banner_url: typeof row.banner_url === 'string' ? row.banner_url : null,
    },
  };
}

// Merge the discount portion (any of promo_codes / sale / sale_history /
// exclusions) into a DJ's booking_settings, leaving every other setting intact.
// Stored as a JSON string to match how the rest of the app writes this column.
export async function setDjDiscountsAction(input: {
  user_id: string;
  patch: Partial<Record<DiscountKey, unknown>>;
}): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const admin = untyped(createAdminClient());
  const { data, error: readErr } = await admin
    .from('users')
    .select('booking_settings')
    .eq('id', input.user_id)
    .maybeSingle();
  if (readErr) return { success: false, error: readErr.message };

  const before = parseBookingSettingsRaw((data as { booking_settings?: unknown } | null)?.booking_settings);
  const after: Record<string, unknown> = { ...before };
  let touched = false;
  for (const k of DISCOUNT_KEYS) {
    if (input.patch && k in input.patch) { after[k] = input.patch[k]; touched = true; }
  }
  if (!touched) return { success: false, error: 'Nothing to save.' };

  const { error } = await admin
    .from('users')
    .update({ booking_settings: JSON.stringify(after) } as unknown as never)
    .eq('id', input.user_id);
  if (error) return { success: false, error: error.message };

  revalidatePath('/admin');
  return { success: true };
}

// Cancel a DJ's paid Stripe subscription (admin). Cancels at period end by
// default so they keep access through what they already paid for; pass
// immediate:true to end it now. Reads the stored stripe_subscription_id.
export async function cancelUserSubscriptionAction(input: {
  user_id: string;
  immediate?: boolean;
}): Promise<{ success: boolean; error?: string; canceledAt?: string | null }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const admin = untyped(createAdminClient());
  const { data, error } = await admin
    .from('users')
    .select('stripe_subscription_id, sub_status')
    .eq('id', input.user_id)
    .maybeSingle();
  if (error) return { success: false, error: error.message };
  const subId = (data as { stripe_subscription_id?: string } | null)?.stripe_subscription_id;
  if (!subId) return { success: false, error: 'This account has no Stripe subscription on file.' };

  try {
    const stripe = getStripe();
    if (input.immediate) {
      await stripe.subscriptions.cancel(subId);
      // Reflect immediately in our row; the webhook will also fire.
      await admin.from('users').update({ sub_status: 'canceled', cancel_at_period_end: false } as unknown as never).eq('id', input.user_id);
      return { success: true, canceledAt: new Date().toISOString() };
    }
    const sub = await stripe.subscriptions.update(subId, { cancel_at_period_end: true });
    await admin.from('users').update({ cancel_at_period_end: true } as unknown as never).eq('id', input.user_id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cpe = (sub as any).current_period_end as number | undefined;
    revalidatePath('/admin');
    return { success: true, canceledAt: cpe ? new Date(cpe * 1000).toISOString() : null };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Stripe cancel failed' };
  }
}

// Set a user's login password directly (admin reset). Uses the service-role
// auth admin API — no email link, the new password works immediately.
export async function setUserPasswordAction(input: {
  user_id: string;
  password: string;
}): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const pw = (input.password || '').trim();
  if (pw.length < 8) return { success: false, error: 'Password must be at least 8 characters.' };
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { error } = await admin.auth.admin.updateUserById(input.user_id, { password: pw });
  if (error) return { success: false, error: error.message };
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// DJ BOOKING SETTINGS (admin read-only summary)
//
// A flat, readable list of the key booking-config values from the DJ's
// users.booking_settings JSON (rates, deposit, capacity, windows, packages,
// add-ons, rider/guest list, equipment), formatted server-side so the modal
// just renders label/value rows.
// ─────────────────────────────────────────────────────────────────────────

// The editable booking-config values the admin can change here. Numbers come
// back as numbers (or null), toggles as booleans, text as strings. The complex
// editors (packages, add-ons, rider builder, per-day calendar) stay the DJ's —
// only the scalar config lives here.
// Unified, TYPE-AWARE booking config. The DJ stores several of these under
// different keys per dj_type — the admin shouldn't have to know which:
//   window_months     → booking_window_months (club) / mob_booking_window (mobile)
//   bookings_per_day   → club_bookings_per_day (club) / mob_bookings_per_day (mobile)
//   deposit_pct        → club_deposit_pct (club)      / mob_deposit_pct (mobile)
//   partial_fill       → club_partial_fill (club)     / mob_partial_fill (mobile)
// require_contract, tax_enabled, tax_pct are shared keys. Rates + equipment are
// club-only and shown on their own tab; packages are the mobile equivalent.
export interface DjBookingSettingsData {
  dj_type: string;
  booking_enabled: boolean;
  rate_currency: string;
  // Settings tab (mirrors the DJ Settings page; type-aware keys resolved below).
  window_months: number | null;
  bookings_per_day: number | null;
  deposit_pct: number | null;
  require_contract: boolean;
  tax_enabled: boolean;
  tax_pct: number | null;
  partial_fill: boolean;
  // Rates + equipment tab (club / bar).
  global_rate_type: string;        // 'flat' | 'hourly' | 'offers'
  rate_with_system: number | null;
  rate_with_decks: number | null;
  rate_no_equip: number | null;
  rate_hourly_with_system: number | null;
  rate_hourly_with_decks: number | null;
  rate_hourly_no_equip: number | null;
  equip: 'full' | 'decks' | 'none' | '';
  rider_enabled: boolean;
  guestlist_enabled: boolean;
  // Mobile packages, round-tripped whole so edits to title/prices preserve
  // every other field (photos, details, cocktail config, etc.). Flattened from
  // the stored independent (v2) model into a display record: 'general' first,
  // then every pulled-out event type → its own package list. Written back by
  // reconstructing the independent shape, so booker-facing resolution is
  // preserved exactly.
  mob_packages: Record<string, Array<Record<string, unknown>>>;
  // Human label for each mob_packages key (e.g. 'weddings' → 'Weddings',
  // custom keys → the DJ's own label), so the admin shows real event-type names.
  event_type_labels: Record<string, string>;
  // Mobile add-ons, round-tripped whole (title/price/active editable; photo +
  // details preserved).
  mob_addons: Array<Record<string, unknown>>;
  // Read-only context (discount summary).
  packages_summary: string;
  addons_count: number;
  sale_percent: number;
  promo_count: number;
}

function numOrNull(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

export async function getDjBookingSettingsAction(input: {
  user_id: string;
}): Promise<{ success: boolean; data?: DjBookingSettingsData; error?: string }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const admin = untyped(createAdminClient());
  const { data, error } = await admin
    .from('users')
    .select('booking_settings, dj_type, mob_custom_event_types')
    .eq('id', input.user_id)
    .maybeSingle();
  if (error) return { success: false, error: error.message };
  const row = (data as Record<string, unknown> | null) || {};
  const s = parseBookingSettingsRaw(row.booking_settings);

  // Packages are stored in the independent (v2) model { general, overrides }.
  // Flatten to a display record { general, <type>: [...], ... } so the admin
  // shows EVERY event type that has its own packages, not just General. (Reading
  // the raw object instead would show only 'general' and treat 'overrides' as an
  // empty array.) The write path reconstructs the independent shape.
  const norm = normalizeToIndependent(
    (s.mob_packages && typeof s.mob_packages === 'object') ? s.mob_packages as Record<string, unknown> : null,
  );
  const flatPacks: Record<string, Array<Record<string, unknown>>> = {
    general: norm.general as Array<Record<string, unknown>>,
  };
  for (const [k, v] of Object.entries(norm.overrides)) {
    flatPacks[k] = v as Array<Record<string, unknown>>;
  }
  const custom = Array.isArray(row.mob_custom_event_types) ? (row.mob_custom_event_types as CustomEventType[]) : [];
  const eventTypeLabels: Record<string, string> = { general: 'General' };
  for (const k of Object.keys(flatPacks)) {
    if (k !== 'general') eventTypeLabels[k] = mobEventLabel(k, custom);
  }
  const packCounts = Object.entries(flatPacks)
    .map(([k, v]) => `${eventTypeLabels[k] || k}: ${Array.isArray(v) ? v.length : 0}`)
    .filter((x) => !x.endsWith(': 0'));
  const sale = (s.sale && typeof s.sale === 'object') ? s.sale as { percent?: number } : {};
  const isMobile = (row.dj_type as string) === 'mobile';

  return {
    success: true,
    data: {
      dj_type: (row.dj_type as string) || '',
      booking_enabled: s.booking_enabled === true,
      rate_currency: typeof s.rate_currency === 'string' ? s.rate_currency : 'USD',
      // Type-aware reads.
      window_months: numOrNull(isMobile ? s.mob_booking_window : s.booking_window_months),
      bookings_per_day: numOrNull(isMobile ? s.mob_bookings_per_day : s.club_bookings_per_day),
      deposit_pct: numOrNull(isMobile ? s.mob_deposit_pct : s.club_deposit_pct),
      require_contract: s.require_contract === true,
      tax_enabled: s.tax_enabled === true,
      tax_pct: numOrNull(s.tax_pct),
      partial_fill: isMobile ? s.mob_partial_fill === true : s.club_partial_fill === true,
      // Rates + equipment (club).
      global_rate_type: (s.global_rate_type as string) || 'flat',
      rate_with_system: numOrNull(s.rate_with_system),
      rate_with_decks: numOrNull(s.rate_with_decks),
      rate_no_equip: numOrNull(s.rate_no_equip),
      rate_hourly_with_system: numOrNull(s.rate_hourly_with_system),
      rate_hourly_with_decks: numOrNull(s.rate_hourly_with_decks),
      rate_hourly_no_equip: numOrNull(s.rate_hourly_no_equip),
      equip: s.equip_full ? 'full' : s.equip_decks ? 'decks' : s.equip_none ? 'none' : '',
      rider_enabled: s.rider_enabled === true,
      guestlist_enabled: s.guestlist_enabled === true,
      mob_packages: flatPacks,
      event_type_labels: eventTypeLabels,
      mob_addons: Array.isArray(s.mob_addons) ? (s.mob_addons as Array<Record<string, unknown>>) : [],
      packages_summary: packCounts.length ? packCounts.join(', ') : 'None',
      addons_count: Array.isArray(s.mob_addons) ? s.mob_addons.length : 0,
      sale_percent: typeof sale.percent === 'number' ? sale.percent : 0,
      promo_count: Array.isArray(s.promo_codes) ? s.promo_codes.length : 0,
    },
  };
}

// Save the admin-editable booking-config scalars back into booking_settings,
// leaving every other setting (packages, calendar, discounts, rider) intact.
export async function setDjBookingSettingsAction(input: {
  user_id: string;
  patch: Partial<DjBookingSettingsData>;
}): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const admin = untyped(createAdminClient());
  const { data, error: readErr } = await admin
    .from('users')
    .select('booking_settings, dj_type')
    .eq('id', input.user_id)
    .maybeSingle();
  if (readErr) return { success: false, error: readErr.message };

  const dataRow = (data as { booking_settings?: unknown; dj_type?: string } | null) || {};
  const after = parseBookingSettingsRaw(dataRow.booking_settings);
  const isMobile = dataRow.dj_type === 'mobile';
  const p = input.patch || {};

  const numOrNullIn = (v: unknown) => (v == null ? null : Number(v));

  if ('booking_enabled' in p) after.booking_enabled = !!p.booking_enabled;
  if ('rate_currency' in p) after.rate_currency = String(p.rate_currency || 'USD').toUpperCase();

  // Type-aware writes: each unified field goes to the right per-type key.
  if ('window_months' in p) {
    if (isMobile) after.mob_booking_window = numOrNullIn(p.window_months);
    else after.booking_window_months = numOrNullIn(p.window_months);
  }
  if ('bookings_per_day' in p) {
    if (isMobile) after.mob_bookings_per_day = numOrNullIn(p.bookings_per_day);
    else after.club_bookings_per_day = numOrNullIn(p.bookings_per_day);
  }
  if ('deposit_pct' in p) {
    if (isMobile) after.mob_deposit_pct = numOrNullIn(p.deposit_pct);
    else after.club_deposit_pct = numOrNullIn(p.deposit_pct);
  }
  if ('partial_fill' in p) {
    if (isMobile) after.mob_partial_fill = !!p.partial_fill;
    else after.club_partial_fill = !!p.partial_fill;
  }
  if ('require_contract' in p) after.require_contract = !!p.require_contract;
  if ('tax_enabled' in p) after.tax_enabled = !!p.tax_enabled;
  if ('tax_pct' in p) after.tax_pct = numOrNullIn(p.tax_pct);

  // Rates + equipment (club).
  if ('global_rate_type' in p) {
    after.global_rate_type = p.global_rate_type || 'flat';
    after.allow_offers = p.global_rate_type === 'offers';
  }
  const rateKeys: (keyof DjBookingSettingsData)[] = [
    'rate_with_system', 'rate_with_decks', 'rate_no_equip',
    'rate_hourly_with_system', 'rate_hourly_with_decks', 'rate_hourly_no_equip',
  ];
  for (const k of rateKeys) {
    if (k in p) after[k] = numOrNullIn(p[k]);
  }
  if ('rider_enabled' in p) after.rider_enabled = !!p.rider_enabled;
  if ('guestlist_enabled' in p) after.guestlist_enabled = !!p.guestlist_enabled;
  // Mobile packages — the client edits a flattened display record
  // { general, <eventType>: [...] }. Reconstruct the stored independent (v2)
  // shape { model:'independent', general, overrides } so booker-facing
  // resolution is preserved. 'general' is the base list; every other key is a
  // pulled-out event type's own list.
  if ('mob_packages' in p && p.mob_packages && typeof p.mob_packages === 'object') {
    const flat = p.mob_packages as Record<string, Array<Record<string, unknown>>>;
    const general = Array.isArray(flat.general) ? (flat.general as Pkg[]) : [];
    const overrides: Record<string, Pkg[]> = {};
    for (const [k, v] of Object.entries(flat)) {
      if (k !== 'general' && Array.isArray(v)) overrides[k] = v as Pkg[];
    }
    const independent: MobPackagesIndependent = serializeIndependent({ model: 'independent', general, overrides });
    after.mob_packages = independent as unknown as Record<string, unknown>;
  }
  if ('mob_addons' in p && Array.isArray(p.mob_addons)) {
    after.mob_addons = p.mob_addons;
  }
  // Equipment is three mutually-exclusive booleans.
  if ('equip' in p) {
    after.equip_full = p.equip === 'full';
    after.equip_decks = p.equip === 'decks';
    after.equip_none = p.equip === 'none';
  }

  const { error } = await admin
    .from('users')
    .update({ booking_settings: JSON.stringify(after) } as unknown as never)
    .eq('id', input.user_id);
  if (error) return { success: false, error: error.message };

  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// DJ BILLING (admin read-only view of a DJ's billing/subscription state)
//
// Combines what's stored on the users row (tier, status, period, Stripe ids,
// Connect state, currency) with a live Stripe lookup of the card on file and
// the current subscription, when a Stripe customer exists. All Stripe calls are
// defensive — missing keys or ids just leave those fields blank.
// ─────────────────────────────────────────────────────────────────────────

export interface DjBillingInfo {
  sub_tier: number | null;
  sub_status: string | null;
  sub_period_start: string | null;
  sub_period_end: string | null;
  cancel_at_period_end: boolean | null;
  comp_tier: number | null;
  comp_expires_at: string | null;
  comp_source: string | null;
  rate_currency: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_connect_id: string | null;
  stripe_connect_ready: boolean | null;
  // Live Stripe (best-effort).
  card_brand: string | null;
  card_last4: string | null;
  card_exp: string | null;         // "MM/YYYY"
  live_status: string | null;      // subscription.status from Stripe
  live_period_end: string | null;  // ISO
  live_cancel_at_period_end: boolean | null;
  stripe_error: string | null;     // populated if the live lookup failed
}

export async function getDjBillingAction(input: {
  user_id: string;
}): Promise<{ success: boolean; info?: DjBillingInfo; error?: string }> {
  await requireAdmin();
  if (!input.user_id) return { success: false, error: 'user_id required' };
  const admin = untyped(createAdminClient());
  const { data, error } = await admin
    .from('users')
    .select('sub_tier, sub_status, sub_period_start, sub_period_end, cancel_at_period_end, comp_tier, comp_expires_at, comp_source, rate_currency, stripe_customer_id, stripe_subscription_id, stripe_connect_id, stripe_connect_ready')
    .eq('id', input.user_id)
    .maybeSingle();
  if (error) return { success: false, error: error.message };
  const r = (data as Record<string, unknown> | null) || {};

  const info: DjBillingInfo = {
    sub_tier: (r.sub_tier as number) ?? null,
    sub_status: (r.sub_status as string) ?? null,
    sub_period_start: (r.sub_period_start as string) ?? null,
    sub_period_end: (r.sub_period_end as string) ?? null,
    cancel_at_period_end: (r.cancel_at_period_end as boolean) ?? null,
    comp_tier: (r.comp_tier as number) ?? null,
    comp_expires_at: (r.comp_expires_at as string) ?? null,
    comp_source: (r.comp_source as string) ?? null,
    rate_currency: (r.rate_currency as string) ?? null,
    stripe_customer_id: (r.stripe_customer_id as string) ?? null,
    stripe_subscription_id: (r.stripe_subscription_id as string) ?? null,
    stripe_connect_id: (r.stripe_connect_id as string) ?? null,
    stripe_connect_ready: (r.stripe_connect_ready as boolean) ?? null,
    card_brand: null, card_last4: null, card_exp: null,
    live_status: null, live_period_end: null, live_cancel_at_period_end: null,
    stripe_error: null,
  };

  // Live lookup — card on file + current subscription. Best-effort.
  if (info.stripe_customer_id) {
    try {
      const stripe = getStripe();
      // Card on file: the customer's default payment method, else the first card.
      const cust = await stripe.customers.retrieve(info.stripe_customer_id, {
        expand: ['invoice_settings.default_payment_method'],
      });
      if (cust && !('deleted' in cust && cust.deleted)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let pm: any = (cust as any).invoice_settings?.default_payment_method;
        if (pm && typeof pm === 'string') pm = await stripe.paymentMethods.retrieve(pm);
        if (!pm) {
          const list = await stripe.paymentMethods.list({ customer: info.stripe_customer_id, type: 'card', limit: 1 });
          pm = list.data[0];
        }
        if (pm?.card) {
          info.card_brand = pm.card.brand ?? null;
          info.card_last4 = pm.card.last4 ?? null;
          info.card_exp = pm.card.exp_month && pm.card.exp_year
            ? `${String(pm.card.exp_month).padStart(2, '0')}/${pm.card.exp_year}`
            : null;
        }
      }
      if (info.stripe_subscription_id) {
        const sub = await stripe.subscriptions.retrieve(info.stripe_subscription_id);
        info.live_status = sub.status ?? null;
        info.live_cancel_at_period_end = sub.cancel_at_period_end ?? null;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cpe = (sub as any).current_period_end as number | undefined;
        info.live_period_end = cpe ? new Date(cpe * 1000).toISOString() : null;
      }
    } catch (e) {
      info.stripe_error = e instanceof Error ? e.message : 'Stripe lookup failed';
    }
  }

  return { success: true, info };
}

// ─────────────────────────────────────────────────────────────────────────
// COMP CODES — platform "Subscription Promotions" v1 (comp codes only).
// A code grants free access (tier for N months) when a DJ redeems it; no card,
// no Stripe. Redemption itself happens in /api/comp-codes/redeem — these
// actions are the ADMIN side: create / list / deactivate.
// ─────────────────────────────────────────────────────────────────────────

export interface CompCodeRow {
  id: string;
  code: string;
  grant_tier: number;
  months: number;
  expires_at: string | null;
  max_uses: number | null;
  uses_count: number;
  active: boolean;
  note: string | null;
  created_at: string;
}

export async function listCompCodesAction(): Promise<{ codes: CompCodeRow[]; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  const { data, error } = await admin
    .from('comp_codes')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) return { codes: [], error: error.message };
  return { codes: (data as CompCodeRow[]) || [] };
}

export async function createCompCodeAction(input: {
  code: string;
  grant_tier: number;
  months: number;
  max_uses?: number | null;
  expires_at?: string | null; // YYYY-MM-DD or ISO; end-of-day is stored
  note?: string | null;
}): Promise<{ success: boolean; code?: CompCodeRow; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());

  const code = (input.code || '').trim().toUpperCase();
  if (!code) return { success: false, error: 'Code is required.' };
  if (!/^[A-Z0-9_-]{6,40}$/.test(code)) {
    return { success: false, error: 'Code must be 6–40 chars: letters, numbers, dashes/underscores.' };
  }
  const tier = Math.trunc(Number(input.grant_tier));
  if (![1, 2, 3, 4].includes(tier)) return { success: false, error: 'Pick a valid plan tier.' };
  const months = Math.trunc(Number(input.months));
  if (!(months >= 1 && months <= 60)) return { success: false, error: 'Months must be 1–60.' };

  let maxUses: number | null = null;
  if (input.max_uses != null && `${input.max_uses}` !== '') {
    const m = Math.trunc(Number(input.max_uses));
    if (!(m > 0)) return { success: false, error: 'Max uses must be a positive number (or blank for unlimited).' };
    maxUses = m;
  }

  let expiresAt: string | null = null;
  if (input.expires_at) {
    const raw = input.expires_at;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59`) : new Date(raw);
    if (isNaN(d.getTime())) return { success: false, error: 'Invalid expiry date.' };
    if (d.getTime() <= Date.now()) return { success: false, error: 'Expiry must be a future date.' };
    expiresAt = d.toISOString();
  }

  // Uniqueness pre-check (the DB unique constraint is the real guard).
  const { data: existing } = await admin.from('comp_codes').select('id').eq('code', code).limit(1);
  if (((existing || []) as Array<{ id: string }>).length > 0) {
    return { success: false, error: 'That code already exists.' };
  }
  // Cross-check: the same name can't also be a discount code, or the redeem box
  // (which checks comp codes first) would make one of them unreachable.
  const { data: dupDisc } = await admin.from('discount_codes').select('id').eq('code', code).limit(1);
  if (((dupDisc || []) as Array<{ id: string }>).length > 0) {
    return { success: false, error: 'That code already exists as a discount code. Pick a different name.' };
  }

  const { data, error } = await admin
    .from('comp_codes')
    .insert({
      code,
      grant_tier: tier,
      months,
      max_uses: maxUses,
      expires_at: expiresAt,
      note: input.note?.trim() || null,
    } as unknown as never)
    .select('*')
    .single();

  if (error) return { success: false, error: 'Create failed: ' + error.message };

  revalidatePath('/admin');
  return { success: true, code: data as CompCodeRow };
}

export interface CompRedemption {
  user_id: string;
  name: string | null;
  slug: string | null;
  email: string | null;
  redeemed_at: string;
  granted_tier: number;
  granted_months: number;
  new_expires_at: string;
}

// Who redeemed a given comp code — name/email + when + what it granted.
export async function listCompCodeRedemptionsAction(
  codeId: string,
): Promise<{ redemptions: CompRedemption[]; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();
  const u = untyped(admin);
  if (!codeId) return { redemptions: [], error: 'code id required' };

  const { data, error } = await u
    .from('comp_code_redemptions')
    .select('user_id, redeemed_at, granted_tier, granted_months, new_expires_at')
    .eq('code_id', codeId)
    .order('redeemed_at', { ascending: false });
  if (error) return { redemptions: [], error: error.message };

  const rows = (data as { user_id: string; redeemed_at: string; granted_tier: number; granted_months: number; new_expires_at: string }[]) || [];
  const ids = rows.map((r) => r.user_id);

  // Names/slugs + emails from public.users in ONE query (email is the mirrored,
  // indexed column — no per-user Auth admin calls). See scaling-email-mirror.sql.
  const nameMap: Record<string, { name: string | null; slug: string | null }> = {};
  const emailMap: Record<string, string> = {};
  if (ids.length) {
    const { data: profs } = await admin.from('users').select('id, name, slug, email').in('id', ids);
    for (const p of (profs as { id: string; name: string | null; slug: string | null; email: string | null }[] | null) || []) {
      nameMap[p.id] = { name: p.name, slug: p.slug };
      emailMap[p.id] = p.email || '';
    }
  }

  return {
    redemptions: rows.map((r) => ({
      user_id: r.user_id,
      name: nameMap[r.user_id]?.name ?? null,
      slug: nameMap[r.user_id]?.slug ?? null,
      email: emailMap[r.user_id] ?? null,
      redeemed_at: r.redeemed_at,
      granted_tier: r.granted_tier,
      granted_months: r.granted_months,
      new_expires_at: r.new_expires_at,
    })),
  };
}

// A DJ who redeemed a DISCOUNT code or SITE SALE (recorded by the Stripe
// webhook — see code-redemptions.sql). Shape mirrors CompRedemption (minus the
// grant fields) so the admin UI can render both the same way.
export interface CodeRedemption {
  user_id: string;
  name: string | null;
  slug: string | null;
  email: string | null;
  redeemed_at: string;
}

// Who used a given discount code (code_type 'discount') or site sale
// (code_type 'sale'). Usage is tracked from when code-redemptions.sql was
// applied onward — earlier Stripe redemptions aren't back-filled.
export async function listCodeRedemptionsAction(
  codeType: 'discount' | 'sale',
  codeId: string,
): Promise<{ redemptions: CodeRedemption[]; error?: string }> {
  await requireAdmin();
  const admin = createAdminClient();
  const u = untyped(admin);
  if (!codeId) return { redemptions: [], error: 'code id required' };

  const { data, error } = await u
    .from('code_redemptions')
    .select('user_id, redeemed_at')
    .eq('code_type', codeType)
    .eq('code_id', codeId)
    .order('redeemed_at', { ascending: false });
  if (error) return { redemptions: [], error: error.message };

  const rows = (data as { user_id: string; redeemed_at: string }[]) || [];
  const ids = [...new Set(rows.map((r) => r.user_id))];

  const nameMap: Record<string, { name: string | null; slug: string | null; email: string | null }> = {};
  if (ids.length) {
    const { data: profs } = await admin.from('users').select('id, name, slug, email').in('id', ids);
    for (const p of (profs as { id: string; name: string | null; slug: string | null; email: string | null }[] | null) || []) {
      nameMap[p.id] = { name: p.name, slug: p.slug, email: p.email };
    }
  }

  return {
    redemptions: rows.map((r) => ({
      user_id: r.user_id,
      name: nameMap[r.user_id]?.name ?? null,
      slug: nameMap[r.user_id]?.slug ?? null,
      email: nameMap[r.user_id]?.email ?? null,
      redeemed_at: r.redeemed_at,
    })),
  };
}

// Edit an existing comp code. The code string itself is NOT changed (it's the
// key DJs type / that the ledger references) — only its grant + limits.
export async function editCompCodeAction(
  id: string,
  input: { grant_tier: number; months: number; max_uses?: number | null; expires_at?: string | null; note?: string | null },
): Promise<{ success: boolean; code?: CompCodeRow; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };

  const tier = Math.trunc(Number(input.grant_tier));
  if (![1, 2, 3, 4].includes(tier)) return { success: false, error: 'Pick a valid plan tier.' };
  const months = Math.trunc(Number(input.months));
  if (!(months >= 1 && months <= 60)) return { success: false, error: 'Months must be 1–60.' };

  let maxUses: number | null = null;
  if (input.max_uses != null && `${input.max_uses}` !== '') {
    const m = Math.trunc(Number(input.max_uses));
    if (!(m > 0)) return { success: false, error: 'Max uses must be a positive number (or blank for unlimited).' };
    maxUses = m;
  }
  let expiresAt: string | null = null;
  if (input.expires_at) {
    const raw = input.expires_at;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59`) : new Date(raw);
    if (isNaN(d.getTime())) return { success: false, error: 'Invalid expiry date.' };
    expiresAt = d.toISOString();
  }

  const { data, error } = await admin
    .from('comp_codes')
    .update({ grant_tier: tier, months, max_uses: maxUses, expires_at: expiresAt, note: input.note?.trim() || null } as unknown as never)
    .eq('id', id)
    .select('*')
    .single();
  if (error) return { success: false, error: 'Update failed: ' + error.message };
  revalidatePath('/admin');
  return { success: true, code: data as CompCodeRow };
}

export async function deactivateCompCodeAction(
  id: string,
  active: boolean,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };
  const { error } = await admin
    .from('comp_codes')
    .update({ active } as unknown as never)
    .eq('id', id);
  if (error) return { success: false, error: error.message };
  revalidatePath('/admin');
  return { success: true };
}

// Permanently delete a comp code. Redemption history rows (comp_redemptions)
// reference it; remove those first so the delete isn't blocked by the FK, then
// drop the code. Access ALREADY granted to DJs who redeemed it is untouched —
// that lives on their own user row, not here.
export async function deleteCompCodeAction(
  id: string,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };
  await admin.from('comp_code_redemptions').delete().eq('code_id', id);
  const { error } = await admin.from('comp_codes').delete().eq('id', id);
  if (error) return { success: false, error: error.message };
  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// DISCOUNT CODES — paid % off, Stripe-backed (coupon + promotion code).
// The Stripe objects are the source of truth; public.discount_codes mirrors
// them for listing. Not in the generated types → untyped() for the table.
// ─────────────────────────────────────────────────────────────────────────
export interface DiscountCodeRow {
  id: string;
  code: string;
  stripe_coupon_id: string;
  stripe_promo_id: string;
  percent_off: number;
  duration: 'once' | 'forever';
  // Which plan interval the code applies to. 'monthly' = first month on a
  // monthly plan; 'yearly' = first year on a yearly plan; 'both' = forever.
  applies_to: 'monthly' | 'yearly' | 'both';
  max_redemptions: number | null;
  expires_at: string | null;
  active: boolean;
  note: string | null;
  created_at: string;
}

export async function listDiscountCodesAction(): Promise<{ codes: DiscountCodeRow[]; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  const { data, error } = await admin
    .from('discount_codes')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) return { codes: [], error: error.message };
  return { codes: (data as DiscountCodeRow[]) || [] };
}

export async function createDiscountCodeAction(input: {
  code: string;
  percent_off: number;
  // Which interval the code targets. 'monthly'/'yearly' = first payment only on
  // that plan; 'both' = every payment forever.
  applies_to: 'monthly' | 'yearly' | 'both';
  max_redemptions?: number | null;
  expires_at?: string | null; // YYYY-MM-DD or ISO; end-of-day stored
  note?: string | null;
}): Promise<{ success: boolean; code?: DiscountCodeRow; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());

  const code = (input.code || '').trim().toUpperCase();
  // Stripe promotion codes are alphanumeric — no dashes/underscores.
  if (!/^[A-Z0-9]{4,40}$/.test(code)) {
    return { success: false, error: 'Code must be 4–40 letters/numbers (no spaces or symbols).' };
  }
  const percent = Math.trunc(Number(input.percent_off));
  if (!(percent >= 1 && percent <= 100)) return { success: false, error: 'Percent off must be 1–100.' };
  const appliesTo: 'monthly' | 'yearly' | 'both' =
    input.applies_to === 'monthly' || input.applies_to === 'yearly' ? input.applies_to : 'both';
  // 'both' recurs on every invoice → Stripe duration 'forever'. A first-payment
  // scope (monthly or yearly) → 'once' (the first invoice of that plan).
  const duration: 'once' | 'forever' = appliesTo === 'both' ? 'forever' : 'once';

  let maxRedemptions: number | null = null;
  if (input.max_redemptions != null && `${input.max_redemptions}` !== '') {
    const m = Math.trunc(Number(input.max_redemptions));
    if (!(m > 0)) return { success: false, error: 'Max uses must be a positive number (or blank for unlimited).' };
    maxRedemptions = m;
  }

  let expiresAtIso: string | null = null;
  let expiresAtUnix: number | undefined;
  if (input.expires_at) {
    const raw = input.expires_at;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59`) : new Date(raw);
    if (isNaN(d.getTime())) return { success: false, error: 'Invalid expiry date.' };
    if (d.getTime() <= Date.now()) return { success: false, error: 'Expiry must be a future date.' };
    expiresAtIso = d.toISOString();
    expiresAtUnix = Math.floor(d.getTime() / 1000);
  }

  // Uniqueness pre-check (DB unique + Stripe both enforce it too).
  const { data: existing } = await admin.from('discount_codes').select('id').eq('code', code).limit(1);
  if (((existing || []) as Array<{ id: string }>).length > 0) {
    return { success: false, error: 'That code already exists.' };
  }
  // Cross-check: the same name can't also be a comp code (the redeem box checks
  // comp codes first, which would shadow this discount).
  const { data: dupComp } = await admin.from('comp_codes').select('id').eq('code', code).limit(1);
  if (((dupComp || []) as Array<{ id: string }>).length > 0) {
    return { success: false, error: 'That code already exists as a comp code. Pick a different name.' };
  }

  try {
    const stripe = getStripe();
    // Create a Stripe COUPON directly, with the usage cap + expiry ON the
    // coupon. We deliberately DON'T create a Stripe promotion code — this
    // account's API rejects `coupon` on promotionCodes.create, and we don't
    // need it: our own "Apply Promo Code" box looks the code up in
    // discount_codes and applies the coupon to checkout via
    // `discounts: [{ coupon }]`. duration 'once' hits only the first invoice;
    // 'forever' recurs every period.
    const scopeLabel = appliesTo === 'monthly' ? 'first month' : appliesTo === 'yearly' ? 'first year' : 'forever';
    const coupon = await stripe.coupons.create({
      percent_off: percent,
      duration,
      name: `${code} — ${percent}% off (${scopeLabel})`,
      ...(maxRedemptions != null ? { max_redemptions: maxRedemptions } : {}),
      ...(expiresAtUnix ? { redeem_by: expiresAtUnix } : {}),
    });

    const { data, error } = await admin
      .from('discount_codes')
      .insert({
        code,
        stripe_coupon_id: coupon.id,
        // No promotion code any more; the column is NOT NULL so mirror the
        // coupon id. Checkout looks up stripe_coupon_id, not this.
        stripe_promo_id: coupon.id,
        percent_off: percent,
        duration,
        applies_to: appliesTo,
        max_redemptions: maxRedemptions,
        expires_at: expiresAtIso,
        note: input.note?.trim() || null,
      } as unknown as never)
      .select('*')
      .single();
    if (error) return { success: false, error: 'Saved to Stripe but local record failed: ' + error.message };

    revalidatePath('/admin');
    return { success: true, code: data as DiscountCodeRow };
  } catch (e) {
    return { success: false, error: 'Stripe error: ' + ((e as Error).message || 'could not create code') };
  }
}

// Edit a discount code. Stripe coupons are IMMUTABLE (percent/duration can't be
// changed), so we mint a NEW coupon with the new values, point the row at it,
// then delete the old coupon. The code string stays the same.
export async function editDiscountCodeAction(
  id: string,
  input: {
    percent_off: number;
    applies_to: 'monthly' | 'yearly' | 'both';
    max_redemptions?: number | null;
    expires_at?: string | null;
    note?: string | null;
  },
): Promise<{ success: boolean; code?: DiscountCodeRow; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };

  const percent = Math.trunc(Number(input.percent_off));
  if (!(percent >= 1 && percent <= 99)) return { success: false, error: 'Percent off must be 1–99.' };
  const appliesTo: 'monthly' | 'yearly' | 'both' =
    input.applies_to === 'monthly' || input.applies_to === 'yearly' ? input.applies_to : 'both';
  const duration: 'once' | 'forever' = appliesTo === 'both' ? 'forever' : 'once';

  let maxRedemptions: number | null = null;
  if (input.max_redemptions != null && `${input.max_redemptions}` !== '') {
    const m = Math.trunc(Number(input.max_redemptions));
    if (!(m > 0)) return { success: false, error: 'Max uses must be a positive number (or blank for unlimited).' };
    maxRedemptions = m;
  }
  let expiresAtIso: string | null = null;
  let expiresAtUnix: number | undefined;
  if (input.expires_at) {
    const raw = input.expires_at;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59`) : new Date(raw);
    if (isNaN(d.getTime())) return { success: false, error: 'Invalid expiry date.' };
    expiresAtIso = d.toISOString();
    expiresAtUnix = Math.floor(d.getTime() / 1000);
  }

  const { data: rowData } = await admin.from('discount_codes').select('code, stripe_coupon_id').eq('id', id).maybeSingle();
  const row = rowData as { code?: string; stripe_coupon_id?: string } | null;
  if (!row?.code) return { success: false, error: 'Code not found.' };
  const oldCoupon = row.stripe_coupon_id;

  try {
    const stripe = getStripe();
    const scopeLabel = appliesTo === 'monthly' ? 'first month' : appliesTo === 'yearly' ? 'first year' : 'forever';
    const coupon = await stripe.coupons.create({
      percent_off: percent,
      duration,
      name: `${row.code} — ${percent}% off (${scopeLabel})`,
      ...(maxRedemptions != null ? { max_redemptions: maxRedemptions } : {}),
      ...(expiresAtUnix ? { redeem_by: expiresAtUnix } : {}),
    });

    const { data, error } = await admin
      .from('discount_codes')
      .update({
        stripe_coupon_id: coupon.id,
        stripe_promo_id: coupon.id,
        percent_off: percent,
        duration,
        applies_to: appliesTo,
        max_redemptions: maxRedemptions,
        expires_at: expiresAtIso,
        note: input.note?.trim() || null,
      } as unknown as never)
      .eq('id', id)
      .select('*')
      .single();
    if (error) return { success: false, error: 'Update failed: ' + error.message };

    // Retire the old coupon (best effort; existing subscriptions keep theirs).
    if (oldCoupon) { try { await stripe.coupons.del(oldCoupon); } catch { /* ignore */ } }

    revalidatePath('/admin');
    return { success: true, code: data as DiscountCodeRow };
  } catch (e) {
    return { success: false, error: 'Stripe error: ' + ((e as Error).message || 'could not update code') };
  }
}

export async function deactivateDiscountCodeAction(
  id: string,
  active: boolean,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };

  // Flip the local active flag. Checkout only applies a code whose row is
  // active, so an inactive code can't be used even though the Stripe coupon
  // still exists (kept so it can be reactivated).
  const { error } = await admin
    .from('discount_codes')
    .update({ active } as unknown as never)
    .eq('id', id);
  if (error) return { success: false, error: error.message };
  revalidatePath('/admin');
  return { success: true };
}

// Permanently delete a discount code: drop our row and retire its Stripe coupon
// (best-effort — subscriptions that already applied it keep their discount).
export async function deleteDiscountCodeAction(
  id: string,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };
  const { data: rowData } = await admin.from('discount_codes').select('stripe_coupon_id').eq('id', id).maybeSingle();
  const couponId = (rowData as { stripe_coupon_id?: string } | null)?.stripe_coupon_id;
  // Drop its redemption rows too (no FK — code_id is polymorphic) so they don't
  // linger as dead weight.
  await admin.from('code_redemptions').delete().eq('code_type', 'discount').eq('code_id', id);
  const { error } = await admin.from('discount_codes').delete().eq('id', id);
  if (error) return { success: false, error: error.message };
  if (couponId) { try { await getStripe().coupons.del(couponId); } catch { /* ignore */ } }
  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// SITE-WIDE SALES — auto-applied in a date window (see site-sales.sql).
//   'percent' → a Stripe-coupon % off at checkout.
//   'free'    → a comp granted to new DJ signups (no Stripe).
// ─────────────────────────────────────────────────────────────────────────
export interface SiteSaleRow {
  id: string;
  kind: 'percent' | 'free';
  percent_off: number | null;
  applies_to: 'monthly' | 'yearly' | 'both' | null;
  stripe_coupon_id: string | null;
  grant_tier: number | null;
  grant_months: number | null;
  starts_at: string | null;
  ends_at: string | null;
  active: boolean;
  note: string | null;
  created_at: string;
}

export async function listSiteSalesAction(): Promise<{ sales: SiteSaleRow[]; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  const { data, error } = await admin.from('site_sales').select('*').order('created_at', { ascending: false });
  if (error) return { sales: [], error: error.message };
  return { sales: (data as SiteSaleRow[]) || [] };
}

// One ACTIVE sale per plan. Two sales for DIFFERENT plans can run at once
// (e.g. "Pro free" + "Premium Pro free", or a monthly + a yearly % sale), but
// not two live sales for the SAME plan. "Plan" = the granted tier for a free
// sale, or the interval (applies_to) for a percent sale. Returns true if
// activating this would collide with an already-active sale.
// Only ONE site-wide sale may be active at a time (any kind/plan). Returns true
// if activating this one would collide with an already-active sale. The `sale`
// shape is kept for call-site compatibility but no longer narrows the check.
async function siteSalePlanConflict(
  admin: SupabaseClient,
  _sale: { kind: 'percent' | 'free'; applies_to?: 'monthly' | 'yearly' | 'both' | null; grant_tier?: number | null },
  excludeId?: string,
): Promise<boolean> {
  const { data } = await admin.from('site_sales').select('id').eq('active', true);
  return ((data as Array<{ id: string }>) || []).some((r) => r.id !== excludeId);
}

const SALE_CONFLICT_MSG = 'Another site-wide sale is already active. Deactivate it first — only one sale can run at a time.';

export async function createSiteSaleAction(input: {
  kind: 'percent' | 'free';
  percent_off?: number | null;
  applies_to?: 'monthly' | 'yearly' | 'both' | null;
  grant_tier?: number | null;
  grant_months?: number | null;
  starts_at?: string | null; // YYYY-MM-DD or ISO
  ends_at?: string | null;
  note?: string | null;
}): Promise<{ success: boolean; sale?: SiteSaleRow; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  const kind = input.kind === 'free' ? 'free' : 'percent';

  const parseStart = (raw?: string | null): string | null => {
    if (!raw) return null;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };
  const parseEnd = (raw?: string | null): string | null => {
    if (!raw) return null;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59`) : new Date(raw);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };
  const startsAt = parseStart(input.starts_at);
  const endsAt = parseEnd(input.ends_at);
  if (input.starts_at && !startsAt) return { success: false, error: 'Invalid start date.' };
  if (input.ends_at && !endsAt) return { success: false, error: 'Invalid end date.' };
  if (startsAt && endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    return { success: false, error: 'End must be after start.' };
  }

  let percent: number | null = null;
  let appliesTo: 'monthly' | 'yearly' | 'both' | null = null;
  let couponId: string | null = null;
  let grantTier: number | null = null;
  let grantMonths: number | null = null;

  if (kind === 'percent') {
    percent = Math.trunc(Number(input.percent_off));
    if (!(percent >= 1 && percent <= 99)) return { success: false, error: 'Percent off must be 1–99.' };
    appliesTo = input.applies_to === 'monthly' || input.applies_to === 'yearly' ? input.applies_to : 'both';
    // Block a duplicate live sale for the same interval (checked before creating
    // the Stripe coupon so a rejected create leaves no orphan coupon).
    if (await siteSalePlanConflict(admin, { kind, applies_to: appliesTo })) {
      return { success: false, error: SALE_CONFLICT_MSG };
    }
    const duration: 'once' | 'forever' = appliesTo === 'both' ? 'forever' : 'once';
    try {
      const stripe = getStripe();
      const scopeLabel = appliesTo === 'monthly' ? 'first month' : appliesTo === 'yearly' ? 'first year' : 'forever';
      const coupon = await stripe.coupons.create({
        percent_off: percent,
        duration,
        name: `Site sale — ${percent}% off (${scopeLabel})`,
        ...(endsAt ? { redeem_by: Math.floor(new Date(endsAt).getTime() / 1000) } : {}),
      });
      couponId = coupon.id;
    } catch (e) {
      return { success: false, error: 'Stripe error: ' + ((e as Error).message || 'could not create coupon') };
    }
  } else {
    grantTier = Math.trunc(Number(input.grant_tier));
    if (![1, 2, 3, 4].includes(grantTier)) return { success: false, error: 'Pick a valid plan tier.' };
    grantMonths = Math.trunc(Number(input.grant_months));
    if (!(grantMonths >= 1 && grantMonths <= 60)) return { success: false, error: 'Months must be 1–60.' };
    // Block a duplicate live free sale for the same granted plan.
    if (await siteSalePlanConflict(admin, { kind, grant_tier: grantTier })) {
      return { success: false, error: SALE_CONFLICT_MSG };
    }
  }

  const { data, error } = await admin
    .from('site_sales')
    .insert({
      kind,
      percent_off: percent,
      applies_to: appliesTo,
      stripe_coupon_id: couponId,
      grant_tier: grantTier,
      grant_months: grantMonths,
      starts_at: startsAt,
      ends_at: endsAt,
      note: input.note?.trim() || null,
    } as unknown as never)
    .select('*')
    .single();
  if (error) return { success: false, error: 'Create failed: ' + error.message };

  revalidatePath('/admin');
  return { success: true, sale: data as SiteSaleRow };
}

export async function deactivateSiteSaleAction(
  id: string,
  active: boolean,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };
  // Turning a sale back ON must not collide with another already-active sale
  // for the same plan.
  if (active) {
    const { data: rowData } = await admin.from('site_sales').select('kind, applies_to, grant_tier').eq('id', id).maybeSingle();
    const row = rowData as { kind?: 'percent' | 'free'; applies_to?: 'monthly' | 'yearly' | 'both' | null; grant_tier?: number | null } | null;
    if (row?.kind && await siteSalePlanConflict(admin, { kind: row.kind, applies_to: row.applies_to, grant_tier: row.grant_tier }, id)) {
      return { success: false, error: SALE_CONFLICT_MSG };
    }
  }
  const { error } = await admin.from('site_sales').update({ active } as unknown as never).eq('id', id);
  if (error) return { success: false, error: error.message };
  revalidatePath('/admin');
  return { success: true };
}

// Edit a site-wide sale. Like discount codes, a percent sale's Stripe coupon is
// immutable — so for percent we mint a fresh coupon with the new values, point
// the row at it, and retire the old one. A free sale just updates its tier /
// months. The sale KIND can't change (that's effectively a different sale).
export async function editSiteSaleAction(
  id: string,
  input: {
    percent_off?: number | null;
    applies_to?: 'monthly' | 'yearly' | 'both' | null;
    grant_tier?: number | null;
    grant_months?: number | null;
    starts_at?: string | null;
    ends_at?: string | null;
  },
): Promise<{ success: boolean; sale?: SiteSaleRow; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };

  const { data: rowData } = await admin.from('site_sales').select('kind, stripe_coupon_id, active').eq('id', id).maybeSingle();
  const existing = rowData as { kind?: 'percent' | 'free'; stripe_coupon_id?: string | null; active?: boolean } | null;
  if (!existing?.kind) return { success: false, error: 'Sale not found.' };

  const parseStart = (raw?: string | null): string | null => {
    if (!raw) return null;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };
  const parseEnd = (raw?: string | null): string | null => {
    if (!raw) return null;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T23:59:59`) : new Date(raw);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };
  const startsAt = parseStart(input.starts_at);
  const endsAt = parseEnd(input.ends_at);
  if (input.starts_at && !startsAt) return { success: false, error: 'Invalid start date.' };
  if (input.ends_at && !endsAt) return { success: false, error: 'Invalid end date.' };
  if (startsAt && endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    return { success: false, error: 'End must be after start.' };
  }

  const patch: Record<string, unknown> = { starts_at: startsAt, ends_at: endsAt };

  try {
    if (existing.kind === 'percent') {
      const percent = Math.trunc(Number(input.percent_off));
      if (!(percent >= 1 && percent <= 99)) return { success: false, error: 'Percent off must be 1–99.' };
      const appliesTo: 'monthly' | 'yearly' | 'both' =
        input.applies_to === 'monthly' || input.applies_to === 'yearly' ? input.applies_to : 'both';
      // If this sale is live, its new interval mustn't collide with another
      // active percent sale (checked before minting the replacement coupon).
      if (existing.active && await siteSalePlanConflict(admin, { kind: 'percent', applies_to: appliesTo }, id)) {
        return { success: false, error: SALE_CONFLICT_MSG };
      }
      const duration: 'once' | 'forever' = appliesTo === 'both' ? 'forever' : 'once';
      const stripe = getStripe();
      const scopeLabel = appliesTo === 'monthly' ? 'first month' : appliesTo === 'yearly' ? 'first year' : 'forever';
      const coupon = await stripe.coupons.create({
        percent_off: percent,
        duration,
        name: `Site sale — ${percent}% off (${scopeLabel})`,
        ...(endsAt ? { redeem_by: Math.floor(new Date(endsAt).getTime() / 1000) } : {}),
      });
      patch.percent_off = percent;
      patch.applies_to = appliesTo;
      patch.stripe_coupon_id = coupon.id;
      if (existing.stripe_coupon_id) { try { await stripe.coupons.del(existing.stripe_coupon_id); } catch { /* ignore */ } }
    } else {
      const grantTier = Math.trunc(Number(input.grant_tier));
      if (![1, 2, 3, 4].includes(grantTier)) return { success: false, error: 'Pick a valid plan tier.' };
      const grantMonths = Math.trunc(Number(input.grant_months));
      if (!(grantMonths >= 1 && grantMonths <= 60)) return { success: false, error: 'Months must be 1–60.' };
      // If this sale is live, its new granted plan mustn't collide with another
      // active free sale for the same tier.
      if (existing.active && await siteSalePlanConflict(admin, { kind: 'free', grant_tier: grantTier }, id)) {
        return { success: false, error: SALE_CONFLICT_MSG };
      }
      patch.grant_tier = grantTier;
      patch.grant_months = grantMonths;
    }

    const { data, error } = await admin.from('site_sales').update(patch as unknown as never).eq('id', id).select('*').single();
    if (error) return { success: false, error: 'Update failed: ' + error.message };
    revalidatePath('/admin');
    return { success: true, sale: data as SiteSaleRow };
  } catch (e) {
    return { success: false, error: 'Stripe error: ' + ((e as Error).message || 'could not update sale') };
  }
}

// Permanently delete a site-wide sale: drop our row and retire its Stripe coupon
// (percent sales only; best-effort).
export async function deleteSiteSaleAction(
  id: string,
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin();
  const admin = untyped(createAdminClient());
  if (!id) return { success: false, error: 'id required' };
  const { data: rowData } = await admin.from('site_sales').select('stripe_coupon_id').eq('id', id).maybeSingle();
  const couponId = (rowData as { stripe_coupon_id?: string | null } | null)?.stripe_coupon_id;
  // Drop its redemption rows too (no FK — code_id is polymorphic).
  await admin.from('code_redemptions').delete().eq('code_type', 'sale').eq('code_id', id);
  const { error } = await admin.from('site_sales').delete().eq('id', id);
  if (error) return { success: false, error: error.message };
  if (couponId) { try { await getStripe().coupons.del(couponId); } catch { /* ignore */ } }
  revalidatePath('/admin');
  return { success: true };
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────
function generateRandomPassword(len: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}
