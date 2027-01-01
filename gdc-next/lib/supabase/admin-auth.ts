// Admin auth gate — used by /admin routes + server actions.
// The admin is identified by a hardcoded email constant. There's exactly
// one admin user in the system. Server-side checks run on every request
// to /admin and on every admin server action.
//
// Future improvement: move to a role='admin' column on public.users so
// multiple admins are possible without code changes. For now, single-admin
// is fine — matches vanilla and avoids an extra schema migration.

import { createClient } from './server';

// The single admin email. Anything else hitting /admin or admin actions
// gets bounced to /login.
export const ADMIN_EMAIL = 'info@globaldjconnect.com';

/** Server-only — returns true if the current request is from the admin. */
export async function isAdminUser(): Promise<boolean> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  return user.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

/**
 * Two-factor state for the admin account.
 *   isAdmin   — the current request is the admin
 *   hasFactor — the admin has a VERIFIED authenticator factor enrolled
 *   isAal2    — the current session has completed the second factor
 *
 * Admin 2FA is REQUIRED, but we only hard-block once a factor exists — an
 * admin who hasn't enrolled yet is allowed through the gate so they can reach
 * /security and set one up (the page gate redirects them there).
 */
export interface AdminMfaState {
  isAdmin: boolean;
  hasFactor: boolean;
  isAal2: boolean;
}

export async function adminMfaState(): Promise<AdminMfaState> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const isAdmin = !!user && user.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
  if (!isAdmin) return { isAdmin: false, hasFactor: false, isAal2: false };

  let hasFactor = false;
  let isAal2 = false;
  try {
    const { data: factors } = await supabase.auth.mfa.listFactors();
    hasFactor = !!factors?.totp?.some((f) => f.status === 'verified');
  } catch { /* treat as no factor */ }
  try {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    isAal2 = aal?.currentLevel === 'aal2';
  } catch { /* treat as aal1 */ }

  return { isAdmin, hasFactor, isAal2 };
}

/**
 * Throws if not admin — for use in server actions. Also enforces 2FA: once the
 * admin has a verified factor, every admin action requires an aal2 session.
 * (Before enrollment we let them through so they can set 2FA up.)
 */
export async function requireAdmin(): Promise<void> {
  const st = await adminMfaState();
  if (!st.isAdmin) throw new Error('Unauthorized — admin access required');
  if (st.hasFactor && !st.isAal2) throw new Error('Two-factor verification required');
}
