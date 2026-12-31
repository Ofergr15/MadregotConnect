import { withoutOwner } from '@/lib/packs/pace-owner';
import { maskClubRecordPayload, type CardTimesHidden } from '@/lib/records/club-record-card';
import { countsFromHidden } from './visible-count';
import { routeForOthers, seesFullRoute } from '@/lib/privacy/route-trim';
import type { RouteAreas } from '@/lib/privacy/hidden-areas';
import { gpsWithheld, type YouthRead } from '@/lib/youth/world';
import { birthdayBodyAsOf } from '@/lib/feed/birthday';
import { israelToday } from '@/lib/utils';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
/**
 * The ONE place that decides which fields of a feed item leave the server.
 *
 * Decision 1 in docs/feed-plan.md made the feed club-wide with full data, so this
 * currently passes through HR and the route preview. It exists as a single chokepoint
 * so that tightening visibility later — dropping HR, trimming the route's start/end to
 * hide home addresses, honouring a per-athlete opt-out — is an edit to this file
 * rather than a hunt through every route and component.
 *
 * Full-resolution GPS and the splits table are deliberately NOT here: the feed
 * ships `route_preview_hd` (300 points, migration 130; `route_preview`'s ~60 as the fallback) and the client loads full detail on expand
 * via /api/garmin/activity-details. The one thing taken from `splits` is
 * `paceBands` — the per-km average paces as bare numbers, so a card's thumbnail
 * can draw the pace heat map — and it is masked alongside `averagePace`.
 */

import { displaySplits } from '@/lib/activities/km-splits';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { segmentsFromSteps, type PlanSegment, type SegmentKind } from '@/lib/share/plan-segments';
import type { FeedComment } from '@/lib/feed/comments';
import type { FeedPlanVerdict } from '@/lib/feed/plan-verdicts';

export interface FeedAuthor {
  athleteId: string | null;
  name: string;
  avatarUrl: string | null;
  groupName: string | null;
  /**
   * The author holds a staff role (admin / coach / academy coach / academy manager, primary or
   * extra), so the app can label coach runs and posts "מאמן". An authorless announcement is staff
   * by definition (only staff can write one). Additive (X3, 13.12).
   */
  isStaff: boolean;
}

