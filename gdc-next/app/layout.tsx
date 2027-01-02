// Root layout — minimal shell that wraps EVERY page in the app.
// Only contains things that truly belong on every page:
//   - <html>/<body> structure
//   - Google Fonts (loaded via next/font for zero render-blocking)
//   - Global CSS
//   - AuthProvider (so useAuth() works everywhere, including simple pages
//     like contact that need the current user to pre-fill the form)
//
// FONT LOADING:
// Fonts are loaded via next/font/google instead of a runtime <link> to
// fonts.googleapis.com. This:
//   - Downloads the font files at build time (no runtime Google round-trip)
//   - Self-hosts them on the same origin as the site
//   - Inlines the @font-face CSS directly into the HTML head (no separate
//     render-blocking stylesheet request)
//   - Auto-applies font-display: swap so text renders immediately with a
//     system fallback, then swaps to the real font when it's ready
// Net result: ~2 seconds shaved off LCP on first visits.
//
// CSS variable hookup: each font exposes a CSS variable. We attach all of
// them to <html className=...>, then any selector can reference them via
// `font-family: var(--font-bebas)` etc. Existing `font-family: 'Bebas Neue'`
// rules also keep working because next/font sets the family name too.
//
// SERVER-SIDE AUTH FETCH:
// We fetch the current user here on the server and pass it to AuthProvider
// as initialUser. This eliminates the logged-out → logged-in toolbar
// flicker that happens when the client-only AuthProvider has to wait
// for getUser() to resolve. The first paint is already correct.
//
// AuthProvider still subscribes to onAuthStateChange so login/logout
// without a full reload still works reactively.
//
// The site header/footer/mobile-menu live in (main)/layout.tsx — that
// layout only wraps pages inside the (main) route group.
// Pages inside (simple) get a stripped-down layout instead.

import type { Metadata } from 'next';
import { AuthProvider } from '@/components/AuthProvider';
import Toaster from '@/components/Toaster';
import CookieBanner from '@/components/CookieBanner';
import GoogleAnalytics from '@/components/GoogleAnalytics';
import { createClient } from '@/lib/supabase/server';
import type { CurrentUser, UserProfile } from '@/types/db';
// Self-hosted fonts (served from our own origin) instead of a runtime <link> to
// fonts.googleapis.com. The cross-site Google Fonts request is what triggered
// Safari's "reduce privacy protections" banner on iOS; @fontsource bundles the
// woff2 files at build time and registers the SAME family names ('Inter',
// 'Bebas Neue', etc.), so all existing `font-family: '…'` rules keep working.
import '@fontsource/archivo/400.css';
import '@fontsource/archivo/600.css';
import '@fontsource/archivo/700.css';
import '@fontsource/bebas-neue/400.css';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/dm-sans/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/oswald/500.css';
import '@fontsource/oswald/600.css';
import '@fontsource/oswald/700.css';
import '@fontsource/space-mono/400.css';
import '@fontsource/space-mono/700.css';
import './styles/index.css';


