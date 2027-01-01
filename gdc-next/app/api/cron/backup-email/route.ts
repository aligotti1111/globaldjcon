// /api/cron/backup-email — weekly emailed data backup.
//
// Pinged hourly by a Netlify scheduled function; self-gates to MONDAY at the
// 8 AM Eastern hour (DST-aware) so it sends once a week. Builds the same JSON
// backup as the admin download, gzips it, and emails it to the admin as an
// attachment via Resend.
//
// Auth: requires CRON_SECRET as Authorization: Bearer <secret> or ?key=<secret>.
// ?force=1 bypasses the day/hour gate (manual test). ?dry=1 builds but doesn't
// send.
//
// SIZE: email providers cap attachments (~40 MB on Resend). The JSON is data
// only (no files), so it stays small for a long time, but if the gzipped size
// exceeds ATTACH_LIMIT we send a heads-up email WITHOUT the attachment telling
// the admin to download it from /admin instead. Uploaded files are never part
// of this — use the admin Files export for those.

import { NextResponse } from 'next/server';
import { gzipSync } from 'zlib';
import { Resend } from 'resend';
import { buildBackup } from '@/lib/backup';
import { ADMIN_EMAIL } from '@/lib/supabase/admin-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FROM = 'Global DJ Connect <info@globaldjconnect.com>';
const ATTACH_LIMIT = 20 * 1024 * 1024; // 20 MB gzipped — well under Resend's cap

function easternParts(now: Date): { weekday: number; hour: number; ymd: string } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short', hour: 'numeric', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => fmt.find((p) => p.type === t)?.value || '';
  const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  let hour = parseInt(get('hour'), 10);
  if (hour === 24) hour = 0;
  return { weekday: WD[get('weekday')] ?? -1, hour, ymd: `${get('year')}-${get('month')}-${get('day')}` };
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET not configured' }, { status: 500 });

  const url = new URL(req.url);
  const auth = req.headers.get('authorization') || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : null;
  const provided = bearer || url.searchParams.get('key');
  if (provided !== secret) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const force = url.searchParams.get('force') === '1';
  const dry = url.searchParams.get('dry') === '1';
  const { weekday, hour, ymd } = easternParts(new Date());

  // Monday (1) at 8 AM ET only — unless forced.
  if (!force && !(weekday === 1 && hour === 8)) {
    return NextResponse.json({ ok: true, skipped: 'not the scheduled window', weekday, hour });
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return NextResponse.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 });

  // Build the backup.
  const payload = await buildBackup();
  const json = JSON.stringify(payload);
  const gz = gzipSync(Buffer.from(json, 'utf8'));
  const rawMb = (Buffer.byteLength(json, 'utf8') / (1024 * 1024)).toFixed(2);
  const gzMb = (gz.length / (1024 * 1024)).toFixed(2);

  const counts = payload.meta.table_counts;
  const totalRows = Object.values(counts).reduce((n, v) => n + v, 0);
  const rowsList = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `<li style="margin:2px 0;">${esc(t)}: <strong>${n.toLocaleString()}</strong></li>`)
    .join('');

  const tooBig = gz.length > ATTACH_LIMIT;
  const filename = `gdc-backup-${ymd}.json.gz`;

  const content = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#111;">
      <h2 style="margin:0 0 8px;">Weekly data backup</h2>
      <p style="margin:0 0 12px;color:#444;line-height:1.5;">
        ${tooBig
          ? `Your backup is attached as a link only — it grew past the email attachment limit (${gzMb} MB compressed). Download it from the <a href="https://globaldjconnect.com/admin">admin Backup tab</a> instead.`
          : `Attached: <strong>${esc(filename)}</strong> (${gzMb} MB compressed, ${rawMb} MB raw). It\u2019s a gzipped JSON copy of your core data as of ${esc(ymd)}.`}
      </p>
      <p style="margin:0 0 6px;color:#444;"><strong>${totalRows.toLocaleString()}</strong> rows across ${Object.keys(counts).length} tables:</p>
      <ul style="margin:0 0 14px;padding-left:18px;color:#444;font-size:13px;">${rowsList}</ul>
      <p style="margin:0;color:#888;font-size:12px;line-height:1.5;">
        Data only — this does not include uploaded files (logos, PDFs, images, videos),
        login passwords, or database policies. For those, use the admin Files export and
        keep Supabase&rsquo;s own backups / PITR on.
      </p>
    </div>`;

  if (dry) {
    return NextResponse.json({ ok: true, dry: true, totalRows, rawMb, gzMb, tooBig, to: ADMIN_EMAIL });
  }

  const resend = new Resend(apiKey);
  try {
    await resend.emails.send({
      from: FROM,
      to: ADMIN_EMAIL,
      subject: `GDC weekly backup — ${ymd} (${totalRows.toLocaleString()} rows)`,
      html: content,
      ...(tooBig ? {} : { attachments: [{ filename, content: gz.toString('base64') }] }),
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'send failed' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, sent: true, to: ADMIN_EMAIL, totalRows, gzMb, attached: !tooBig });
}