export interface FeedActivity {
  /** Strength sessions only (lib/activities/strength-feed.ts): counts, never weights. */
  strength?: { exercises: number; sets: number; aerobicTe?: number | null; relativeEffort?: number | null } | null;
  id: string;
  athleteId: string;
  garminActivityId: number | null;
  activityName: string | null;
  activityType: string | null;
  startTime: string;
  distance: number;
  duration: number;
  movingDuration: number | null;
  averagePace: number | null;
  averageHr: number | null;
  maxHr: number | null;
  calories: number | null;
  elevationGain: number | null;
  locationName: string | null;
  perceivedRpe: number | null;
  perceivedFeel: number | null;
  routePreview: Array<{ lat: number; lng: number }> | null;
  /** `routePreview` is the 300-point route (migration 130), drawn as a curve (RouteMinimap `hd`). */
  routeHd?: boolean;
  /**
   * The run's whole stored GPS track (gps_points), only on the share sheet's own
   * fetch (`/api/feed/items/[id]?route=full`): the card is a 1080 px picture and
   * draws from this when it is there, the feed never carries it.
   */
  routeFull?: Array<{ lat: number; lng: number }> | null;
  /** The lines here are a shared picture's, already cut on the server (lib/share/picture-route.ts): none = the picture has none. */
  routeCut?: true;
  /** In the browser only, on a saved page (lib/feed/feed-cache.ts): the map's place stays empty until `route_area_cut` is read again. */
  routeHeld?: true;
  hasRoute: boolean;
  /**
   * Average pace per kilometre, seconds/km, for the thumbnail's pace heat map.
   * Null when the run has neither splits nor laps. Blanked with `averagePace` when the
   * athlete has hidden their pace.
   */
  paceBands: number[] | null;
  /**
   * The run's laps as the watch pressed them — metres and seconds/km each — for the
   * share card's segments chart. Null unless there are two or more and they are
   * not all kilometres (an auto-lapped run's segments ARE its kilometres, and the
   * km view already draws those). Blanked with `averagePace` like `paceBands`.
   * `hr` is the lap's average heart rate, for the grey curve behind the bars;
   * absent when the strap had none, stripped when heart rate is hidden.
   * Optional so the many hand-built activities in tests and previews stay valid.
   */
  lapBands?: Array<{ m: number; pace: number; hr?: number; kind?: SegmentKind }> | null;
  /**
   * The same run cut by the workout the watch ran instead of by its laps: one
   * segment per step, whatever the auto-lap was set to (`lib/share/plan-segments.ts`).
   * Null for a run not started from a workout. Masked exactly like `lapBands`.
   */
  stepBands?: PlanSegment[] | null;
  /**
   * The watch's heart rate as [metres, bpm], thinned (`lib/share/hr-trace.ts`).
   * Never sent with the feed: the share editor asks for it for the athlete's own
   * run, and only when `lapBands` carries heart rate (so hidden heart rate stays
   * hidden). The lap chart draws it in place of the laps' averages.
   */
  hrTrace?: Array<[number, number]> | null;
  /**
   * How closely this run matched the day's plan, resolved server-side by
   * `loadFeedPlanVerdicts`. Null when the day had no plan, when nothing in it was
   * gradeable, when the athlete has hidden their pace — or when the run is not the
   * viewer's own and they aren't staff, since it is graded per viewer rather than
   * graded once and hidden here.
   */
  planVerdict: FeedPlanVerdict | null;
  /** The coach's name for the day's quality session when this run is it (lib/activities/quality-name.ts). */
  qualityName?: string | null;
}

/** A member who liked an item. Same shape whether inlined or fetched in full. */
export interface FeedLiker {
  athleteId: string;
  name: string;
  avatarUrl: string | null;
}

/**
 * The kudos row of the social layer (#236): the first few givers' faces and how many gave.
 * Unlike `likePreview`/`likeCount`, BOTH halves also drop the members this viewer blocked
 * (migration 203) — the comment thread already hides them, so the kudos row does too. The
 * count is visible givers only: a blocked or hidden giver changes neither the faces nor the
 * number. Built in lib/feed/context.ts from the same page-wide likes read as `likePreview`.
 */
export interface FeedKudos {
  /** Newest first, at most KUDOS_GIVER_PREVIEW_COUNT. */
  givers: FeedLiker[];
  /** Visible givers only (test, pending, youth-hidden and blocked members not counted). */
  count: number;
}

/**
 * A teammate on the same run (#236), from `groupFeedItems` (lib/feed/group-runs.ts) over the
 * page the viewer was just sent: every entry is the author of another card in that same
 * response, so it names nobody the page didn't already show. Identity only — no stats.
 */
export interface FeedRanTogether {
  athleteId: string;
  name: string;
  avatarUrl: string | null;
  /** Their own feed item on this page. */
  itemId: string;
}

export interface FeedMedia {
  path: string;
  url: string;
  w: number | null;
  h: number | null;
}

