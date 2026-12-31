/**
 * The photo at the top of מקצועי in the app, which an admin may replace (api/admin/hero-photo).
 * One app_settings row holds the public URL; no row = the app draws the photo it ships with.
 */
export const HERO_PHOTO_KEY = 'native_hero_photo';
export const HERO_PHOTO_BUCKET = 'feed-media';
/** Every upload is a new object under this folder, so a replaced photo's old link stops working. */
export const HERO_PHOTO_FOLDER = 'hero';

const OBJECT = /^hero\/[0-9a-f-]{36}\.jpg$/;

/** The object behind a stored URL, only when it is one this feature made. Anything else → null. */
export function heroPhotoPath(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const prefix = `/storage/v1/object/public/${HERO_PHOTO_BUCKET}/`;
  if (!u.pathname.startsWith(prefix)) return null;
  const path = u.pathname.slice(prefix.length);
  return OBJECT.test(path) ? path : null;
}

/** What the app is given: our own photo's URL, or null (an unreadable or foreign value counts as none). */
export function heroPhotoUrl(value: unknown): string | null {
  return typeof value === 'string' && heroPhotoPath(value) ? value : null;
}
