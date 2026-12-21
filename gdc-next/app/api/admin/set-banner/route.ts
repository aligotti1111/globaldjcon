// /api/admin/set-banner — admin uploads (or removes) a DJ's profile banner.
//
// The DJ-facing banner editor writes the owner's own row + storage folder under
// RLS. The admin isn't the owner, so this route does the work with the
// service-role client after an admin gate. Multipart so the image isn't capped
// by the server-action body limit.
//
//   POST (multipart): fields `user_id`, `file` (image)  → uploads + sets banner_url
//   POST (multipart): fields `user_id`, `remove=1`       → clears the banner
//
// Admin only.

import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/supabase/admin-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import type { SupabaseClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const maxDuration = 30;

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB, same cap as the DJ-facing editor.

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

  const admin = createAdminClient() as unknown as SupabaseClient;

  // Remove path — clear the banner and its positions.
  if (String(form.get('remove') || '') === '1') {
    const { error } = await admin
      .from('users')
      .update({ banner_url: null, banner_position: null, banner_position_mobile: null } as unknown as never)
      .eq('id', userId);
    if (error) return NextResponse.json({ error: error.message }, { status: 502 });
    return NextResponse.json({ ok: true, banner_url: null });
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'No image uploaded.' }, { status: 400 });
  }
  if (!file.type.startsWith('image/')) {
    return NextResponse.json({ error: 'File must be an image.' }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: 'Image must be 5 MB or smaller.' }, { status: 400 });
  }

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `${userId}/banner.${ext}`;
  const bytes = Buffer.from(await file.arrayBuffer());

  const { error: upErr } = await admin.storage
    .from('avatars')
    .upload(path, bytes, { upsert: true, contentType: file.type });
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 502 });

  const { data: pub } = admin.storage.from('avatars').getPublicUrl(path);
  const bannerUrl = `${pub.publicUrl}?t=${Date.now()}`;

  // Center the image by default; the DJ can fine-tune position in their own
  // banner editor later. Only set a default position if none is stored yet.
  const { data: existing } = await admin
    .from('users')
    .select('banner_position, banner_position_mobile')
    .eq('id', userId)
    .maybeSingle();
  const ex = (existing as { banner_position?: string | null; banner_position_mobile?: string | null } | null) || {};
  const patch: Record<string, string> = { banner_url: bannerUrl };
  if (!ex.banner_position) patch.banner_position = '50% 50%';
  if (!ex.banner_position_mobile) patch.banner_position_mobile = '50% 50%';

  const { error } = await admin
    .from('users')
    .update(patch as unknown as never)
    .eq('id', userId);
  if (error) return NextResponse.json({ error: error.message }, { status: 502 });

  return NextResponse.json({ ok: true, banner_url: bannerUrl });
}
