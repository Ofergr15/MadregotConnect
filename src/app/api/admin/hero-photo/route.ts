import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { IMMUTABLE_CACHE_SECONDS } from '@/lib/images/variants';
import { avatarDecodeRefusal } from '@/lib/images/avatar-paths';
import { HERO_PHOTO_BUCKET, HERO_PHOTO_FOLDER, HERO_PHOTO_KEY, heroPhotoPath } from '@/lib/hero-photo/setting';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// The photo at the top of מקצועי, for every member at once. Admin only (super user or the `admin`
// role, from the verified session). Read by the app through GET /api/hero-photo.
//
//   POST multipart { file } -> { url }   400 | 413 payload_too_large, photo_dimensions | 415 photo_format
//   DELETE                  -> { url: null }   back to the photo the app ships with
//
// As a profile photo (api/athletes/avatar): sharp re-encodes it, so what is stored is a JPEG of ours
// with no location or other metadata. A new object per upload; the one before is deleted, best effort.

/** Below the hosting platform's own request limit (about 4.5 MB). */
const MAX_BYTES = 4 * 1024 * 1024;
/** The photo is as wide as the phone: 440 pt at 3x, with room for the crop. */
const MAX_PX = 1600;
const MAX_INPUT_PIXELS = 60_000_000;
const FORMATS = new Set(['jpeg', 'png', 'webp', 'avif', 'heif']);

type Db = ReturnType<typeof createServerClient>;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failed = (code: string, status: number) => json({ error: code, code }, status);

async function adminOnly(request: Request): Promise<Response | null> {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!(caller.isSuperUser || hasRole(caller, 'admin'))) return json({ error: 'Not authorized.', code: 'admin_required' }, 403);
  return null;
}

export async function POST(request: Request) {
  const denied = await adminOnly(request);
  if (denied) return denied;
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get('file');
  } catch {
    return failed('bad_body', 400);
  }
  if (!file || typeof file === 'string') return failed('file_required', 400);
  if (file.size > MAX_BYTES) return failed('payload_too_large', 413);

  let photo: Buffer;
  try {
    const img = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
    const { format } = await img.metadata();
    if (!format || !FORMATS.has(format)) return failed('photo_format', 415);
    photo = await img.rotate()
      .resize(MAX_PX, MAX_PX, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch (err) {
    const refusal = avatarDecodeRefusal(err instanceof Error ? err.message : '');
    if (refusal === 'pixels') return failed('photo_dimensions', 413);
    if (refusal === 'format') return failed('photo_format', 415);
    console.error('[api/admin/hero-photo] decode', errorCode(err));
    return failed('failed', 500);
  }

  const supabase = createServerClient();
  try {
    const before = await stored(supabase);
    const path = `${HERO_PHOTO_FOLDER}/${randomUUID()}.jpg`;
    const bucket = supabase.storage.from(HERO_PHOTO_BUCKET);
    const { error } = await bucket.upload(path, photo, { contentType: 'image/jpeg', upsert: false, cacheControl: IMMUTABLE_CACHE_SECONDS });
    if (error) throw error;
    const url = bucket.getPublicUrl(path).data.publicUrl;
    const { error: saveError } = await supabase.from('app_settings')
      .upsert({ key: HERO_PHOTO_KEY, value: url, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (saveError) {
      await remove(supabase, path); // nothing points at it
      throw saveError;
    }
    await remove(supabase, heroPhotoPath(before));
    return json({ url });
  } catch (err) {
    console.error('[api/admin/hero-photo] save', errorCode(err));
    return failed('failed', 500);
  }
}

export async function DELETE(request: Request) {
  const denied = await adminOnly(request);
  if (denied) return denied;
  const supabase = createServerClient();
  try {
    const before = await stored(supabase);
    const { error } = await supabase.from('app_settings').delete().eq('key', HERO_PHOTO_KEY);
    if (error) throw error;
    await remove(supabase, heroPhotoPath(before));
    return json({ url: null });
  } catch (err) {
    console.error('[api/admin/hero-photo] delete', errorCode(err));
    return failed('failed', 500);
  }
}

async function stored(supabase: Db): Promise<string | null> {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', HERO_PHOTO_KEY).maybeSingle();
  if (error) throw error;
  const value = (data as { value?: unknown } | null)?.value;
  return typeof value === 'string' ? value : null;
}

/** Best effort: a photo that stays behind does not fail the change. Only an object this route made (heroPhotoPath). */
async function remove(supabase: Db, path: string | null) {
  if (!path) return;
  try {
    const { error } = await supabase.storage.from(HERO_PHOTO_BUCKET).remove([path]);
    if (error) console.warn('[api/admin/hero-photo] old photo not deleted');
  } catch {
    console.warn('[api/admin/hero-photo] old photo not deleted');
  }
}
