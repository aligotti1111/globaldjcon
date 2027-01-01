// /api/admin/restore — owner-only import of a gdc-json-backup file.
//
// Loads a backup JSON (produced by /api/admin/backup) back into the database by
// UPSERTING every row, in dependency order, via the service-role client. It
// never deletes rows the file doesn't contain, so it's safe to run against a
// fresh database (the intended use) and merely tops up a live one.
//
// DESTRUCTIVE SAFETY: upserting overwrites existing rows that share a primary
// key. To run it, the caller must POST { confirm: "RESTORE", backup: {...} }.
// The admin UI makes the operator type RESTORE before it will send.

import { NextResponse } from 'next/server';
import { isAdminUser } from '@/lib/supabase/admin-auth';
import { restoreBackup, isBackupPayload } from '@/lib/backup';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await isAdminUser())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  let body: { confirm?: string; backup?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  if (body.confirm !== 'RESTORE') {
    return NextResponse.json({ error: 'Confirmation required. Type RESTORE to proceed.' }, { status: 400 });
  }
  if (!isBackupPayload(body.backup)) {
    return NextResponse.json({ error: 'That file is not a recognized Global DJ Connect backup (gdc-json-backup-v1).' }, { status: 400 });
  }

  const result = await restoreBackup(body.backup);
  const hadErrors = Object.keys(result.errors).length > 0;
  return NextResponse.json(
    {
      ok: !hadErrors,
      restored: result.restored,
      ...(hadErrors ? { errors: result.errors } : {}),
    },
    { status: hadErrors ? 207 : 200 },
  );
}
