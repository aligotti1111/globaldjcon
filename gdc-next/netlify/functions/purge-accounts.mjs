// Netlify Scheduled Function — pings the purge-accounts API route once a day.
// The route hard-deletes accounts a user self-deleted more than 90 days ago.
//
// Requires two env vars in Netlify:
//   URL          — provided automatically by Netlify (the site's base URL)
//   CRON_SECRET  — the shared secret the route checks (set this yourself)

export default async () => {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || 'https://globaldjconnect.com';
  const secret = process.env.CRON_SECRET || '';
  try {
    const res = await fetch(`${base}/api/cron/purge-accounts`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${secret}` },
    });
    const text = await res.text();
    console.log('[purge-accounts]', res.status, text.slice(0, 500));
  } catch (err) {
    console.error('[purge-accounts] failed', err);
  }
  return new Response('ok');
};

// 03:20 UTC daily — off-peak, and offset from the top of the hour so it doesn't
// pile onto the other scheduled functions.
export const config = { schedule: '20 3 * * *' };
