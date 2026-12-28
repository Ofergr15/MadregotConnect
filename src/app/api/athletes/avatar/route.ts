import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { createServerClient } from '@/lib/supabase/server';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { randomUUID } from 'node:crypto';
import { AVATAR_VARIANT_SIZES, IMMUTABLE_CACHE_SECONDS, withVariantMarker } from '@/lib/images/variants';
import { storeVariants } from '@/lib/images/variants-server';
import { avatarDecodeRefusal, avatarObjectPaths, newJpegAvatarPath } from '@/lib/images/avatar-paths';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** What the client is told when the upload fails; the cause stays in the server log. */
const UPLOAD_FAILED = 'Upload failed, please try again';
/**
 * What a profile photo may weigh. Below the hosting platform's request limit (about 4.5 MB, which
 * answers with its own non-JSON 413), so this answer is the one a too-large upload really gets. The
 * web page shrinks a photo before it sends it; the iPhone app sends a JPEG it compressed.
 */
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;
/** The longest side of the stored photo; a profile photo is never shown larger. */
const AVATAR_MAX_PX = 1024;
/** Pixels sharp may decode: a 48 MP phone photo fits, an image that only claims huge dimensions does not. */
const AVATAR_MAX_INPUT_PIXELS = 60_000_000;
/** Raster photo formats only: no vector (SVG) or document (TIFF, PDF) input is decoded. */
const AVATAR_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);
const TOO_LARGE = { error: 'Photo is too large (max 4 MB)', code: 'payload_too_large' } as const;
const TOO_MANY_PIXELS = { error: 'Photo dimensions are too large', code: 'photo_dimensions' } as const;
const BAD_FORMAT = { error: 'This photo format cannot be used, please send a JPEG or PNG', code: 'photo_format' } as const;


// Upload a manual profile photo → avatars bucket → save on the athlete.
//
// Self-or-staff on the `athleteId` in the form. The avatar_url lands on that
// athlete's row, so an unchecked athleteId meant anyone could replace any
// club member's profile photo with any image — visible to the whole club in the
// feed, leaderboards and member list, with nothing to show who did it.
//
// Q-190: every upload is a NEW object, `${athleteId}/${uuid}.${ext}` (lib/images/avatar-paths.ts),
// never an upsert over `${athleteId}.${ext}`. With the stable path an old link (a cached feed
// page, a copied URL, the optimizer's copy) kept serving the newest photo, and a replaced photo
// was never really gone. Once the new URL is saved, the previous upload and its variants are
// deleted, best effort: a failed delete is logged and the upload still succeeds.
// The stored object is always a JPEG the server made (no EXIF, no location), so its extension is
// always `jpg` from now on; older rows keep their own extension and are still cleaned up.

