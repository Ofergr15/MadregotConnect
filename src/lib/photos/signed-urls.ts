import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Signed, expiring links for the photos module's images and videos (split out of
 * drive-browse.ts, task 260): pure HMAC over ENCRYPTION_KEY, no Drive client. An <img> or
 * <video> cannot send the bearer token, and the files must stay club-only, so each URL
 * binds the file id (and the size) and expires — see drive-browse.ts for the full story.
 */

const IMAGE_URL_TTL = 60 * 60 * 6;

// ── Signed image URLs ──────────────────────────────────────────────────────────

const LABEL = 'photo-url-v1';
function sign(payload: string): string | null {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) return null;
  return createHmac('sha256', `${LABEL}:${key}`).update(payload).digest('base64url').slice(0, 32);
}

/** `/api/photos/browse/img?…` for one file at one size, valid for IMAGE_URL_TTL. */
export function signedImageUrl(fileId: string, size: number, now = Date.now()): string | null {
  const exp = Math.floor(now / 1000) + IMAGE_URL_TTL;
  // Rounded up to a 6-hour boundary, so the URL of a photo stays the same for six
  // hours: the browser's cache and the CDN's (img route) can then actually be hit.
  // An hour's rounding minted a new URL — a cache miss and two Drive round trips —
  // for every photo every hour. A link still expires, between 6 and 12 hours out.
  const e = Math.ceil(exp / IMAGE_URL_TTL) * IMAGE_URL_TTL;
  const sig = sign(`${fileId}.${size}.${e}`);
  return sig ? `/api/photos/browse/img?id=${encodeURIComponent(fileId)}&s=${size}&e=${e}&sig=${sig}` : null;
}

export function verifyImageUrl(fileId: string, size: number, exp: number, sig: string, now = Date.now()): boolean {
  if (!Number.isFinite(exp) || exp < Math.floor(now / 1000)) return false;
  const want = sign(`${fileId}.${size}.${exp}`);
  if (!want || want.length !== sig.length) return false;
  return timingSafeEqual(Buffer.from(want), Buffer.from(sig));
}

// ── Video playback ─────────────────────────────────────────────────────────────

const VIDEO_LABEL = 'video-url-v1';
const VIDEO_URL_TTL = 60 * 60 * 6;

/**
 * `/api/photos/browse/video?…` — the ORIGINAL, streamed from Drive in ranges, signed and
 * expiring like the images. The fallback until a video has its small viewing copy
 * (mockup photos-videos, option ב); also what "לשמור" downloads at full quality.
 */
export function signedVideoUrl(fileId: string, now = Date.now()): string | null {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) return null;
  const e = Math.ceil((Math.floor(now / 1000) + VIDEO_URL_TTL) / VIDEO_URL_TTL) * VIDEO_URL_TTL;
  const sig = createHmac('sha256', `${VIDEO_LABEL}:${key}`).update(`${fileId}.${e}`).digest('base64url').slice(0, 32);
  return `/api/photos/browse/video?id=${encodeURIComponent(fileId)}&e=${e}&sig=${sig}`;
}

export function verifyVideoUrl(fileId: string, exp: number, sig: string, now = Date.now()): boolean {
  const key = process.env.ENCRYPTION_KEY;
  if (!key || !Number.isFinite(exp) || exp < Math.floor(now / 1000)) return false;
  const want = createHmac('sha256', `${VIDEO_LABEL}:${key}`).update(`${fileId}.${exp}`).digest('base64url').slice(0, 32);
  return want.length === sig.length && timingSafeEqual(Buffer.from(want), Buffer.from(sig));
}
