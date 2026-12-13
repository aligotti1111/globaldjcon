// lib/rateLimit.ts — a tiny abuse-rate limiter backed by Supabase.
//
// Call rateLimitOk(key, max, windowSeconds) at the top of a public/expensive
// route. It returns false once `key` has been used more than `max` times inside
// the rolling window, so the caller can answer 429 instead of doing the work.
//
// The counting is done by the Postgres function check_rate_limit (see
// rate_limits.sql), which is atomic, so two requests racing can't both slip
// past the limit. The table is service-role only — nothing client-facing can
// read or reset it.
//
// FAIL-OPEN by design: if the limiter itself can't be reached (DB hiccup, the
// SQL not yet run), we ALLOW the request. A limiter outage must never lock real
// users out of signing up or using the booking assistant.

import { createAdminClient } from '@/lib/supabase/admin';

// Best-effort caller IP. Netlify sets x-nf-client-connection-ip; otherwise take
// the first hop of x-forwarded-for, then x-real-ip. 'unknown' only when a
// request truly carries no client IP header (shouldn't happen in production).
export function clientIp(req: Request): string {
  const nf = req.headers.get('x-nf-client-connection-ip');
  if (nf && nf.trim()) return nf.trim();
  const xff = req.headers.get('x-forwarded-for');
  if (xff && xff.trim()) return xff.split(',')[0].trim();
  const real = req.headers.get('x-real-ip');
  if (real && real.trim()) return real.trim();
  return 'unknown';
}

// Returns true if the action is allowed, false if `key` is over its limit in
// the window. Never throws — any failure allows the request (fail-open).
export async function rateLimitOk(
  key: string,
  max: number,
  windowSeconds: number,
): Promise<boolean> {
  try {
    // check_rate_limit isn't in the generated DB types, so call rpc untyped.
    const admin = createAdminClient() as unknown as {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
    };
    const { data, error } = await admin.rpc('check_rate_limit', {
      p_key: key,
      p_max: max,
      p_window_seconds: windowSeconds,
    });
    if (error) return true; // fail open — a limiter error must not block users
    return data === true;
  } catch {
    return true; // fail open
  }
}
