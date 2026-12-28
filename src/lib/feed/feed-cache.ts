'use client';

import type { FeedActivity, FeedAuthor, FeedItem, FeedLiker, FeedMedia } from '@/lib/feed/project';
import type { FeedComment } from '@/lib/feed/comments';
import { samePerson } from '@/lib/swr-persist';
import { APP_VERSION } from '@/lib/version';

// The club feed's first page, saved on the device so a returning member sees it
// the moment the app opens, while the fresh page loads behind it. The feed reads
// through feed-client (a real Supabase JWT), not useApi, so the SWR persistence
// in lib/swr-persist never covered it — this is that, for the one screen that
// opens the installed app.
//
// Scoped to who is signed in (a shared phone must not show the previous member's
// club) and cleared on sign-out with the other identity keys.
//
// It SURVIVES a new release. It used to be dropped on every APP_VERSION change, and
// with a release a day that made every member's first open of the day the cold one
// (lab, 2026-10-16: first card 1.9 s against 0.35 s warm). What the version check
// guarded against, a card renderer meeting an item shape it does not expect, is now
// checked per item (`currentShape`): a page from another release is shown only when
// every item has every field the current types call required, with the right kind
// of value, and anything that can't be checked that way (the plan badge, the
// cursor) is left for the fresh page, which always follows within a second or two.
// A change that keeps the shape but changes what a field MEANS bumps FEED_SHAPE.
//
// It follows the switch `route_area_cut`. Saved with the page is whether the server made
// it with the switch on (`cut`, from the answer's `routesCut`; absent = off, as in every
// page from before). A page made under the other state is dropped, both ways. The first
// drawing comes before the switches are read, so it goes by the last answer that was really
// read, kept in the same record (`on`; absent = off, or never read). Off: the page shows as
// it is. On: the other runners' maps on a page made with it off are held back (`routeHeld`:
// the card keeps the map's place, empty) until the answer is in. A failed read changes nothing.
const KEY = 'mc_feed_page_v1';
/** Bump to drop every saved page on the next open (a change of meaning, not of shape). */
const FEED_SHAPE = 1;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** localStorage is ~5 MB for the origin and shared with the session; a page with
 *  per-km splits can be large, so trim items until it fits rather than skip it. */
const MAX_BYTES = 256 * 1024;

interface Saved { v: string; shape?: number; id: string; at: number; items: FeedItem[]; cursor: string | null; cut?: true; on?: true }

/** The feed's first page as this device holds it. `routesCut`: made with `route_area_cut` on. */
export interface FeedPage { items: FeedItem[]; cursor: string | null; routesCut?: true }

// ── The shape check ──────────────────────────────────────────────────────────
// One entry per REQUIRED field of each type, enforced by the compiler: a new
// required field on FeedItem / FeedActivity / FeedAuthor fails the build here until
// it is listed, so the check can't fall behind the types it protects.
type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type Check = (v: unknown) => boolean;
const str: Check = v => typeof v === 'string';
const num: Check = v => typeof v === 'number' && Number.isFinite(v);
const bool: Check = v => typeof v === 'boolean';
const arr: Check = v => Array.isArray(v);
const obj: Check = v => !!v && typeof v === 'object' && !Array.isArray(v);
const orNull = (c: Check): Check => v => v === null || c(v);
const each = (c: Check): Check => v => Array.isArray(v) && v.every(c);
const fields = <T,>(spec: { [K in RequiredKeys<T>]: Check }): Check =>
  v => obj(v) && Object.entries(spec).every(([k, c]) => (c as Check)((v as Record<string, unknown>)[k]));

const authorOk = fields<FeedAuthor>({ athleteId: orNull(str), name: str, avatarUrl: orNull(str), groupName: orNull(str), isStaff: bool });
const likerOk = fields<FeedLiker>({ athleteId: str, name: str, avatarUrl: orNull(str) });
const commentOk = fields<FeedComment>({
  id: str, itemId: str, body: str, createdAt: str, canDelete: bool,
  author: fields<FeedComment['author']>({ athleteId: str, name: str, avatarUrl: orNull(str) }),
});
const mediaOk = fields<FeedMedia>({ path: str, url: str, w: orNull(num), h: orNull(num) });
const point = fields<{ lat: number; lng: number }>({ lat: num, lng: num });
const activityOk = fields<FeedActivity>({
  id: str, athleteId: str, garminActivityId: orNull(num), activityName: orNull(str), activityType: orNull(str),
  startTime: str, distance: num, duration: num, movingDuration: orNull(num), averagePace: orNull(num),
  averageHr: orNull(num), maxHr: orNull(num), calories: orNull(num), elevationGain: orNull(num),
  locationName: orNull(str), perceivedRpe: orNull(num), perceivedFeel: orNull(num),
  routePreview: orNull(each(point)), hasRoute: bool, paceBands: orNull(each(num)),
  // Checked only for being there; another release's verdict is never shown (below).
  planVerdict: () => true,
});
const itemOk = fields<FeedItem>({
  id: str, type: str, author: authorOk, body: orNull(str), media: each(mediaOk), payload: orNull(obj),
  occurredAt: str, likeCount: num, commentCount: num, likedByMe: bool, likePreview: each(likerOk),
  commentPreview: each(commentOk), canDelete: bool, activity: orNull(activityOk),
});

/** Every item fits the current types: the page can be shown although another release saved it. */
export function currentShape(items: unknown[]): items is FeedItem[] {
  return items.every(itemOk);
}

function identity(): string {
  const id = localStorage.getItem('athlete_id') || '';
  const email = localStorage.getItem('coach_email') || '';
  return id || email ? `${id}|${email}` : '';
}

