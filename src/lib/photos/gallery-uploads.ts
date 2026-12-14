// Staff web upload into the gallery (task 221) — the pure half: limits, file checks, layout.
// Albums are the ones /api/photos/albums already lists (#289): `week:<Sunday>` or `event:<id>`,
// parsed by the same parseAlbumKey, so an uploaded photo belongs to an album a member can open.
// Variants come from #255's renderVariants (sharp, EXIF-rotated, WebP); only the 640 and 1080
// copies are stored, re-encoded, so no EXIF/GPS from the camera original ever reaches the bucket.
import { parseAlbumKey } from './albums';

export const GALLERY_BUCKET = 'gallery-uploads';
export const GALLERY_SIZES = [640, 1080] as const;
/** Per file, the same cap as a feed photo. */
export const GALLERY_MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Per request — the web client sends a big selection in batches of this many. */
export const GALLERY_MAX_FILES = 10;
export const GALLERY_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
export const GALLERY_SIGNED_SECONDS = 600;
export const GALLERY_PAGE_DEFAULT = 60;
export const GALLERY_PAGE_MAX = 120;

/** `<photoId>@640.webp` — flat, one id per photo; nothing in the path names a person. */
export const galleryPath = (photoId: string, size: number) => `${photoId}@${size}.webp`;

export type FileCheck = { ok: true } | { ok: false; error: 'type' | 'size' | 'empty' };

export function checkGalleryFile(f: { type: string; size: number }): FileCheck {
  if (!f.size) return { ok: false, error: 'empty' };
  if (!GALLERY_ALLOWED_TYPES.includes(f.type)) return { ok: false, error: 'type' };
  if (f.size > GALLERY_MAX_FILE_BYTES) return { ok: false, error: 'size' };
  return { ok: true };
}

/** A valid album key, normalised, or null. */
export function cleanAlbumKey(raw: unknown): string | null {
  const k = parseAlbumKey(typeof raw === 'string' ? raw.trim() : null);
  return k ? `${k.kind}:${k.value}` : null;
}

export const galleryUnmigrated = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /gallery_photos/.test(e.message || ''));
