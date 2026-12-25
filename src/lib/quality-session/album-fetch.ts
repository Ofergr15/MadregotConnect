import { createHash } from 'crypto';
import sharp from 'sharp';
import type { createServerClient } from '@/lib/supabase/server';
import { IMMUTABLE_CACHE_SECONDS } from '@/lib/images/variants';
import { withoutYouthTagged, youthTaggedPhotoIds } from '@/lib/photos/youth-guard';
import {
  ALBUM_HOSTS, IMAGE_HOSTS, driveFolderGridUrl, driveIdOfImage, driveFolderImages, googlePhotosImages,
  isAllowedHost, parseAlbumLink,
} from './album-import';

// Fetching an album's photos — the server half of album-import.ts, shared by the
// screen's "paste a link" (POST /api/quality-session/photos/import) and the
// automatic folder of the morning (auto-photos.ts).

type Db = ReturnType<typeof createServerClient>;

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export interface PulledMedia { path: string; url: string; w: number | null; h: number | null }
export type AlbumResult =
  | { ok: true; media: PulledMedia[]; found: number }
  | { ok: false; error: 'unsupported' | 'not-shared' | 'no-photos' | 'tags-unread' };

/** A GET that only ever talks to the allowed Google hosts, redirects included. */
async function googleGet(url: string, hosts: string[], ms = 12_000): Promise<Response | null> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!isAllowedHost(current, hosts)) return null;
    const res = await fetch(current, { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(ms) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return null;
      current = new URL(next, current).toString();
      continue;
    }
    return res;
  }
  return null;
}

/** The photo URLs in the album, without downloading any of them. */
export async function albumPhotoUrls(link: string): Promise<{ ok: true; urls: string[] } | { ok: false; error: 'unsupported' | 'not-shared' | 'no-photos' }> {
  const album = parseAlbumLink(link.trim());
  if (!album) return { ok: false, error: 'unsupported' };
  const page = await googleGet(album.kind === 'drive' ? driveFolderGridUrl(album.folderId) : album.url, ALBUM_HOSTS);
  if (!page || !page.ok) return { ok: false, error: 'not-shared' };
  const html = await page.text();
  const urls = album.kind === 'drive' ? driveFolderImages(html, 100) : googlePhotosImages(html, 100);
  // A login wall answers 200 with Google's sign-in page and no photos in it.
  if (urls.length === 0) return { ok: false, error: /accounts\.google\.com|ServiceLogin/.test(html) ? 'not-shared' : 'no-photos' };
  return { ok: true, urls };
}

/**
 * The album's first `max` photos (after `skip`), each shrunk to 1600 px JPEG and
 * filed in feed-media under `prefix` — so the feed never depends on Drive later.
 */
/**
 * Where an imported photo is filed. Random by default (every import a new copy, as before); with
 * `stableKeys` (photos_drive_v2, #101) a hash of the source — the album URL or the Drive file id — so a
 * second import of the same album finds the files already there instead of storing them again.
 */
export function mediaPath(prefix: string, key: string | null): string {
  if (!key) return `${prefix}/${crypto.randomUUID()}.jpg`;
  return `${prefix}/import-${createHash('sha256').update(key).digest('hex').slice(0, 32)}.jpg`;
}
/** Supabase storage's "already exists" (409 / Duplicate) — the dedupe hit, not a failure. */
export function isAlreadyThere(error: { message?: string; statusCode?: string | number } | null): boolean {
  if (!error) return false;
  return String(error.statusCode ?? '') === '409' || /already exists|duplicate/i.test(error.message || '');
}

/**
 * What may be copied to feed-media, a public bucket with permanent links: not a photo a youth runner is tagged in, by
 * the albums' own guard, for its strictest viewer (the card is for everybody). Null = the tags were not read, so
 * nothing is copied. A Google Photos album can't be tagged in the app, so it has no ids to ask about.
 */
async function copyable<T>(supabase: Db, items: T[], driveId: (t: T) => string | null): Promise<T[] | null> {
  const hidden = await youthTaggedPhotoIds(supabase, {}, items.map(driveId).filter((id): id is string => !!id));
  return hidden === 'all' ? null : withoutYouthTagged(items, (t) => driveId(t) ?? '', hidden);
}

