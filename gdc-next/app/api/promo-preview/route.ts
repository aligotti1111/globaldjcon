// POST /api/promo-preview — public, read-only. Describes what a promo code
// would do (comp or discount), WITHOUT redeeming it, so the signup form can
// show a live discounted price before the account exists. No auth, no side
// effects — it only reads the code tables.

import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { TIER_LABELS, type Tier } from '@/lib/access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  let body: { code?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ ok: false }); }
  const code = (body.code || '').trim().toUpperCase();
  if (!code) return NextResponse.json({ ok: false });

  try {
    const admin = createAdminClient() as unknown as SupabaseClient;
    const now = Date.now();

    // When a code EXISTS but can't be applied, we return a reason so the signup
    // form can tell the person why instead of silently ignoring the code.
    //   expired  → past its expiry date
    //   limit    → hit its usage limit (comp codes track uses locally)
    //   inactive → switched off by an admin
    //   invalid  → no such code
    type Reason = 'expired' | 'limit' | 'inactive' | 'invalid';

    // Comp code → free access.
    const { data: comp } = await admin
      .from('comp_codes')
      .select('grant_tier, months, expires_at, active, max_uses, uses_count')
      .eq('code', code)
      .maybeSingle<{ grant_tier: number; months: number; expires_at: string | null; active: boolean; max_uses: number | null; uses_count: number }>();
    if (comp) {
      const expired = !!(comp.expires_at && new Date(comp.expires_at).getTime() <= now);
      const atLimit = comp.max_uses != null && comp.uses_count >= comp.max_uses;
      if (comp.active && !expired && !atLimit) {
        const tierLabel = TIER_LABELS[comp.grant_tier as Tier] ?? `Tier ${comp.grant_tier}`;
        return NextResponse.json({
          ok: true, type: 'comp', tier: comp.grant_tier, tierLabel, months: comp.months,
          description: `${tierLabel} free for ${comp.months} month${comp.months === 1 ? '' : 's'}`,
        });
      }
      const reason: Reason = !comp.active ? 'inactive' : expired ? 'expired' : atLimit ? 'limit' : 'invalid';
      return NextResponse.json({ ok: false, reason });
    }

    // Discount code → % off a paid plan. Usage limit is enforced by Stripe at
    // checkout (max_redemptions), so here we can only surface expiry / inactive.
    const { data: disc } = await admin
      .from('discount_codes')
      .select('percent_off, applies_to, expires_at, active')
      .eq('code', code)
      .maybeSingle<{ percent_off: number; applies_to: 'monthly' | 'yearly' | 'both'; expires_at: string | null; active: boolean }>();
    if (disc) {
      const expired = !!(disc.expires_at && new Date(disc.expires_at).getTime() <= now);
      if (disc.active && !expired) {
        return NextResponse.json({
          ok: true, type: 'discount', percentOff: disc.percent_off, appliesTo: disc.applies_to,
          description: `${disc.percent_off}% off`,
        });
      }
      const reason: Reason = !disc.active ? 'inactive' : expired ? 'expired' : 'invalid';
      return NextResponse.json({ ok: false, reason });
    }

    return NextResponse.json({ ok: false, reason: 'invalid' as Reason });
  } catch {
    return NextResponse.json({ ok: false });
  }
}
