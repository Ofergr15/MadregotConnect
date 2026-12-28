import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { IMMUTABLE_CACHE_SECONDS } from '@/lib/images/variants';
import { requireSession, authError } from '@/lib/auth-session';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// Mirrors /api/feed/media's upload recipe (size/type gate, service-role upload,
// public URL back), but targets the `badge-icons` bucket (migration 059) and is
// staff-only instead of any-athlete, since only the admin Badge Manager writes here.
const MAX_BYTES = 4 * 1024 * 1024;
const ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * POST /api/admin/badges/icon  (multipart: file)
 *
 * Uploads one badge icon image to the public `badge-icons` bucket and returns
 * its public URL, for the Badge Manager create-form to pass as `iconUrl` to
 * POST /api/admin/badges.
 */
export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  if (!auth.user.isStaff) {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
  }

  try {
    const form = await request.formData();
    const file = form.get('file') as File | null;
    if (!file) return NextResponse.json({ error: 'file required' }, { status: 400 });

    if (!file.type.startsWith('image/') || !ALLOWED.includes(file.type)) {
      return NextResponse.json(
        { error: 'Only JPEG, PNG or WebP images are supported' },
        { status: 400 },
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'Image is too large (max 4MB)' }, { status: 400 });
    }

    const supabase = createServerClient();
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';

    const path = `${crypto.randomUUID()}.${ext}`;
    const buffer = Buffer.from(await file.arrayBuffer());

    const { error: uploadError } = await supabase.storage
      .from('badge-icons')
      .upload(path, buffer, { contentType: file.type, upsert: false, cacheControl: IMMUTABLE_CACHE_SECONDS });
    if (uploadError) {
      console.error('[api/admin/badges/icon]', errorCode(uploadError));
      return NextResponse.json({ error: 'Upload failed' }, { status: 500 });
    }

    const { data: urlData } = supabase.storage.from('badge-icons').getPublicUrl(path);

    return NextResponse.json({ path, url: urlData.publicUrl });
  } catch (err: unknown) {
    console.error('Badge icon upload error:', errorCode(err));
    console.error('[api/admin/badges/icon]', errorCode(err));
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
