// /api/admin/storage-manifest — owner-only listing of every file in the
// `avatars` storage bucket (logos, rider PDFs, gallery images, package/add-on
// photos + videos). Returns a flat manifest of { path, size, publicUrl } so the
// admin UI can download each file and zip them client-side — keeping the heavy
// bytes out of this serverless function (which has tight response limits).
//
// The bucket is public, so the returned URLs are directly fetchable by the
// browser. Listing is recursive because Supabase's list() is per-folder.

import { NextResponse } from 'next/server';
import { isAdminUser } from '@/lib/supabase/admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const BUCKET = 'avatars';
const PAGE = 100;
const MAX_FILES = 20000; // safety cap so a runaway bucket can't hang the call

interface StorageObj { name: string; id: string | null; metadata?: { size?: number } | null }

export async function GET() {
  if (!(await isAdminUser())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  const admin = createAdminClient();
  const files: Array<{ path: string; size: number; publicUrl: string }> = [];
  let truncated = false;

  // Breadth-first walk of the bucket. A "folder" entry comes back with id null.
  const queue: string[] = [''];
  while (queue.length) {
    const prefix = queue.shift() as string;
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await admin.storage.from(BUCKET).list(prefix, {
        limit: PAGE,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });
      if (error) break; // skip unreadable folder, keep going
      const entries = (data || []) as StorageObj[];
      for (const e of entries) {
        const full = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.id === null) {
          queue.push(full); // folder — descend
        } else {
          if (files.length >= MAX_FILES) { truncated = true; break; }
          const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(full);
          files.push({ path: full, size: e.metadata?.size ?? 0, publicUrl: pub.publicUrl });
        }
      }
      if (entries.length < PAGE || truncated) break;
    }
    if (truncated) break;
  }

  // Map account id → a readable label, so the client can name each folder by
  // the DJ instead of a raw UUID. Storage paths are <userId>/<…>, so the first
  // path segment is the account id.
  const accounts: Record<string, { name: string | null; email: string | null; role: string | null }> = {};
  try {
    const { data } = await admin
      .from('users')
      .select('id, name, email, contact_email, role')
      .limit(5000);
    for (const u of (data || []) as Array<{ id: string; name: string | null; email: string | null; contact_email: string | null; role: string | null }>) {
      accounts[u.id] = { name: u.name, email: u.email || u.contact_email, role: u.role };
    }
  } catch { /* labels are a nicety — omit if the read fails */ }

  const totalBytes = files.reduce((n, f) => n + (f.size || 0), 0);
  return NextResponse.json({
    bucket: BUCKET,
    generated_at: new Date().toISOString(),
    count: files.length,
    total_bytes: totalBytes,
    ...(truncated ? { truncated: true, cap: MAX_FILES } : {}),
    accounts,
    files,
  });
}