export async function POST(request: Request) {
  // Q-163: a body that isn't multipart is the caller's mistake, not a server failure.
  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data/i.test(contentType)) {
    return NextResponse.json({ error: 'Content-Type must be multipart/form-data' }, { status: 400 });
  }
  try {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: 'Malformed multipart/form-data body' }, { status: 400 });
    }
    const file = form.get('file');
    const athleteId = form.get('athleteId');

    if (!file || !athleteId) {
      return NextResponse.json({ error: 'file and athleteId required' }, { status: 400 });
    }
    // Q-163: a text part named `file` (or a file part named `athleteId`) is a
    // malformed request, not a crash on `file.type` further down.
    if (typeof file === 'string' || typeof athleteId !== 'string') {
      return NextResponse.json({ error: 'file must be a file part and athleteId a text field' }, { status: 400 });
    }
    // The type the client sent is not trusted (some pickers send none, or application/octet-stream):
    // sharp decides what the file is, below. Only an explicit non-image type is refused here.
    if (file.type && !file.type.startsWith('image/') && file.type !== 'application/octet-stream') {
      return NextResponse.json({ error: 'file must be an image' }, { status: 400 });
    }
    if (file.size > MAX_AVATAR_BYTES) {
      return NextResponse.json(TOO_LARGE, { status: 413 });
    }

    const { denied } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;

    const supabase = createServerClient();
    // Re-encoded here, whatever the file said it was: the stored photo is a JPEG that sharp made,
    // so its type and name are ours and it carries no metadata (sharp writes none, so no location
    // either). A file sharp cannot read is refused rather than stored as sent.
    let buffer: Buffer;
    try {
      const img = sharp(Buffer.from(await file.arrayBuffer()), {
        limitInputPixels: AVATAR_MAX_INPUT_PIXELS,
        // A file with a small flaw that libvips only warns about still decodes; one it can't read
        // to the end (a cut-off download) is refused: there would be no whole photo to store.
        failOn: 'error',
      });
      const meta = await img.metadata();
      if (!meta.format || !AVATAR_FORMATS.has(meta.format)) {
        return NextResponse.json(BAD_FORMAT, { status: 415 });
      }
      buffer = await img
        .rotate()
        .resize(AVATAR_MAX_PX, AVATAR_MAX_PX, { fit: 'inside', withoutEnlargement: true })
        // JPEG has no transparency: a cut-out portrait or logo goes on white, not on black.
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      // The error text only (no path, no id): enough to tell a run of refusals apart.
      console.warn('Avatar upload: photo not decoded:', message.slice(0, 120));
      const refusal = avatarDecodeRefusal(message);
      if (refusal === 'pixels') return NextResponse.json(TOO_MANY_PIXELS, { status: 413 });
      if (refusal === 'format') return NextResponse.json(BAD_FORMAT, { status: 415 });
      // Not the photo's fault (memory, libvips): the server failed, the format is fine.
      console.error('Avatar upload: photo processing failed:', message.slice(0, 120));
      return NextResponse.json({ error: UPLOAD_FAILED, code: 'internal' }, { status: 500 });
    }
    // A new path per upload, so a new photo is a new URL (what makes the year-long cache
    // safe) and an old URL stops working once its object is deleted below. `?v=` stays on
    // the stored URL for clients that key on it.
    const path = newJpegAvatarPath(athleteId, randomUUID());
    const previousUrl = await currentAvatarUrl(supabase, athleteId);

    const { error: uploadError } = await supabase.storage
      .from('avatars')
      .upload(path, buffer, { contentType: 'image/jpeg', upsert: false, cacheControl: IMMUTABLE_CACHE_SECONDS });
    if (uploadError) {
      // The storage error names buckets, policies and paths: logged here, never sent.
      console.error('Avatar upload: storage rejected the upload:', errorCode(uploadError));
      return NextResponse.json({ error: UPLOAD_FAILED, code: 'internal' }, { status: 500 });
    }

    const { data: urlData } = supabase.storage.from('avatars').getPublicUrl(path);
    const avatarUrl = `${urlData.publicUrl}?v=${Date.now()}`;
    // 128/512 px square WebP copies (lib/images/variants.ts). Best effort: if they
    // fail, the photo still saves, just without the `sz` marker.
    const sizes = await storeVariants(supabase.storage.from('avatars'), buffer, path, AVATAR_VARIANT_SIZES, { square: true });
    const storedUrl = withVariantMarker(avatarUrl, sizes);

    const { error: updateError } = await supabase
      .from('athletes')
      .update({ avatar_url: storedUrl })
      .eq('id', athleteId);
    if (updateError) throw updateError;

    await removePrevious(supabase, athleteId, previousUrl, urlData.publicUrl, path);

    return NextResponse.json({ avatarUrl: storedUrl });
  } catch (err: unknown) {
    console.error('Avatar upload error:', errorCode(err));
    return NextResponse.json({ error: UPLOAD_FAILED, code: 'internal' }, { status: 500 });
  }
}

type Db = ReturnType<typeof createServerClient>;

/** The avatar_url on the row before this upload, or null (no row, no photo, or the read failed). */
async function currentAvatarUrl(supabase: Db, athleteId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.from('athletes').select('avatar_url').eq('id', athleteId).maybeSingle();
    if (error) return null;
    const url = (data as { avatar_url?: unknown } | null)?.avatar_url;
    return typeof url === 'string' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Deletes the previous upload (and its sized variants) once the new URL is saved. Best effort:
 * nothing here can fail the upload. Only objects that are this athlete's own avatar in our
 * bucket are touched (lib/images/avatar-paths.ts): a Strava/Google URL, another project's URL
 * or someone else's path is left alone. The log carries no ids, paths or URLs.
 */
async function removePrevious(supabase: Db, athleteId: string, previousUrl: string | null, newPublicUrl: string, newPath: string) {
  if (!previousUrl) return;
  try {
    const paths = avatarObjectPaths(previousUrl, newPublicUrl, athleteId).filter((p) => p !== newPath);
    if (paths.length === 0) return;
    const { error } = await supabase.storage.from('avatars').remove(paths);
    if (error) console.warn('Avatar upload: previous photo not deleted (storage error)');
  } catch {
    console.warn('Avatar upload: previous photo not deleted (exception)');
  }
}
