import { AVATAR_VARIANT_SIZES, variantPath } from '@/lib/images/variants';

/**
 * Where a manual profile photo lives in the `avatars` bucket (Q-190).
 *
 *   now:    `${athleteId}/${uuid}.${ext}`  + `${athleteId}/sized/${uuid}@128.webp`, `@512.webp`
 *   before: `${athleteId}.${ext}`          + `sized/${athleteId}@128.webp`, `@512.webp`
 *
 * Every reader draws `athletes.avatar_url` as stored, so rows with either shape keep rendering;
 * nothing builds an avatar URL from the athlete id.
 */

const SAFE_EXT = /^[a-z0-9]{1,5}$/;

/**
 * A fresh object path for one upload. The extension comes from the file name, else `jpg`.
 * Since #1419 the avatar route stores only JPEGs it made (newJpegAvatarPath); this stays for the
 * tests that pin the older paths' shape, which old URLs still have.
 */
export function newAvatarPath(athleteId: string, fileName: string, unique: string): string {
  const raw = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  const ext = SAFE_EXT.test(raw) ? raw : 'jpg';
  return `${athleteId}/${unique}.${ext}`;
}

/** A fresh object path for a photo the server re-encoded itself, which is always a JPEG. */
export function newJpegAvatarPath(athleteId: string, unique: string): string {
  return `${athleteId}/${unique}.jpg`;
}

/**
 * The objects behind a stored avatar URL (the original and its sized variants), when — and only
 * when — it is this athlete's own upload in our avatars bucket: same origin as `bucketUrl` (any
 * public URL from the same bucket), the public avatars path, and a name that is `athleteId`'s.
 * Anything else (Strava/Google photo, another project, another member's path) → `[]`.
 */
export function avatarObjectPaths(storedUrl: string, bucketUrl: string, athleteId: string): string[] {
  let stored: URL;
  let bucket: URL;
  try {
    stored = new URL(storedUrl);
    bucket = new URL(bucketUrl);
  } catch {
    return [];
  }
  if (stored.origin !== bucket.origin) return [];
  const m = /^\/storage\/v1\/object\/public\/avatars\/(.+)$/.exec(stored.pathname);
  if (!m) return [];
  let path: string;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    return [];
  }
  if (path.includes('..') || path.includes('\\')) return [];
  const legacy = path.startsWith(`${athleteId}.`) && !path.includes('/');
  const current = path.startsWith(`${athleteId}/`) && path.split('/').length === 2 && path.length > athleteId.length + 1;
  if (!legacy && !current) return [];
  return [path, ...AVATAR_VARIANT_SIZES.map((size) => variantPath(path, size))];
}

/**
 * Why sharp refused a photo, from its error text: too many pixels (413), a file it can't read as a
 * photo (415), or null for a server-side failure (out of memory, libvips), which is a 500 and not
 * the photo's format.
 */
export function avatarDecodeRefusal(message: string): 'pixels' | 'format' | null {
  if (/pixel limit/i.test(message)) return 'pixels';
  if (/insufficient memory|out of memory|bad_alloc/i.test(message)) return null;
  if (/unsupported image format|corrupt|input buffer|vipsjpeg|vipsforeign|heif|jpeg|png|webp|gif|avif|premature|invalid|bad seek|not a known file format/i.test(message)) return 'format';
  return null;
}
