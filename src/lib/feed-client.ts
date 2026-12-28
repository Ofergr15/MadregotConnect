'use client';

import { accessToken } from '@/lib/auth/bearer-headers';
import type { FeedItem, FeedLiker, FeedMedia } from '@/lib/feed/project';
import type { FeedHighlight } from '@/lib/feed/highlight';

/**
 * Client helpers for the feed API.
 *
 * Unlike the rest of the app — which sends a forgeable `x-user-email` header — these
 * attach the real Supabase session JWT. The server derives the acting athlete from
 * that token, so a comment can only ever be posted as the signed-in member.
 */

export interface FeedComment {
  id: string;
  itemId: string;
  body: string;
  createdAt: string;
  author: { athleteId: string; name: string; avatarUrl: string | null };
  canDelete: boolean;
  /** The author holds a staff role (server: lib/feed/comments.ts). Optional: older saved pages lack it. */
  isCoach?: boolean;
}

async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  // The cached token (lib/auth/bearer-headers): getSession() takes the auth lock,
  // so the feed's own calls used to queue behind each other and behind every
  // other caller on a cold open (feed perf trace, 2026-10-12).
  const token = await accessToken();
  if (!token) throw new Error('NOT_SIGNED_IN');
  return { ...extra, Authorization: `Bearer ${token}` };
}

async function parse<T>(res: Response): Promise<T> {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as { error?: string }).error || `Request failed (${res.status})`);
  return json as T;
}

/**
 * One page of the club feed. `types` narrows it to a subset of feed_item types
 * (the filter chips on the feed, the Profile screen's announcements deck) — the
 * filter has to be applied server-side, or a page of 20 that happens to be all
 * runs comes back empty after client-side filtering.
 */
export async function fetchFeed(
  cursor?: string | null,
  limit = 15,
  types?: readonly string[],
  /** A group id, or 'academy'. Narrows the feed to that squad — see lib/feed/squad-filter.ts. */
  squad?: string | null,
  /** One athlete's own items (the profile's Activity tab). Wins over `squad`. */
  athlete?: string | null,
) {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (cursor) qs.set('cursor', cursor);
  if (types && types.length > 0) qs.set('types', types.join(','));
  if (squad) qs.set('squad', squad);
  if (athlete) qs.set('athlete', athlete);
  const res = await fetch(`/api/feed?${qs}`, { headers: await authHeaders() });
  const page = await parse<{ items: FeedItem[]; nextCursor: string | null; routesCut?: unknown }>(res);
  // `parse` reads a 200 that isn't JSON (a worker's or the network's page, not the API's) as {},
  // and a page without a list crashed the feed on `items.length` (#143 / #146). Treat it as a
  // failed load: the feed shows its retry instead.
  if (!page || !Array.isArray(page.items)) throw new Error('Request failed (no feed page)');
  return { items: page.items, nextCursor: page.nextCursor ?? null, ...(page.routesCut === true ? { routesCut: true as const } : {}) };
}

/** One page of the club feed, shared by the feed screen and the shell's prime below. */
export const FEED_PAGE_SIZE = 20;

// The first page of the unfiltered feed, requested by the shell WHILE it is
// still waiting on /api/auth/me. The feed screen can't mount until that answer
// is in (a revoked member must never see a flash of the feed), so without this
// the two requests ran back to back: about a second on a cold open, measured in
// the lab. Started early and handed over once; the server still refuses the
// page to a blocked member, so nothing is shown that wouldn't have been.
let primed: { at: number; page: ReturnType<typeof fetchFeed> } | null = null;
const PRIME_TTL_MS = 15_000;

export function primeFeedFirstPage(): void {
  if (primed && Date.now() - primed.at < PRIME_TTL_MS) return;
  const page = fetchFeed(null, FEED_PAGE_SIZE);
  page.catch(() => { /* surfaced, if at all, by whoever takes it */ });
  primed = { at: Date.now(), page };
}

/** The primed page if one is fresh, else null. Taken at most once. */
export function takePrimedFeedPage(): ReturnType<typeof fetchFeed> | null {
  const p = primed;
  primed = null;
  return p && Date.now() - p.at < PRIME_TTL_MS ? p.page : null;
}

/**
 * Sets the caller's like on an item. Pass `liked`, the state the member just
 * tapped to: a bare toggle flips whatever the server has, so a card painted
 * from a stale page (hollow heart over a like already stored) turned the
 * member's "like" into an unlike.
 */
export async function toggleLike(itemId: string, liked?: boolean) {
  const res = await fetch('/api/feed/like', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(liked === undefined ? { itemId } : { itemId, liked }),
  });
  return parse<{ liked: boolean; likeCount: number; likePreview: FeedLiker[] }>(res);
}

/** Everyone who liked an item, newest first — backs the like sheet. */
export async function fetchLikers(itemId: string) {
  const res = await fetch(`/api/feed/likes?itemId=${encodeURIComponent(itemId)}`, {
    headers: await authHeaders(),
  });
  return parse<{ likers: FeedLiker[] }>(res);
}