// metadataBase makes every relative/auto-generated URL (opengraph-image,
// twitter:image, etc.) resolve against the production domain. Without it,
// Next falls back to http://localhost:3000 in the build output, which is
// why shared links (homepage AND DJ profiles) showed a broken/blank preview.
// openGraph + twitter provide the default share card for the whole site;
// individual routes can still override them.
export const metadata: Metadata = {
  metadataBase: new URL('https://globaldjconnect.com'),
  // title.template gives every sub-page a consistent "<Page> | Global DJ Connect"
  // browser-tab + search-result title without each page having to repeat the
  // brand. `default` is used for pages that set no title of their own.
  title: {
    default: 'Global DJ Connect — Book a DJ or Run Your DJ Business',
    template: '%s | Global DJ Connect',
  },
  description:
    'Global DJ Connect is where hosts find, book, and pay DJs worldwide — and where DJs run their whole business: a bookable profile, quotes, contracts, event planners, and payments in one place.',
  keywords: [
    // host-facing (hiring a DJ)
    'book a DJ', 'hire a DJ', 'DJ booking', 'wedding DJ', 'club DJ', 'event DJ', 'DJ marketplace', 'find a DJ near me',
    // DJ-facing (running a DJ business)
    'DJ booking software', 'DJ booking app', 'DJ business management', 'DJ contracts and invoices', 'get booked as a DJ', 'manage DJ bookings', 'DJ CRM', 'DJ payment software',
  ],
  applicationName: 'Global DJ Connect',
  alternates: { canonical: '/' },
  // Let search engines index and follow, with sensible large-preview defaults.
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  },
  // Google Search Console domain verification. Paste the token into the
  // NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION env var once you claim the site;
  // until then this is simply omitted.
  verification: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
    ? { google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION }
    : undefined,
  openGraph: {
    title: 'Global DJ Connect — Book a DJ or Run Your DJ Business',
    description: 'Get booked. Get paid. Keep playing. Find & book DJs, or run your whole DJ business in one place.',
    url: 'https://globaldjconnect.com',
    siteName: 'Global DJ Connect',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Global DJ Connect — Book a DJ or Run Your DJ Business',
    description: 'Get booked. Get paid. Keep playing. Find & book DJs, or run your whole DJ business in one place.',
  },
};

async function getInitialUser(): Promise<CurrentUser | null> {
  try {
    const supabase = await createClient();
    // Use getSession() (local cookie decode) instead of getUser() (network
    // round trip to Supabase Auth). Middleware already calls getUser() on
    // every request — it validates and refreshes the session cookie before
    // this layout runs — so the session here is already trustworthy. Calling
    // getUser() again would be a second, redundant network hop on every page
    // load. getSession() reads the same answer from the cookie in memory.
    const { data: { session } } = await supabase.auth.getSession();
    const authUser = session?.user;
    // NOT `!authUser.email`. A phone-signup host has a perfectly valid session
    // and no email address on it — gating on email here threw that session
    // away and rendered the whole site logged-out to somebody who had just
    // typed a correct code. The email was only ever a display field.
    if (!authUser) return null;
    const { data: profile } = await supabase
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .single<UserProfile>();
    if (!profile) return null;
    // Prefer the auth email; fall back to the delivery address a phone-signup
    // host gives at their first booking; otherwise empty, which is honest —
    // we genuinely don't have one yet.
    const contactEmail = (profile as { contact_email?: string | null }).contact_email;
    return {
      ...profile,
      email: authUser.email || contactEmail || '',
      // Matches AuthProvider — see the long note there. No auth email means
      // there is nothing to verify, so the verification gates (which block
      // booking) must not fire. Both places build this object, so both need
      // the same rule or the first paint disagrees with everything after it.
      //
      // Our OWN verification column is the source of truth. We do NOT fall back
      // to Supabase's `email_confirmed_at`: with Supabase's built-in "Confirm
      // email" off (we run our own flow via /api/verify-email), that timestamp
      // is set automatically at signup, which made every brand-new account look
      // verified and hid the "please confirm" banner before the user clicked
      // our link.
      email_verified: authUser.email ? !!profile.email_verified : true,
    };
  } catch {
    return null;
  }
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const initialUser = await getInitialUser();

  // Fonts load at runtime via a <link> to Google Fonts (below) instead of
  // next/font, whose build-time download was failing intermittently in CI.
  // The --font-* CSS variables are defined here so every `var(--font-*)` rule
  // and every literal `font-family: 'Bebas Neue'` rule keeps working unchanged.
  const fontVars = {
    ['--font-bebas' as string]: "'Bebas Neue', sans-serif",
    ['--font-dm-sans' as string]: "'DM Sans', sans-serif",
    ['--font-space-mono' as string]: "'Space Mono', monospace",
    ['--font-inter' as string]: "'Inter', sans-serif",
    ['--font-archivo' as string]: "'Archivo', sans-serif",
  } as React.CSSProperties;

  return (
    <html lang="en" style={fontVars}>
      <body>
        <AuthProvider initialUser={initialUser}>{children}</AuthProvider>
        <Toaster />
        <CookieBanner />
        <GoogleAnalytics />
      </body>
    </html>
  );
}