export interface FeedItem {
  id: string;
  type: 'activity' | 'post' | 'achievement' | 'announcement' | 'new_plan';
  author: FeedAuthor;
  body: string | null;
  media: FeedMedia[];
  payload: Record<string, unknown> | null;
  occurredAt: string;
  likeCount: number;
  commentCount: number;
  likedByMe: boolean;
  /**
   * First few likers, for the "תל ועוד 3" summary line. Capped at
   * LIKE_PREVIEW_COUNT — the full list comes from /api/feed/likes on tap, so a
   * card with 200 likes still costs the same to render.
   */
  likePreview: FeedLiker[];
  /**
   * The last couple of comments, so a card shows the conversation instead of
   * just a number that has to be tapped to mean anything. Capped at
   * COMMENT_PREVIEW_COUNT — the full thread comes from /api/feed/comments.
   */
  commentPreview: FeedComment[];
  /**
   * The thread's opening comment, only when the thread is longer than the preview
   * and the preview no longer reaches back to it — so a card can read "first · … ·
   * latest 2". Absent otherwise. Same visibility rules as the preview (test accounts,
   * blocked members). Optional: older cached pages and single-item callers omit it.
   */
  commentFirst?: FeedComment;
  canDelete: boolean;
  /** Who sees the post. Only on /api/feed/items/[id], and only for its author. */
  visibility?: string;
  activity: FeedActivity | null;
  /**
   * The athlete hid pace on this run (payload.hiddenFields has 'pace'). Pace fields
   * are already null, but distance and duration/movingDuration still ship, so pace
   * remains derivable — clients must not compute or show it. Whether to hide time too
   * is undecided (review-2026-11-20/DECISIONS-PENDING.md).
   */
  paceHidden?: boolean;
  /**
   * Social layer (#236), additive. Omitted when the context didn't resolve it (a freshly
   * created post) or when the blocked-givers count could not be read (fails closed: no number
   * that might count a blocked member).
   */
  kudos?: FeedKudos;
  /**
   * The newest comment, for the card's one-line preview (#236). Blocked commenters are
   * dropped, as in the full thread (/api/feed/comments). Null when there is none to show;
   * omitted when the context didn't resolve it.
   */
  latestComment?: FeedComment | null;
  /**
   * Who else ran this run (#236), set by GET /api/feed on activity items only, from the page
   * itself (see FeedRanTogether). Empty for a solo run.
   */
  ranTogether?: FeedRanTogether[];
}

/**
 * `payload` shape for `type === 'achievement'` items, per the award-evaluation
 * engine's fixed contract (a separate task — this file only reads it). Narrowed
 * here rather than trusted as-is by the client, since `payload` is stored as
 * opaque JSONB with no DB-level shape guarantee.
 */
export interface AchievementPayload {
  badgeCode: string;
  badgeIcon: string;
  badgeNameHe: string;
  badgeNameEn: string;
}

/** Safely narrows a feed item's generic payload to the achievement contract.
 * Returns null on anything malformed/missing so the card can fall back to the
 * generic PostCard rather than render broken text. */
export function toAchievementPayload(payload: Record<string, unknown> | null): AchievementPayload | null {
  if (!payload) return null;
  const { badgeCode, badgeIcon, badgeNameHe, badgeNameEn } = payload;
  if (
    typeof badgeCode !== 'string' ||
    typeof badgeIcon !== 'string' ||
    typeof badgeNameHe !== 'string' ||
    typeof badgeNameEn !== 'string'
  ) {
    return null;
  }
  return { badgeCode, badgeIcon, badgeNameHe, badgeNameEn };
}

function toFeedItemType(type: string): FeedItem['type'] {
  switch (type) {
    case 'activity':
    case 'post':
    case 'achievement':
    case 'announcement':
    case 'new_plan':
      return type;
    default:
      throw new Error(`Unsupported feed item type: ${type}`);
  }
}

/** Shape of a joined feed_items row as selected by /api/feed. */
interface RawFeedRow {
  id: string;
  type: string;
  author_athlete_id: string | null;
  body: string | null;
  media: unknown;
  payload: unknown;
  occurred_at: string;
  like_count: number;
  comment_count: number;
  athletes?: {
    id: string;
    name: string | null;
    avatar_url: string | null;
    role?: string | null;
    extra_roles?: unknown;
    groups?: { name: string | null } | null;
  } | null;
  athlete_activities?: RawActivityRow | null;
}

