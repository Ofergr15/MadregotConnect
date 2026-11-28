import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { renderVariants } from '@/lib/images/variants-server';
import { GALLERY_BUCKET, GALLERY_SIGNED_SECONDS, GALLERY_SIZES, galleryPath } from './gallery-uploads';

// The storage half of lib/photos/gallery-uploads.ts (task 221). Service role only.

export type StoredPhoto = { id: string; width: number | null; height: number | null };

/**
 * Renders the 640/1080 WebP copies and uploads them. Returns null when sharp can't decode the
 * file (e.g. a HEIC this build can't read) or a storage write failed — then nothing of that
 * photo is left behind.
 */
export async function storeGalleryPhoto(db: SupabaseClient, input: Buffer): Promise<(StoredPhoto & { paths: [string, string] }) | null> {
  const id = randomUUID();
  let rendered;
  try {
    rendered = await renderVariants(input, `${id}.jpg`, GALLERY_SIZES, { square: false });
  } catch (err) {
    console.warn('[gallery] render failed:', (err as Error)?.message);
    return null;
  }
  const bucket = db.storage.from(GALLERY_BUCKET);
  const done: string[] = [];
  for (const v of rendered) {
    const path = galleryPath(id, v.size);
    const { error } = await bucket.upload(path, v.body, { contentType: 'image/webp', upsert: false, cacheControl: '31536000' });
    if (error) {
      console.warn('[gallery] upload failed:', path, error.message);
      if (done.length) await bucket.remove(done).catch(() => undefined);
      return null;
    }
    done.push(path);
  }
  const big = rendered[rendered.length - 1];
  return { id, width: big?.width ?? null, height: big?.height ?? null, paths: [galleryPath(id, 640), galleryPath(id, 1080)] };
}

/** path → signed URL (GALLERY_SIGNED_SECONDS). A path the bucket can't sign is left out. */
export async function signGalleryPaths(db: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!paths.length) return out;
  const { data, error } = await db.storage.from(GALLERY_BUCKET).createSignedUrls(paths, GALLERY_SIGNED_SECONDS);
  if (error) throw new Error(error.message);
  for (const r of (data || []) as Array<{ path: string | null; signedUrl: string | null }>) {
    if (r.path && r.signedUrl) out.set(r.path, r.signedUrl);
  }
  return out;
}
