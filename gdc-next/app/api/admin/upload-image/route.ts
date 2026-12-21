// /api/admin/upload-image — admin uploads an image into a DJ's storage folder
// (packages, add-ons, etc.) using the service-role client, since the admin
// isn't the owner and RLS would block a direct client upload.
//
//   POST (multipart): fields `user_id`, `file` (image)  → { ok, url }
//
// Admin only. Returns a public URL to store on the package/add-on.

import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/supabase/admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import type { SupabaseClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const maxDuration = 30;

const MAX_BYTES = 8 * 1024 * 1024; // 8 MB

export async function POST(req: Request) {
  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: 'Expected multipart form data.' }, { status: 400 });
  }

  const userId = String(form.get('user_id') || '').trim();
  if (!userId) return NextResponse.json({ error: 'user_id required' }, { status: 400 });

  const file = form.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'No image uploaded.' }, { status: 400 });
  if (!file.type.startsWith('image/')) return NextResponse.json({ error: 'File must be an image.' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Image must be 8 MB or smaller.' }, { status: 400 });

  const admin = createAdminClient() as unknown as SupabaseClient;
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const rand = Math.random().toString(36).slice(2, 8);
  const path = `${userId}/img-${Date.now()}-${rand}.${ext}`;
  const bytes = Buffer.from(await file.arrayBuffer());

  const { error: upErr } = await admin.storage
    .from('avatars')
    .upload(path, bytes, { upsert: true, contentType: file.type });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 502 });

  const { data: pub } = admin.storage.from('avatars').getPublicUrl(path);
  return NextResponse.json({ ok: true, url: `${pub.publicUrl}?t=${Date.now()}` });
}