interface RawActivityRow {
  id: string;
  athlete_id: string;
  garmin_activity_id: number | null;
  activity_name: string | null;
  activity_type: string | null;
  start_time: string;
  distance: number | null;
  duration: number | null;
  moving_duration: number | null;
  average_pace: number | null;
  average_hr: number | null;
  max_hr: number | null;
  calories: number | null;
  elevation_gain: number | null;
  location_name: string | null;
  perceived_rpe: number | null;
  perceived_feel: number | null;
  route_preview: unknown;
  route_preview_hd?: unknown;
  has_polyline: boolean | null;
  splits: unknown;
  laps?: unknown;
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Coerce the stored JSONB route into a clean {lat,lng}[] — tolerates bad rows. */
export function toRoute(v: unknown): Array<{ lat: number; lng: number }> | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const pts = v
    .map((p) => {
      const lat = toNumber((p as { lat?: unknown })?.lat);
      const lng = toNumber((p as { lng?: unknown })?.lng);
      return lat !== null && lng !== null ? { lat, lng } : null;
    })
    .filter((p): p is { lat: number; lng: number } => p !== null);
  return pts.length > 1 ? pts : null;
}

/**
 * Per-kilometre average paces, in seconds per km, from the cached `splits` — the
 * only thing the feed needs to draw a pace heat map on a card's thumbnail.
 *
 * Just the paces: distance, duration and HR per split stay off the wire. Two
 * splits minimum, because a single number is not a heat map.
 *
 * Read the way the run's own page reads them, through `displaySplits`: the finer
 * of `splits` and `laps`, binned into real kilometres. Reading `splits` alone was
 * the km-by-km share view greyed out on a 25.56 km run whose page drew every
 * kilometre, because nothing writes `splits` any more (589 of the club's last 595
 * runs have none) while every synced run has its laps. The bare-pace branch below
 * stays for old `splits` rows that carry only `averagePace`.
 *
 * Still `null` for a run with neither, and a card with no bands just draws its
 * usual single colour.
 */
function toPaceBands(v: unknown, laps?: unknown): number[] | null {
  const km = displaySplits(v, laps)
    .map((s) => s.averagePace)
    .filter((p) => Number.isFinite(p) && p > 0);
  if (km.length >= 2) return km;
  if (!Array.isArray(v) || v.length < 2) return null;
  const paces = v
    .map((s) => toNumber((s as { averagePace?: unknown })?.averagePace))
    .filter((p): p is number => p !== null && p > 0);
  return paces.length === v.length && paces.length > 1 ? paces : null;
}

/**
 * A lap within this of 1000 m is a kilometre lap. Garmin's auto-lap lands a few
 * metres either side of the mark, and the last lap of any run is whatever was left.
 */
const KM_LAP_TOLERANCE = 30;

/**
 * The laps for the segments chart: distance, pace and average heart rate, nothing
 * else. A lap under 10 m is a double press of the lap button, not a segment anyone ran.
 */
export function toLapBands(laps: unknown): Array<{ m: number; pace: number; hr?: number }> | null {
  const bands = normalizeStoredLaps(laps)
    .filter(l => l.distance >= 10)
    .map(l => {
      const band: { m: number; pace: number; hr?: number } = {
        m: Math.round(l.distance),
        pace: Math.round(l.duration / (l.distance / 1000)),
      };
      if (l.averageHR != null && l.averageHR > 0) band.hr = Math.round(l.averageHR);
      return band;
    })
    .filter(b => Number.isFinite(b.pace) && b.pace > 0);
  if (bands.length < 2) return null;
  const allKm = bands.slice(0, -1).every(b => Math.abs(b.m - 1000) <= KM_LAP_TOLERANCE);
  return allKm ? null : bands;
}

function toMedia(v: unknown): FeedMedia[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((m) => {
      const rec = m as { path?: unknown; url?: unknown; w?: unknown; h?: unknown };
      if (typeof rec?.url !== 'string' || !rec.url) return null;
      return {
        path: typeof rec.path === 'string' ? rec.path : '',
        url: rec.url,
        w: toNumber(rec.w),
        h: toNumber(rec.h),
      };
    })
    .filter((m): m is FeedMedia => m !== null);
}

