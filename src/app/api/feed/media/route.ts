import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { createServerClient } from '@/lib/supabase/server';
import { isYouthCaller, youthAthleteIds } from '@/lib/youth/world';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { requireAthlete, authError } from '@/lib/auth-session';
import { MAX_MEDIA_BYTES, isAllowedMediaType, extensionForMimeType } from '@/lib/feed/media';
import { internalErrorBody } from '@/lib/api-error';
import { IMMUTABLE_CACHE_SECONDS, PHOTO_VARIANT_SIZES, withVariantMarker } from '@/lib/images/variants';
import { storeVariants } from '@/lib/images/variants-server';

export const dynamic = 'force-dynamic';

/** Flag `youth_photos` (club scope, default off). A read that cannot answer counts as off (no youth photo). */
async function youthPhotosOn(db: ReturnType<typeof createServerClient>): Promise<boolean> {
  try {
    const rows = await enablementRows('youth_photos', db as never);
    return rows ? resolveClubScope('youth_photos', rows) : false;
  } catch {
    return false;
  }
}

/** What the client is told when the upload fails; the cause stays in the server log. */
const UPLOAD_FAILED = 'Upload failed, please try again';

/**
 * POST /api/feed/media  (multipart: file, w?, h?)
 *
 * Uploads one post image to the public `feed-media` bucket and returns the descriptor
 * the composer then passes to /api/feed/posts.
 *
 * Paths are namespaced by the athlete id taken from the VERIFIED JWT — never from a
 * client-supplied id — so one member cannot write into another's namespace.
 */
export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const form = await request.formData();
    const file = form.get('file') as File | null;
    if (!file) return NextResponse.json({ error: 'file required' }, { status: 400 });

    if (!isAllowedMediaType(file.type)) {
      return NextResponse.json(
        { error: 'Only JPEG, PNG, WebP or HEIC images are supported' },
        { status: 400 },
      );
    }
    if (file.size > MAX_MEDIA_BYTES) {
      return NextResponse.json({ error: 'Image is too large (max 8MB)' }, { status: 400 });
    }

    const supabase = createServerClient();
    let ext = extensionForMimeType(file.type);
    let contentType = file.type;
    let buffer = Buffer.from(await file.arrayBuffer());

    // Y3: a U21 youth's photo never carries a location. The image is re-encoded server-side (sharp drops
    // EXIF/XMP, GPS included; `rotate()` bakes the orientation in first) — the client's resize is not
    // trusted for a minor. A file sharp cannot read (e.g. HEIC) is refused rather than stored with its
    // metadata. Fails closed: a failed youth read strips too.
    const youth = await youthAthleteIds(supabase);
    // S5 (flag `youth_photos`, club scope, default OFF): photos in the youth world are a switch of their own. Off → a
    // known youth's upload is refused before anything is stored. A failed youth read does not refuse (adults keep
    // uploading); it still strips below, as Y3.
    if (!auth.user.isStaff && auth.user.athleteId && youth.ids.has(auth.user.athleteId) && !(await youthPhotosOn(supabase))) {
      return NextResponse.json({ error: 'Photos are not available yet', code: 'youth_photos_off' }, { status: 403 });
    }
    if (await isYouthCaller(supabase, auth.user, youth)) {
      try {
        buffer = await sharp(buffer).rotate().jpeg({ quality: 85 }).toBuffer();
        ext = 'jpg';
        contentType = 'image/jpeg';
      } catch {
        return NextResponse.json({ error: 'This photo format cannot be used, please send a JPEG or PNG', code: 'youth_photo_format' }, { status: 415 });
      }
    }

    // crypto.randomUUID is available in the Node runtime Next uses for route handlers.
    const path = `${auth.user.athleteId}/${crypto.randomUUID()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('feed-media')
      .upload(path, buffer, { contentType, upsert: false, cacheControl: IMMUTABLE_CACHE_SECONDS });
    if (uploadError) {
      // The storage error names buckets, policies and paths: logged here, never sent.
      console.error('Feed media upload: storage rejected the upload:', uploadError.message);
      return NextResponse.json({ error: UPLOAD_FAILED }, { status: 500 });
    }

    const { data: urlData } = supabase.storage.from('feed-media').getPublicUrl(path);
    // 640/1080 px WebP copies for the feed list (lib/images/variants.ts); the original stays for the lightbox.
    const sizes = await storeVariants(supabase.storage.from('feed-media'), buffer, path, PHOTO_VARIANT_SIZES, { square: false });

    // Intrinsic dimensions come from the client (it already decoded the image to
    // resize it). They're only used to reserve aspect-ratio space in the feed and
    // avoid layout shift, so a missing or wrong value is cosmetic, never a security
    // concern — hence no server-side image parsing.
    const w = Number(form.get('w')) || null;
    const h = Number(form.get('h')) || null;

    return NextResponse.json({
      media: { path, url: withVariantMarker(urlData.publicUrl, sizes), w: Number.isFinite(w) ? w : null, h: Number.isFinite(h) ? h : null, sizes },
    });
  } catch (err: unknown) {
    console.error('Feed media upload error:', err);
    return NextResponse.json({ error: UPLOAD_FAILED }, { status: 500 });
  }
}
