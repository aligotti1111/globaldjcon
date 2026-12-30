// Middleware runs on every request before the page renders.
// Its main job: refresh the user's Supabase session (sliding window) so
// they stay logged in across page navigations without re-authenticating.
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';

const GRACE_DAYS = 90;

// Send the "your account has been reactivated" email directly via Resend's REST
// API (no SDK import — keeps the edge middleware lean).
async function sendReactivatedEmail(to: string | null, name: string | null) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !to) return;
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://globaldjconnect.com';
  const safeName = (name || '').replace(/[<>&]/g, '');
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
    <h2 style="margin:0 0 12px">Global DJ Connect</h2>
    <p>Hi${safeName ? ` ${safeName}` : ''},</p>
    <p>Good news — your Global DJ Connect account has been <strong>reactivated</strong>. Your profile is back online and everything is right where you left it.</p>
    <p>You can sign in any time at <a href="${siteUrl}/login">${siteUrl.replace(/^https?:\/\//, '')}/login</a>.</p>
    <p>Welcome back!</p>
  </div>`;
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Global DJ Connect <info@globaldjconnect.com>',
        to,
        subject: 'Your Global DJ Connect account has been reactivated',
        html,
      }),
    });
  } catch { /* best-effort */ }
}

// Reliable server-side reactivation: when a signed-in user whose account is in
// the 90-day self-deletion window loads any authenticated page, clear the
// deletion flags here AND send the reactivation email. This runs server-side
// with the service role, so it can't be aborted by a client redirect race and
// doesn't depend on RLS — making it the single, dependable place that both
// un-deletes the account and notifies the user. Best-effort; never blocks.
async function reactivateIfFlagged(userId: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return;
  try {
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { data } = await admin
      .from('users')
      .select('deletion_requested_at, name, email')
      .eq('id', userId)
      .maybeSingle<{ deletion_requested_at: string | null; name: string | null; email: string | null }>();
    const stamp = data?.deletion_requested_at;
    if (!stamp) return;
    const elapsedDays = (Date.now() - new Date(stamp).getTime()) / (1000 * 60 * 60 * 24);
    if (isNaN(elapsedDays) || elapsedDays >= GRACE_DAYS) return; // expired → leave for purge
    const { error } = await admin
      .from('users')
      .update({ deletion_requested_at: null, disabled: false } as unknown as never)
      .eq('id', userId);
    // Only email if WE just performed the clear (error-free). The update is on a
    // still-flagged row, so this fires exactly once per reactivation.
    if (!error) await sendReactivatedEmail(data?.email ?? null, data?.name ?? null);
  } catch { /* best-effort — never block the request */ }
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh the session if expired — this writes new cookies to the response
  const { data: { user } } = await supabase.auth.getUser();

  // Route protection: pages that require login. Server pages also self-gate
  // (getUser + redirect), but listing them here redirects a signed-out visitor
  // at the edge before any render — one consistent guard for every per-user page.
  const protectedPaths = [
    '/admin',
    '/inbox',
    '/account-settings',
    '/booking-requests',
    '/update-dj-profile',
    '/booking-settings',
    '/finance',
    '/upcoming-bookings',
    '/past-bookings',
    '/upcoming-events',
    '/past-events',
    '/notifications',
    '/team-settings',
    '/customize-planner',
    '/guestlist-edit',
    '/rider-edit',
    // NOTE: /subscribe is intentionally NOT here — the signup→checkout flow
    // redirects there right after account creation, when the session may not be
    // readable yet. It's still no-store below.
  ];
  const path = request.nextUrl.pathname;
  const isProtected = protectedPaths.some(p => path.startsWith(p));

  // A signed-in user loading ANY page (not an API call) → reactivate if they
  // were in the self-deletion window. Runs wherever they land after login
  // (home, directory, settings…), not just protected pages, so a deleted
  // account comes back on the very first authenticated page view. The check is
  // a primary-key lookup and only writes when actually flagged.
  if (user && !path.startsWith('/api')) {
    await reactivateIfFlagged(user.id);
  }

  if (isProtected && !user) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', path);
    return NextResponse.redirect(loginUrl);
  }

  // Personalized, per-user pages must NEVER be cached by a CDN (Cloudflare) or
  // the browser. `export const dynamic = 'force-dynamic'` stops Next's own
  // cache but sends no Cache-Control header, so Cloudflare can still cache the
  // rendered HTML and serve one user a stale or cross-account copy (e.g. a
  // teammate seeing an empty/owner page, or a stale subscription tier). This
  // header shuts that off at the edge.
  // Also kills the browser's bfcache for these pages: without no-store, pressing
  // Back after logging out can restore the fully-rendered authed page from
  // memory with no request — so the server guard never runs and stale per-user
  // content shows. no-store makes Back re-fetch (→ redirect to /login).
  const personalPaths = [
    '/upcoming-bookings', '/booking-requests', '/account-settings',
    '/update-dj-profile', '/inbox', '/subscribe', '/notifications',
    '/past-bookings', '/admin', '/booking-settings', '/finance',
    '/upcoming-events', '/past-events', '/team-settings',
    '/customize-planner', '/guestlist-edit', '/rider-edit',
  ];
  if (personalPaths.some((p) => path === p || path.startsWith(p + '/'))) {
    response.headers.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization)
     * - favicon.ico
     * - api routes that handle their own auth
     * - public files (images, css, etc.)
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|css|js)$).*)',
  ],
};