function projectActivity(row: RawActivityRow, planVerdict: FeedPlanVerdict | null, qualityName: string | null = null): FeedActivity {
  // 300 points (migration 130) where built, else 047's ~60.
  const hd = toRoute(row.route_preview_hd);
  const route = hd ?? toRoute(row.route_preview);
  return {
    id: row.id,
    athleteId: row.athlete_id,
    garminActivityId: toNumber(row.garmin_activity_id),
    activityName: row.activity_name,
    activityType: row.activity_type,
    startTime: row.start_time,
    distance: toNumber(row.distance) ?? 0,
    duration: toNumber(row.duration) ?? 0,
    movingDuration: toNumber(row.moving_duration),
    averagePace: toNumber(row.average_pace),
    averageHr: toNumber(row.average_hr),
    maxHr: toNumber(row.max_hr),
    calories: toNumber(row.calories),
    elevationGain: toNumber(row.elevation_gain),
    locationName: row.location_name,
    perceivedRpe: toNumber(row.perceived_rpe),
    perceivedFeel: toNumber(row.perceived_feel),
    routePreview: route,
    routeHd: !!hd,
    hasRoute: !!route || !!row.has_polyline,
    paceBands: toPaceBands(row.splits, row.laps),
    lapBands: toLapBands(row.laps),
    stepBands: segmentsFromSteps(normalizeStoredLaps(row.laps), null),
    planVerdict,
    qualityName,
  };
}

/**
 * Stats an athlete can hide from their own card in the share sheet
 * (`ActivitySyncEditor`'s hidden-details toggles, stored as
 * `payload.hiddenFields` by PATCH /api/feed/items/[id]).
 *
 * Kept identical to `HIDDEN_FIELDS` there and to `FeedHiddenField` in
 * feed-client.ts. Until now the flag was written and honoured nowhere, so a stat
 * the athlete explicitly chose to hide still went out on the card — the gap
 * flagged in CLAUDE.md. It is enforced HERE rather than in FeedCard on purpose:
 * this is the chokepoint every feed consumer goes through (the card, the share
 * sheet's story image, /api/feed/items/[id]), and a value that never leaves the
 * server can't be read out of the network response either.
 */
// `weights` (strength, b22): the card never ships weights at all (lib/activities/strength-feed.ts),
// so the key only travels for the share sheet's toggle and the detail route; hidden by default there.
const HIDDEN_FIELD_KEYS = ['calories', 'heart_rate', 'pace', 'power', 'weights'] as const;
export type HiddenFieldKey = (typeof HIDDEN_FIELD_KEYS)[number];

export function readHiddenFields(payload: Record<string, unknown> | null): Set<HiddenFieldKey> {
  const raw = payload?.hiddenFields;
  if (!Array.isArray(raw)) return new Set();
  return new Set(
    // 'pace' is no longer hideable (owner decision 31.12.2026): a stored one is ignored here, so old rows show pace. Not rewritten.
    raw.filter((v): v is HiddenFieldKey => v !== 'pace' && (HIDDEN_FIELD_KEYS as readonly unknown[]).includes(v)),
  );
}

/**
 * The same choice applied to the activity DETAIL response (snake_case row + per-km
 * splits), for viewers who are not the athlete. Kept beside maskHiddenStats so the
 * two cannot drift: per-km splits are pace at a finer grain (dropped with `pace`), and
 * carry HR (blanked with `heart_rate`).
 */
export function maskDetailForViewer<R extends Record<string, unknown>, S extends { averageHR: number | null }>(
  row: R,
  splits: S[],
  hidden: Set<HiddenFieldKey>,
): { row: R; splits: S[] } {
  if (hidden.size === 0) return { row, splits };
  return {
    row: {
      ...row,
      ...(hidden.has('calories') ? { calories: null } : {}),
      ...(hidden.has('heart_rate') ? { average_hr: null, max_hr: null } : {}),
      ...(hidden.has('pace') ? { average_pace: null } : {}),
    },
    splits: hidden.has('pace')
      ? []
      : hidden.has('heart_rate')
        ? splits.map((s) => ({ ...s, averageHR: null }))
        : splits,
  };
}