export async function fetchComments(itemId: string) {
  const res = await fetch(`/api/feed/comments?itemId=${encodeURIComponent(itemId)}`, {
    headers: await authHeaders(),
  });
  return parse<{ comments: FeedComment[] }>(res);
}

export async function addComment(itemId: string, body: string) {
  const res = await fetch('/api/feed/comments', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ itemId, body }),
  });
  return parse<{ comment: FeedComment; commentCount: number }>(res);
}

export async function deleteComment(id: string) {
  const res = await fetch(`/api/feed/comments?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  return parse<{ success: true; commentCount: number }>(res);
}

export async function createPost(body: string, media: FeedMedia[]) {
  const res = await fetch('/api/feed/posts', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ body, media }),
  });
  return parse<{ item: FeedItem }>(res);
}

export async function deletePost(id: string) {
  const res = await fetch(`/api/feed/posts?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  });
  return parse<{ success: true }>(res);
}

/**
 * Look up the feed_item auto-created for a given activity (see
 * trg_feed_item_for_activity, migration 047). Used right after a Garmin/Strava
 * sync, when the caller has the new activity's id but not yet the feed_item
 * id it was matched to. `picture`: for a picture that is shared, so its line may
 * come already cut (`routeCut`).
 */
export async function fetchFeedItemByActivity(activityId: string, opts: { picture?: boolean } = {}) {
  const res = await fetch(`/api/feed/items/${encodeURIComponent(activityId)}?by=activity${opts.picture ? '&for=picture' : ''}`, {
    headers: await authHeaders(),
  });
  return parse<{ item: FeedItem }>(res);
}

/**
 * One feed item by its own id — what a like/comment/new-post push carries, since
 * those are about the ITEM and a post has no activity behind it at all.
 */
export async function fetchFeedItem(itemId: string) {
  const res = await fetch(`/api/feed/items/${encodeURIComponent(itemId)}`, {
    headers: await authHeaders(),
  });
  return parse<{ item: FeedItem }>(res);
}

export type FeedHiddenField = 'calories' | 'heart_rate' | 'pace' | 'power';

export interface UpdateFeedItemInput {
  body?: string;
  visibility?: 'club' | 'group' | 'private';
  /** The member tapped the control; without it the server keeps a private post private. */
  visibilityChosen?: true;
  media?: FeedMedia[];
  hiddenFields?: FeedHiddenField[];
  tag?: string | null;
  /** Renames the underlying activity itself (athlete_activities.activity_name). */
  activityName?: string;
}

/** PATCH an existing feed_item — caption, audience, media, tag, hidden stats, or the activity's own name. */
export async function updateFeedItem(id: string, patch: UpdateFeedItemInput) {
  const res = await fetch(`/api/feed/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(patch),
  });
  return parse<{ item: FeedItem }>(res);
}

/**
 * Downscale an image in the browser before upload. Phone photos are 3–8MB; sending
 * them raw is slow on mobile data and wasteful in Storage. Long edge 1600px at q0.82
 * is indistinguishable in a feed card.
 *
 * Falls back to the original file if anything about the canvas path fails (e.g. a HEIC
 * the browser can't decode) — the server accepts both.
 */
export async function downscale(file: File, maxEdge = 1600, quality = 0.82): Promise<{ blob: Blob; w: number | null; h: number | null }> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob: file, w: bitmap.width, h: bitmap.height };
    // JPEG has no transparency: without a fill, a browser paints a transparent
    // PNG's background black. White matches the server's own flatten.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality),
    );
    return blob ? { blob, w, h } : { blob: file, w, h };
  } catch {
    return { blob: file, w: null, h: null };
  }
}

/** What the profile page shows when a photo upload fails. A refusal from the hosting
 *  platform (a body too big to pass on) is a 413 with no JSON, so only the status is read. */
export function avatarUploadFailure(status: number, code?: string): 'photoTooLarge' | 'photoFormat' | 'photo' {
  if (status === 413) return 'photoTooLarge';
  if (status === 415 && code === 'photo_format') return 'photoFormat';
  return 'photo';
}

export async function uploadMedia(file: File): Promise<FeedMedia> {
  const { blob, w, h } = await downscale(file);
  const form = new FormData();
  form.append('file', new File([blob], 'photo.jpg', { type: blob.type || 'image/jpeg' }));
  if (w) form.append('w', String(w));
  if (h) form.append('h', String(h));

  // No Content-Type header — the browser must set the multipart boundary.
  const res = await fetch('/api/feed/media', {
    method: 'POST',
    headers: await authHeaders(),
    body: form,
  });
  const { media } = await parse<{ media: FeedMedia }>(res);
  return media;
}

export type { FeedItem, FeedLiker, FeedMedia, FeedHighlight };