/** The run of somebody other than the member on this device, with a map. */
function othersMap(it: FeedItem, me: string | null): boolean {
  return !!it.activity?.routePreview?.length && it.activity.athleteId !== me;
}

/** Made with the switch off, and it has another runner's map in it. */
export function hasUncutMaps(page: { items: FeedItem[]; routesCut?: true }): boolean {
  if (page.routesCut) return false;
  let me: string | null = null;
  try { me = localStorage.getItem('athlete_id'); } catch { /* nobody known: every map is somebody else's */ }
  return page.items.some((it) => othersMap(it, me));
}

/** Holds the other runners' maps back. The line stays in the item: the cards of one run together are grouped by it. */
function holdMaps(items: FeedItem[], me: string | null): FeedItem[] {
  return items.map((it) => (othersMap(it, me) ? { ...it, activity: { ...it.activity!, routeHeld: true as const } } : it));
}

/** The maps that were held back, on what is on the screen now. */
export function releaseMaps(items: FeedItem[]): FeedItem[] {
  if (!items.some((it) => it.activity?.routeHeld)) return items;
  return items.map((it) => {
    if (!it.activity?.routeHeld) return it;
    const activity = { ...it.activity };
    delete activity.routeHeld;
    return { ...it, activity };
  });
}

/** The last answer about `route_area_cut` that was really read, and by whom. null = none. */
let known: { who: string; on: boolean } | null = null;
/** The device's record was looked at in this page load. A feed that opens on a filter doesn't look at it. */
let looked = false;
function knownOn(who: string): boolean {
  if (!looked) {
    looked = true;
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null') as Saved | null;
      if (who && s?.id === who) known = { who, on: s.on === true };
    } catch { /* not a record: nothing is known */ }
  }
  return !!known?.on && samePerson(known.who, who);
}

/** The record with the answer in it; a page made under the other state leaves it. Off with no page: no record. */
function settle(s: Saved | null, who: string, on: boolean): void {
  known = { who, on };
  looked = true;
  const page = s && (s.cut === true) === on ? s : null;
  localStorage.removeItem(KEY); // first, so that a full storage can't keep the old page
  if (!page && !on) return;
  const next: Saved = page ? { ...page } : { v: APP_VERSION, shape: FEED_SHAPE, id: who, at: Date.now(), items: [], cursor: null };
  if (on) next.on = true; else delete next.on;
  localStorage.setItem(KEY, JSON.stringify(next));
}

/** The switch was read: kept for the next first drawing. Touches the device only when the answer is another one than before. */
export function noteAreaCut(on: boolean): void {
  if (!on && looked && !known?.on) return; // off, as before: nothing to look at
  try {
    const who = identity();
    if (!who || knownOn(who) === on) return;
    known = { who, on };
    const raw = localStorage.getItem(KEY);
    const s = raw ? JSON.parse(raw) as Saved : null;
    settle(s?.id === who ? s : null, who, on);
  } catch { /* private mode or full storage: nothing is kept */ }
}

/** The last answer that was read, for a screen that has none yet. Never read = off. */
export function lastAreaCut(): boolean {
  try {
    return knownOn(identity());
  } catch {
    return false;
  }
}

/** `areaCut`: `route_area_cut` now (useFeatureKnown); null = not read. */
export function readSavedFeedPage(areaCut: boolean | null = null): FeedPage | null {
  looked = true;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Saved;
    const who = identity();
    const sameRelease = s.v === APP_VERSION;
    const cut = s.cut === true;
    if (who && s.id === who) known = { who, on: s.on === true };
    if (
      !who || s.id !== who || !Array.isArray(s.items) || Date.now() - s.at > MAX_AGE_MS
      || (s.shape ?? 1) !== FEED_SHAPE || (!sameRelease && !currentShape(s.items))
    ) {
      localStorage.removeItem(KEY);
      return null;
    }
    if (areaCut !== null && s.items.length && areaCut !== cut) { settle(s, who, areaCut); return null; }
    if (!s.items.length) return null;
    const made = cut ? { routesCut: true as const } : {};
    const hold = (items: FeedItem[]) => (areaCut === null && s.on === true && !cut ? holdMaps(items, who.split('|')[0] || null) : items);
    if (sameRelease) return { items: hold(s.items), cursor: s.cursor ?? null, ...made };
    // Another release's page: its plan badges (a summary whose shape this file does
    // not check) and its cursor (which the new server may read differently) wait
    // for the fresh page.
    return {
      items: hold(s.items.map(it => (it.activity ? { ...it, activity: { ...it.activity, planVerdict: null } } : it))),
      cursor: null,
      ...made,
    };
  } catch {
    return null;
  }
}

export function saveFeedPage(items: FeedItem[], cursor: string | null, routesCut?: true): void {
  try {
    const who = identity();
    if (!who) return;
    let keep = items;
    let raw = '';
    // A trimmed page has no honest cursor to continue from, so the saved copy
    // carries none; the fresh load that always follows restores real paging.
    for (;;) {
      raw = JSON.stringify({ v: APP_VERSION, shape: FEED_SHAPE, id: who, at: Date.now(), items: keep, cursor: keep === items ? cursor : null, ...(routesCut ? { cut: true as const } : {}), ...(knownOn(who) ? { on: true as const } : {}) } satisfies Saved);
      if (raw.length <= MAX_BYTES || keep.length <= 3) break;
      keep = keep.slice(0, Math.ceil(keep.length / 2));
    }
    if (raw.length <= MAX_BYTES) localStorage.setItem(KEY, raw);
  } catch { /* private mode or full storage: the feed simply loads as before */ }
}

export function clearSavedFeedPage(): void {
  known = null;
  looked = true;
  try { localStorage.removeItem(KEY); } catch { /* nothing to clear */ }
}