/**
 * Blanks the hidden stats, for everyone including the athlete themselves — the
 * card they see is then exactly the card the club sees, which is the whole point
 * of the toggle. Their own full numbers are still one tap away on the activity
 * detail page, and the share sheet drives its toggles off `payload.hiddenFields`
 * (which still ships) rather than off these values.
 *
 * `power` has no column in FeedActivity yet; it stays in the key list so the
 * toggle keeps round-tripping and this starts working the day the column lands.
 */
function maskHiddenStats(activity: FeedActivity, hidden: Set<HiddenFieldKey>): FeedActivity {
  if (hidden.size === 0) return activity;
  return {
    ...activity,
    calories: hidden.has('calories') ? null : activity.calories,
    averageHr: hidden.has('heart_rate') ? null : activity.averageHr,
    maxHr: hidden.has('heart_rate') ? null : activity.maxHr,
    averagePace: hidden.has('pace') ? null : activity.averagePace,
    // Per-km paces are finer-grained pace, not a different stat: leaving them in
    // would let anyone read off a hidden average from the card's own heat map
    // (and, colours aside, straight out of the JSON).
    paceBands: hidden.has('pace') ? null : activity.paceBands,
    lapBands: hidden.has('pace')
      ? null
      : hidden.has('heart_rate')
        ? activity.lapBands?.map(({ m, pace }) => ({ m, pace })) ?? activity.lapBands
        : activity.lapBands,
    stepBands: hidden.has('pace')
      ? null
      : hidden.has('heart_rate')
        ? activity.stepBands?.map(({ hr: _hr, ...rest }) => rest) ?? activity.stepBands
        : activity.stepBands,
    // The plan badge is a statement about pace among other things — "slower than
    // the target band" is a pace disclosure, coarser but the same kind. Hiding
    // pace hides the badge outright rather than shipping a version of it computed
    // from distance alone: the athlete asked for their pace not to be discussed
    // on the card, and the verdict on their run is still on the run's own detail.
    planVerdict: hidden.has('pace') ? null : activity.planVerdict,
  };
}

/**
 * The item with its heart rate gone, as if the athlete had hidden it: the
 * averages, the laps' heart rate and the watch trace (so the share editor has
 * nothing to fetch it for). The pack story shares a runner's run this way.
 */
export function withoutHeartRate(item: FeedItem): FeedItem {
  if (!item.activity) return item;
  return { ...item, activity: { ...maskHiddenStats(item.activity, new Set(['heart_rate'])), hrTrace: null } };
}

export interface ProjectContext {
  /**
   * The U21 youth ids (migration 414, lib/youth/world.ts). A youth's run ships no route map, and
   * a youth viewer gets no map of anyone. Optional: a caller that doesn't read it ships maps as
   * before (loadFeedContext always reads it).
   */
  youth?: YouthRead;
  /**
   * The areas left out of other members' lines (lib/privacy/hidden-areas.ts). loadFeedContext always sets it; a
   * context without it is for the author's own new post, which has no run.
   */
  routeAreas?: RouteAreas;
  /** Verified athlete id of the caller (null for staff without an athlete row). */
  viewerAthleteId: string | null;
  /** Verified staff flag — staff may delete anyone's item (moderation). */
  viewerIsStaff: boolean;
  /** feed_item_ids the caller has liked, resolved in one query by the route. */
  likedItemIds: Set<string>;
  /**
   * feed_item_id -> first few likers, resolved in the same query as likedItemIds.
   * Optional so callers projecting a single freshly-created item (which has no
   * likes yet) don't have to build an empty map.
   */
  likersByItem?: Map<string, FeedLiker[]>;
  /**
   * feed_item_id -> newest few comments, oldest-first, from the same one query.
   * Optional for the same reason as likersByItem: a freshly-created item has no
   * comments, so single-item callers needn't build an empty map.
   */
  commentsByItem?: Map<string, FeedComment[]>;
  /**
   * activity_id -> plan verdict, resolved for the whole page in a fixed number of
   * queries by `loadFeedPlanVerdicts`. Optional: a caller that doesn't resolve
   * plans simply ships no badge.
   */
  planVerdictsByActivity?: Map<string, FeedPlanVerdict>;
  /** feed_item_id -> likes / live comments by test accounts hidden from this viewer. */
  hiddenLikeCountByItem?: Map<string, number>;
  hiddenCommentCountByItem?: Map<string, number>;
  /** feed_item_id -> the opening comment, for threads the preview doesn't reach back to. */
  firstCommentByItem?: Map<string, FeedComment>;
  /** activity_id -> the quality session's name, for the runs that are it. */
  qualityNameByActivity?: Map<string, string>;
  /**
   * Social layer (#236). feed_item_id -> the first kudos givers, with test/pending/youth-hidden
   * AND blocked members dropped. `kudos` ships only when this and `blockedLikeCountByItem` are
   * both present.
   */
  kudosGiversByItem?: Map<string, FeedLiker[]>;
  /** feed_item_id -> likes by members this viewer blocked (beyond `hiddenLikeCountByItem`). */
  blockedLikeCountByItem?: Map<string, number>;
  /** feed_item_id of a club-record card -> whose time this viewer doesn't get (lib/records/club-record-card-hidden.ts). */
  recordTimesHidden?: Map<string, CardTimesHidden>;
  /** feed_item_id -> the newest visible, unblocked comment. */
  latestCommentByItem?: Map<string, FeedComment>;
}

