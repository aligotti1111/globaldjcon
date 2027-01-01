// Netlify Scheduled Function — pings the backup-email API route once an hour.
// The route self-gates to MONDAY 8 AM Eastern (DST-aware), so the weekly backup
// email goes out once a week regardless of the hourly ping. Keeping the cron
// hourly + gating in the app avoids a hardcoded UTC offset that drifts with DST.
//
// Requires two env vars in Netlify:
//   URL          — provided automatically by Netlify (the site's base URL)
//   CRON_SECRET  — the shared secret the route checks (set this yourself)

export default async () => {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || 'https://globaldjconnect.com';
  const secret = process.env.CRON_SECRET || '';
  try {
    const res = await fetch(`${base}/api/cron/backup-email`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${secret}` },
    });
    const text = await res.text();
    console.log('[backup-email]', res.status, text.slice(0, 500));
  } catch (err) {
    console.error('[backup-email] failed', err);
  }
  return new Response('ok');
};

export const config = { schedule: '0 * * * *' };
