// /security — manage two-factor authentication (TOTP).
//
// Server component: just an auth gate. Anyone signed in can manage their own
// second factor; the admin is REQUIRED to have one (enforced by the /admin
// gate, which redirects here with ?admin=1 when the admin has no verified
// factor). All the MFA work happens client-side against Supabase Auth.

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { ADMIN_EMAIL } from '@/lib/supabase/admin-auth';
import SecurityClient from './SecurityClient';

export const dynamic = 'force-dynamic';

export default async function SecurityPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/security');

  const isAdmin = (user.email || '').toLowerCase() === ADMIN_EMAIL.toLowerCase();

  return <SecurityClient isAdmin={isAdmin} />;
}