/** How many likers ride along in the feed payload; the rest load on demand. */
export const LIKE_PREVIEW_COUNT = 3;

/** How many kudos givers' faces ride on `kudos.givers` (#236: "first 3 avatars + count"). */
export const KUDOS_GIVER_PREVIEW_COUNT = 3;

export function projectFeedItem(value: unknown, ctx: ProjectContext): FeedItem {
  const row = value as RawFeedRow;
  const isOwn = !!row.author_athlete_id && row.author_athlete_id === ctx.viewerAthleteId;
  const payload = (row.payload as Record<string, unknown> | null) ?? null;
  const hiddenFields = readHiddenFields(payload);
  const projected = row.athlete_activities
    ? maskHiddenStats(
      projectActivity(
        row.athlete_activities,
        ctx.planVerdictsByActivity?.get(row.athlete_activities.id) ?? null,
        ctx.qualityNameByActivity?.get(row.athlete_activities.id) ?? null,
      ),
      hiddenFields,
    )
    : null;
  // Start/finish privacy zone (lib/privacy/route-trim.ts): other members get the
  // route minus its first and last 200 m; the runner and staff get all of it.
  const noGps = !!projected && !!ctx.youth && gpsWithheld(
    ctx.youth, { athleteId: ctx.viewerAthleteId, isStaff: ctx.viewerIsStaff }, row.athlete_activities?.athlete_id,
  );
  const activity = projected && noGps
    ? { ...projected, routePreview: null, routeFull: null, hasRoute: false }
    : projected && !seesFullRoute(
    { athleteId: ctx.viewerAthleteId, isStaff: ctx.viewerIsStaff },
    row.athlete_activities?.athlete_id,
  )
    ? (() => {
      const trimmed = routeForOthers(projected.routePreview, ctx.routeAreas?.of(projected.id) ?? (ctx.routeAreas ? null : 'off'));
      return { ...projected, routePreview: trimmed, hasRoute: !!trimmed };
    })()
    : projected;

  const counts = countsFromHidden(row, ctx.hiddenLikeCountByItem, ctx.hiddenCommentCountByItem);
  const social: Pick<FeedItem, 'kudos' | 'latestComment'> = {};
  if (ctx.kudosGiversByItem && ctx.blockedLikeCountByItem) {
    social.kudos = {
      givers: ctx.kudosGiversByItem.get(row.id) ?? [],
      count: Math.max(0, counts.likes - (ctx.blockedLikeCountByItem.get(row.id) ?? 0)),
    };
  }
  if (ctx.latestCommentByItem) social.latestComment = ctx.latestCommentByItem.get(row.id) ?? null;

  return {
    id: row.id,
    type: toFeedItemType(row.type),
    author: {
      athleteId: row.author_athlete_id,
      name: row.athletes?.name || 'Madregot',
      avatarUrl: row.athletes?.avatar_url || null,
      groupName: row.athletes?.groups?.name || null,
      isStaff: row.athletes
        ? holdsStaffRole(heldRoles(row.athletes.role, row.athletes.extra_roles))
        : row.type === 'announcement' && !row.author_athlete_id,
    },
    // A birthday post kept up for days says "אתמול" the day after (lib/feed/birthday.ts).
    body: birthdayBodyAsOf(row.body, (payload as Record<string, unknown> | null)?.date, israelToday()),
    media: toMedia(row.media),
    // A club-record card whose pace is hidden carries no times (lib/records/club-record-card.ts).
    // Nobody is told who hid the pace.
    payload: maskClubRecordPayload(withoutOwner(payload), ctx.recordTimesHidden?.get(row.id)),
    occurredAt: row.occurred_at,
    // Minus a test account's rows this viewer can't see (lib/feed/test-account-filter.ts).
    // One source with the run detail and the like/comment answers (lib/feed/interaction-counts).
    likeCount: counts.likes,
    commentCount: counts.comments,
    likedByMe: ctx.likedItemIds.has(row.id),
    likePreview: ctx.likersByItem?.get(row.id) ?? [],
    commentPreview: ctx.commentsByItem?.get(row.id) ?? [],
    // Only on a card that has one, so the common short-thread card is unchanged.
    ...(ctx.firstCommentByItem?.has(row.id) ? { commentFirst: ctx.firstCommentByItem.get(row.id) } : {}),
    // Announcements have no author, so only staff can take one down; DELETE
    // /api/feed/posts enforces the same pair of rules.
    canDelete:
      (row.type === 'post' && (ctx.viewerIsStaff || isOwn)) ||
      (row.type === 'announcement' && ctx.viewerIsStaff),
    activity,
    paceHidden: hiddenFields.has('pace'),
    ...social,
  };
}

