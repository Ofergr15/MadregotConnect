// Web group chat photos (task 246) — the pure half. A photo message carries only storage paths
// (lib/group-chat/photos.ts); the web asks GET /api/group-chat/photos for 5-minute signed links,
// for the messages on screen, and asks again before they run out. Pinned by groupChatWebPhotos.test.ts.

import { CHAT_PHOTO_MAX_BYTES, isAllowedChatPhotoType } from './photos';

export interface SignedPhoto {
  photoId: string;
  width: number | null;
  height: number | null;
  urls: Partial<Record<'thumb' | 'medium' | 'full', string>>;
}

/** Does this Stream attachment list carry a chat photo? (The signing route re-checks the paths.) */
export function hasChatPhoto(attachments: readonly unknown[]): boolean {
  return attachments.some((a) => !!a && typeof a === 'object' && (a as { type?: unknown }).type === 'group_photo');
}

/** The route signs at most 30 messages per call. */
export const SIGN_BATCH = 30;

/** The message ids still to sign, in batches the route accepts. */
export function photoBatches(lines: ReadonlyArray<{ id: string; attachments: readonly unknown[] }>, signed: ReadonlySet<string>): string[][] {
  const ids = lines.filter((l) => hasChatPhoto(l.attachments) && !signed.has(l.id)).map((l) => l.id);
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += SIGN_BATCH) out.push(ids.slice(i, i + SIGN_BATCH));
  return out;
}

/** Ask again this long before the links expire, so a tap on a thumbnail never opens a dead link. */
export const REFRESH_MARGIN_MS = 30_000;
export function msUntilRefresh(expiresAt: string, now: number = Date.now()): number {
  const t = Date.parse(expiresAt);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, t - REFRESH_MARGIN_MS - now);
}

/** Checked in the browser before the upload, with the route's own limits (it checks again). */
export type PickProblem = 'type' | 'size' | null;
export function pickProblem(file: { type: string; size: number }): PickProblem {
  if (!isAllowedChatPhotoType(file.type)) return 'type';
  if (file.size > CHAT_PHOTO_MAX_BYTES) return 'size';
  return null;
}

/** The thumbnail to paint in the bubble: the middle size, else whatever was signed. */
export function bubbleSrc(p: SignedPhoto): string | null {
  return p.urls.medium ?? p.urls.thumb ?? p.urls.full ?? null;
}

/** Every signed photo of the thread, oldest first, for the in-page viewer. */
export function viewerItems(order: readonly string[], byMessage: ReadonlyMap<string, SignedPhoto[]>) {
  return order.flatMap((mid) => (byMessage.get(mid) ?? []).map((p) => ({
    kind: 'photo' as const, id: p.photoId, thumb: p.urls.thumb ?? p.urls.medium ?? null, full: p.urls.full ?? p.urls.medium ?? null,
    w: p.width, h: p.height,
  })));
}