export async function pullAlbumPhotos(
  supabase: Db,
  link: string,
  opts: { prefix: string; max: number; skip?: number; stableKeys?: boolean },
): Promise<AlbumResult> {
  const list = await albumPhotoUrls(link);
  if (!list.ok) return list;
  const urls = await copyable(supabase, list.urls, driveIdOfImage);
  if (!urls) return { ok: false, error: 'tags-unread' };
  const media: PulledMedia[] = [];
  const seen = new Set<string>();
  for (const src of urls.slice(opts.skip ?? 0)) {
    if (media.length >= opts.max) break;
    if (opts.stableKeys) { if (seen.has(src)) continue; seen.add(src); }
    try {
      const res = await googleGet(src, IMAGE_HOSTS, 15_000);
      if (!res?.ok || !(res.headers.get('content-type') || '').startsWith('image/')) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_IMAGE_BYTES) continue;
      // .rotate() applies the EXIF orientation, so a portrait phone photo stays upright.
      const { data, info } = await sharp(buf).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
      const path = mediaPath(opts.prefix, opts.stableKeys ? `album:${src}` : null);
      const { error } = await supabase.storage.from('feed-media').upload(path, data, { contentType: 'image/jpeg', upsert: false, cacheControl: IMMUTABLE_CACHE_SECONDS });
      // photos_drive_v2 (#101): the same file imported again lands on the same path — reuse it, store nothing.
      if (error && !(opts.stableKeys && isAlreadyThere(error))) continue;
      media.push({ path, url: supabase.storage.from('feed-media').getPublicUrl(path).data.publicUrl, w: info.width, h: info.height });
    } catch { /* one unreadable file must not stop the rest */ }
  }
  if (media.length === 0) return { ok: false, error: 'no-photos' };
  return { ok: true, media, found: list.urls.length };
}


/**
 * Drive photos by id into feed-media, the way pullAlbumPhotos files an album's: 1600 px
 * JPEG, upright. For the session folder, whose photos (subfolders included) are listed
 * through the Drive API (lib/photos/drive-browse folderPhotosNow), not scraped.
 * `ids` is the whole list and `skip` how many of it the card already has: skipping before the tagged ones are
 * out would count one of them as copied, and copy its neighbour twice.
 */
export async function pullDrivePhotos(
  supabase: Db,
  ids: string[],
  opts: { prefix: string; max: number; skip?: number; stableKeys?: boolean },
): Promise<AlbumResult> {
  const allowed = await copyable(supabase, ids, (id) => id);
  if (!allowed) return { ok: false, error: 'tags-unread' };
  const { fetchPhotoImage, FULL } = await import('@/lib/photos/drive-browse');
  const media: PulledMedia[] = [];
  const seen = new Set<string>();
  for (const id of allowed.slice(opts.skip ?? 0)) {
    if (media.length >= opts.max) break;
    if (opts.stableKeys) { if (seen.has(id)) continue; seen.add(id); }
    try {
      const img = await fetchPhotoImage(id, FULL);
      if (!img) continue;
      const buf = Buffer.from(await new Response(img.body).arrayBuffer());
      if (buf.length > MAX_IMAGE_BYTES) continue;
      const { data, info } = await sharp(buf).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
      const path = mediaPath(opts.prefix, opts.stableKeys ? `drive:${id}` : null);
      const { error } = await supabase.storage.from('feed-media').upload(path, data, { contentType: 'image/jpeg', upsert: false, cacheControl: IMMUTABLE_CACHE_SECONDS });
      // photos_drive_v2 (#101): the same file imported again lands on the same path — reuse it, store nothing.
      if (error && !(opts.stableKeys && isAlreadyThere(error))) continue;
      media.push({ path, url: supabase.storage.from('feed-media').getPublicUrl(path).data.publicUrl, w: info.width, h: info.height });
    } catch { /* one unreadable file must not stop the rest */ }
  }
  if (media.length === 0) return { ok: false, error: 'no-photos' };
  return { ok: true, media, found: ids.length };
}
