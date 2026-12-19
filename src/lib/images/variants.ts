/**
 * Sized image variants (task 164).
 *
 * Avatars and feed photos are stored at whatever size the client sent — a member's
 * profile photo straight off an iPhone is a 4032×3024 JPEG drawn into a 34 px circle,
 * dozens of times per feed page. On upload the server now also writes small WebP
 * copies next to the original:
 *
 *   avatars:    <id>/<uuid>.jpg       → <id>/sized/<uuid>@128.webp, …@512.webp   (square crop;
 *               before Q-190: <id>.jpg → sized/<id>@128.webp, see lib/images/avatar-paths.ts)
 *   feed-media: <athlete>/<uuid>.jpg  → <athlete>/sized/<uuid>@640.webp, …@1080.webp (long edge)
 *
 * A variant sits under the original's own folder, so path-prefix ownership checks
 * (feed-media is namespaced by athlete id) hold for it too.
 *
 * Which sizes exist is written INTO the stored URL as `sz=128-512`. That is the
 * whole contract: no migration, no extra column, and a URL without `sz` (every
 * image uploaded before this, every Strava/Google avatar) is simply drawn as-is by
 * `sizedImageUrl`. A variant that failed to render never gets a marker, so the
 * client never asks for a file that isn't there.
 *
 * This file is pure and safe in client components; the sharp half (render + upload)
 * is in ./variants-server.ts.
 */

import { SUPABASE_IMAGE_HOSTS } from './supabase-hosts.mjs';

export const AVATAR_VARIANT_SIZES = [128, 512] as const;
export const PHOTO_VARIANT_SIZES = [640, 1080] as const;

/** The sizes any caller may claim. Anything else in a marker or a descriptor is dropped. */
const KNOWN_SIZES: ReadonlySet<number> = new Set<number>([...AVATAR_VARIANT_SIZES, ...PHOTO_VARIANT_SIZES]);

/** `a/b/name.jpg` → `a/b/sized/name@640.webp`; `name.jpg` → `sized/name@128.webp`. */
export function variantPath(path: string, size: number): string {
  const slash = path.lastIndexOf('/');
  const dir = slash === -1 ? '' : path.slice(0, slash + 1);
  const file = slash === -1 ? path : path.slice(slash + 1);
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  return `${dir}sized/${stem}@${size}.webp`;
}

/** Keeps only known sizes, ascending, deduped. */
export function cleanSizes(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const v of raw) if (typeof v === 'number' && KNOWN_SIZES.has(v)) out.add(v);
  return [...out].sort((a, b) => a - b);
}