/**
 * Columns the like-list queries select. Shared by /api/feed (to build the inline
 * preview) and /api/feed/likes (the full list) so the two render identically.
 */
export const LIKER_SELECT = `
  feed_item_id, created_at,
  athletes ( id, name, avatar_url )
`;

interface RawLikeRow {
  feed_item_id: string;
  created_at: string;
  athletes?: { id: string; name: string | null; avatar_url: string | null } | null;
}

export function projectLike(value: unknown): { itemId: string; liker: FeedLiker } | null {
  const row = value as RawLikeRow;
  if (!row.athletes?.id) return null;
  return {
    itemId: row.feed_item_id,
    liker: {
      athleteId: row.athletes.id,
      name: row.athletes.name || 'Unknown',
      avatarUrl: row.athletes.avatar_url || null,
    },
  };
}

/**
 * Columns /api/feed selects. Kept next to the projection so the two can't drift.
 *
 * `laps` is read for the plan badge first: `loadFeedPlanVerdicts` grades each
 * planned block over its own stretch of the run, and the laps are the distance/time
 * axis it needs. The raw laps never reach the client. What does is `lapBands` —
 * metres and pace per lap, for the share card's segments chart — and only on a run
 * lapped by something other than the kilometre.
 */
export const FEED_SELECT = `
  id, type, author_athlete_id, body, media, payload, occurred_at, visibility,
  like_count, comment_count,
  athletes ( id, name, avatar_url, role, extra_roles, groups!group_id(name ) ),
  athlete_activities (
    id, athlete_id, garmin_activity_id, activity_name, activity_type, start_time,
    distance, duration, moving_duration, average_pace, average_hr, max_hr,
    calories, elevation_gain, location_name, perceived_rpe, perceived_feel,
    route_preview, route_preview_hd, has_polyline, splits, laps
  )
`;
