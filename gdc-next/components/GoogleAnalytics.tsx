'use client';

// GoogleAnalytics — loads GA4 (gtag.js) site-wide, but ONLY when a Measurement
// ID is configured via NEXT_PUBLIC_GA_ID. With no ID set the component renders
// nothing, so local/dev and any environment without the var stays tracker-free.
//
// The ID is a NEXT_PUBLIC_ var because gtag.js runs in the browser. A GA4
// Measurement ID (e.g. "G-XXXXXXXXXX") is not a secret — it's visible in the
// page source of every site that uses analytics — so shipping it to the client
// is expected and safe.
//
// Scripts load with strategy="afterInteractive" so they never block first paint.

import Script from 'next/script';

const GA_ID = process.env.NEXT_PUBLIC_GA_ID;

export default function GoogleAnalytics() {
  if (!GA_ID) return null;
  return (
    <>
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`}
        strategy="afterInteractive"
      />
      <Script id="ga4-init" strategy="afterInteractive">
        {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', '${GA_ID}');
        `}
      </Script>
    </>
  );
}
