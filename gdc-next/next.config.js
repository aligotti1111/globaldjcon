/** @type {import('next').NextConfig} */

// Security headers sent on every response.
//
// Design notes:
//  - These are deliberately media-safe: we do NOT lock down script-src /
//    style-src / img-src, because the app embeds Stripe, PayPal, Cloudflare
//    Turnstile, and third-party media (YouTube/Vimeo/Instagram/SoundCloud/
//    Deezer previews). A strict CSP there would need exhaustive origin testing
//    and would silently break embeds. The CSP we DO send blocks the cheap,
//    high-impact vectors — plugin/object injection, <base> hijacking, mixed
//    content — and clickjacking is handled by frame-ancestors below.
//  - Clickjacking protection (X-Frame-Options + frame-ancestors) is applied to
//    every route EXCEPT /embed-calendar, which is designed to be <iframe>'d on
//    third-party DJ websites and must stay framable.

const BASE_SECURITY_HEADERS = [
  // Stop MIME-sniffing (e.g. treating an uploaded file as a script).
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Don't leak full URLs/paths to other origins in the Referer header.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Force HTTPS for two years, including subdomains. Safe — the site is
  // HTTPS-only behind Netlify.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  // Drop powerful features we never use from this origin and its frames.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
];

// Blocks <object>/<embed> plugin injection and <base> hijacking, and upgrades
// any stray http:// subresource to https. Does NOT constrain scripts/styles/
// media, so embeds keep working.
const CSP_CORE = "base-uri 'self'; object-src 'none'; upgrade-insecure-requests";

module.exports = {
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'hwqvzuusquruhwguqole.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
    // Serve AVIF (≈30% smaller than WebP) when the browser supports it, WebP
    // otherwise — so a multi-MB uploaded banner ships as a small, fast image.
    formats: ['image/avif', 'image/webp'],
    // Keep each optimized banner in the CDN for a year. This is safe because a
    // replaced banner always gets a NEW source URL (the upload appends
    // ?t=<timestamp>), so a fresh banner is a fresh cache key and never serves
    // a stale image — only the very first viewer of a given banner waits for
    // the one-time optimization; everyone after gets it straight from cache.
    minimumCacheTTL: 31536000,
  },

  async headers() {
    return [
      // Universally-safe headers on every route (embed included).
      {
        source: '/:path*',
        headers: BASE_SECURITY_HEADERS,
      },
      // Clickjacking + core CSP on everything EXCEPT the embeddable calendar,
      // which third-party sites iframe on purpose.
      {
        source: '/((?!embed-calendar).*)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: `${CSP_CORE}; frame-ancestors 'self'` },
        ],
      },
      // The embeddable widget: same core CSP, but framable anywhere.
      {
        source: '/embed-calendar:path*',
        headers: [
          { key: 'Content-Security-Policy', value: CSP_CORE },
        ],
      },
    ];
  },
};
