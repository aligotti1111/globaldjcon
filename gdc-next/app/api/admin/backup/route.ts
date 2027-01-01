// /api/admin/backup — owner-only JSON export of the core business tables.
//
// On-demand DATA copy the admin can download and keep. The table list, paging
// and payload shape live in lib/backup (shared with the weekly-email cron and
// the restore importer). NOT a full disaster-recovery backup: it excludes
// Supabase Storage files (logos, PDFs, images, videos — see the Files export),
// auth passwords, and RLS policies. For point-in-time restore, Supabase PITR
// is the safeguard; this complements it with a copy you control.

import { NextResponse } from 'next/server';
import { isAdminUser } from '@/lib/supabase/admin-auth';
import { buildBackup } from '@/lib/backup';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  if (!(await isAdminUser())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  const payload = await buildBackup();
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const body = JSON.stringify(payload, null, 2);

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="gdc-backup-${stamp}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}