/** Adds (or replaces) the `sz=` marker. No sizes → the URL unchanged. Keeps other params (`?v=` cache-bust). */
export function withVariantMarker(url: string, sizes: readonly number[]): string {
  const clean = cleanSizes([...sizes]);
  const [base, hash = ''] = url.split('#', 2);
  const q = base.indexOf('?');
  const path = q === -1 ? base : base.slice(0, q);
  const params = new URLSearchParams(q === -1 ? '' : base.slice(q + 1));
  params.delete('sz');
  if (clean.length > 0) params.set('sz', clean.join('-'));
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}${hash ? `#${hash}` : ''}`;
}

/** The sizes a stored URL says exist (empty for an unmarked URL). */
export function markedSizes(url: string): number[] {
  const m = /[?&]sz=([0-9-]+)/.exec(url);
  if (!m) return [];
  return cleanSizes(m[1].split('-').map(Number));
}

/**
 * The URL to draw at `cssPx` CSS pixels (pass the device pixel ratio for crisp
 * output; default 2). Picks the smallest marked variant at least that big, else the
 * largest one; an unmarked URL is returned unchanged. Recognises both storage URL
 * shapes: Supabase public (`/storage/v1/object/public/<bucket>/<path>`) and the
 * gated file route (`/api/files/<bucket>/<path>`).
 */
export function sizedImageUrl(url: string | null | undefined, cssPx: number, dpr = 2): string | null {
  if (!url) return url ?? null;
  const sizes = markedSizes(url);
  if (sizes.length === 0) return url;
  const want = Math.ceil(cssPx * dpr);
  const size = sizes.find((s) => s >= want) ?? sizes[sizes.length - 1];

  const [base] = url.split('#', 1);
  const q = base.indexOf('?');
  const path = q === -1 ? base : base.slice(0, q);
  const m = /^(.*?\/(?:storage\/v1\/object\/public|api\/files)\/[^/]+\/)(.+)$/.exec(path);
  if (!m) return url;
  // The variant is a different object: the `sz` marker means nothing on it, the cache-bust still does.
  const params = new URLSearchParams(q === -1 ? '' : base.slice(q + 1));
  params.delete('sz');
  const qs = params.toString();
  return `${m[1]}${variantPath(decodeURIComponent(m[2]), size)}${qs ? `?${qs}` : ''}`;
}

/**
 * Seconds for the `cacheControl` of an upload whose URL never shows different bytes: a
 * random path written once, or a stable path whose stored URL carries a `?v=` cache-bust.
 * Never use it for a path that is overwritten under the same URL (run-chat, clipboards).
 */
export const IMMUTABLE_CACHE_SECONDS = '31536000';

/** Widths next/image accepts by default (imageSizes + deviceSizes), up to what a phone needs. Any other is a 400. */
const OPTIMIZER_WIDTHS = [64, 128, 256, 384, 640, 750, 828, 1080] as const;

/**
 * A PUBLIC object in one of OUR Supabase projects (the same hosts next.config.mjs lets the
 * optimizer fetch, Q-190). Signed URLs (`/object/sign/`) must never match: see next.config.mjs.
 * Any other host would only earn a 400 from the optimizer, so it is drawn as it is.
 */
function isOptimizablePublicObject(url: string): boolean {
  const m = /^https:\/\/([a-z0-9-]+\.supabase\.co)\/storage\/v1\/object\/public\//.exec(url);
  return !!m && SUPABASE_IMAGE_HOSTS.includes(m[1]);
}

/** Formats the optimizer can't usefully resize: HEIC (no decoder), animations, vectors. */
const NOT_OPTIMIZABLE = /\.(heic|heif|gif|svg)$/i;

/**
 * The URL an `<img>` should load at `cssPx`: the stored variant when there is one, else —
 * for a public Supabase image uploaded before variants existed — Next's image optimizer.
 * Everything else (Strava/Google avatars, blob: previews, signed links, session-photo
 * imports) is unchanged.
 * Draw it through `components/SizedImg`, which falls back to the original on an error.
 */
export function displayImageUrl(url: string | null | undefined, cssPx: number, dpr = 2): string | null {
  if (url && isUnmirroredImport(url)) return url;
  const sized = sizedImageUrl(url, cssPx, dpr);
  if (!url || sized !== url) return sized;
  if (!isOptimizablePublicObject(url) || NOT_OPTIMIZABLE.test(url.split(/[?#]/, 1)[0])) return url;
  const want = Math.ceil(cssPx * dpr);
  const w = OPTIMIZER_WIDTHS.find((s) => s >= want) ?? OPTIMIZER_WIDTHS[OPTIMIZER_WIDTHS.length - 1];
  return `/_next/image?url=${encodeURIComponent(url)}&w=${w}&q=75`;
}

/**
 * native#320: session photos pulled into feed-media from Drive or an album
 * (lib/quality-session/album-fetch mediaPath): `club/session-photos/<date>/…`, or a member's
 * re-importable `<athlete>/import-<32 hex>.jpg`. They are stored once, already a 1600 px JPEG,
 * with no sized variant of their own, so resizing gains little. They are the suspected source of
 * the 18.12 /_next/image 502s (one image at three widths; not confirmed from logs): each failed
 * width cost a request and then fell back to the original anyway (SizedImg). Served as they
 * are: never through /_next/image.
 */
const UNMIRRORED_IMPORT = /\/storage\/v1\/object\/public\/feed-media\/(?:club\/session-photos\/|[^?#]*\/import-[0-9a-f]{32}\.jpg(?:[?#]|$))/;

/** True for a feed-media session-photo import (no stored variant): load it unoptimized. */
export function isUnmirroredImport(url: string): boolean {
  return UNMIRRORED_IMPORT.test(url);
}
