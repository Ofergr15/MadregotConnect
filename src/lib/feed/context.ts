import type { createServerClient } from '@/lib/supabase/server';
import {
  KUDOS_GIVER_PREVIEW_COUNT,
  LIKER_SELECT,
  LIKE_PREVIEW_COUNT,
  type ProjectContext,
} from '@/lib/feed/project';
import { buildLikeIndex } from '@/lib/feed/likes';
import {
  COMMENT_SELECT,
  COMMENT_PREVIEW_COUNT,
  buildCommentPreviewIndex,
  buildFirstCommentIndex,
  type FeedComment,
} from '@/lib/feed/comments';
import { blockedAuthorIds } from '@/lib/moderation/blocks';
import { loadFeedPlanVerdicts, type VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import { qualityNamesForPage } from '@/lib/activities/quality-name';
import { hiddenInteractorsFor, hiddenCountsByItem, withoutHiddenInteractors } from '@/lib/feed/test-account-filter';
import { hiddenPlus } from '@/lib/athletes/test-accounts';
import { likedByViewer } from '@/lib/feed/interaction-counts';
import { youthAthleteIds } from '@/lib/youth/world';
import { loadRouteAreas } from '@/lib/privacy/hidden-areas';
import { recordTimesHidden } from '@/lib/records/club-record-card-hidden';

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * The members this viewer blocked that the hidden set doesn't already drop (so nobody is
 * subtracted twice), never the viewer. Pure; exported for tests.
 */
export function blockedBeyondHidden(hidden: Set<string>, blocked: Set<string>, viewerAthleteId: string | null): string[] {
  return [...blocked].filter((id) => id !== viewerAthleteId && !hidden.has(id));
}

/**
 * feed_item_id -> likes by `blockedIds` (#236 kudos count). One read for the page, none when
 * the viewer blocked nobody. Null on a failed read: the caller then ships no `kudos` rather
 * than a count that might include a blocked member (fails closed, unlike the stored totals).
 */
export async function blockedLikeCounts(
  db: SupabaseServer,
  itemIds: string[],
  blockedIds: string[],
): Promise<Map<string, number> | null> {
  const counts = new Map<string, number>();
  if (blockedIds.length === 0 || itemIds.length === 0) return counts;
  try {
    const { data, error } = await db
      .from('feed_likes')
      .select('feed_item_id, athlete_id')
      .in('feed_item_id', itemIds)
      .in('athlete_id', blockedIds);
    if (error) return null;
    const blocked = new Set(blockedIds);
    for (const r of (data || []) as Array<{ feed_item_id: string; athlete_id: string }>) {
      if (!blocked.has(r.athlete_id)) continue;
      counts.set(r.feed_item_id, (counts.get(r.feed_item_id) || 0) + 1);
    }
    return counts;
  } catch {
    return null;
  }
}

export interface FeedContextViewer {
  athleteId: string | null;
  isStaff: boolean;
}

/**
 * Everything `projectFeedItem` needs BESIDES the feed row itself: who liked it,
 * whether the viewer did, the newest comments, and the plan verdict for its run.
 *
 * This exists because those four were assembled inline in `/api/feed` and nowhere
 * else, while `ProjectContext` makes all of them optional — so the routes that
 * project a single item passed `likedItemIds: new Set()` and nothing more, and got
 * a card that TypeScript was perfectly happy with and that was wrong in four ways
 * at once. Reported (65b76956) as "the likes don't appear properly": a run opened
 * from its notification showed a bare "3" where the club feed showed three faces
 * and "תל ועוד 2", and its heart was hollow no matter how many times you'd tapped
 * it, because `likedByMe` was computed against an empty set. The comment preview
 * and the plan ring were missing from that card too; nobody had filed those yet.
 *
 * Building the context is therefore a function, not a literal — one place that
 * knows the full set, so a new field lands on every surface at once instead of on
 * whichever route the author happened to be editing.
 *
 * Takes the feed rows already fetched (any shape with an `id`, optionally with the
 * embedded `athlete_activities`) so it costs one round of queries for a page of 20
 * or for a single item, and short-circuits to empty maps for an empty page.
 */
export async function loadFeedContext(
  supabase: SupabaseServer,
  rows: unknown[],
  viewer: FeedContextViewer,
  /**
   * `hidden`: the viewer's hidden interactors when the route already holds them — exactly
   * `hiddenInteractorsFor(viewer)`: `callerVisibility(viewer).hidden`, or an empty set for staff.
   * /api/feed has that visibility from its own gate, so passing it saves the 2-3 reads of
   * rebuilding it (EFFICIENCY Q7 item 1). Omitted: read here, as before.
   * `blocked`: `blockedAuthorIds(viewer)` when the route already asked. Same rule.
   */
  opts: { hidden?: Set<string>; blocked?: Promise<Set<string>> } = {},
): Promise<ProjectContext> {
  const base: ProjectContext = {
    viewerAthleteId: viewer.athleteId,
    viewerIsStaff: viewer.isStaff,
    likedItemIds: new Set<string>(),
    likersByItem: new Map(),
    commentsByItem: new Map(),
    planVerdictsByActivity: new Map(),
  };

  const itemIds = (rows as Array<{ id?: string } | null>)
    .map((r) => r?.id)
    .filter((id): id is string => !!id);
  if (itemIds.length === 0) return base;

  // Through `unknown`: the generated select type calls the embedded
  // `athlete_activities` an array, but it's a to-one FK join and arrives as a
  // single object — the same reason `projectFeedItem` casts its own row.
  const activityRows = (rows as unknown as Array<{ athlete_activities?: VerdictActivityRow | null }>)
    .map((r) => r.athlete_activities)
    .filter((a): a is VerdictActivityRow => !!a);

  // Likes, comment previews and plan verdicts are independent reads against
  // different tables, so they go out together rather than one after the other —
  // the feed is the app's landing page and this is on its critical path.
  // Test accounts' likes/comments are hidden from other non-staff viewers, and the
  // counts drop them too (lib/feed/test-account-filter.ts). Fails open.
  const hiddenRead = opts.hidden ? Promise.resolve(opts.hidden) : hiddenInteractorsFor(supabase as never, viewer);
  // A member the viewer blocked (migration 203) is dropped from the comment preview
  // and its count, the same as GET /api/feed/comments drops them from the thread —
  // otherwise the card showed a comment the opened thread then didn't. Fails open.
  const blockedRead = opts.blocked ?? blockedAuthorIds(supabase, viewer.athleteId);
  // Threads longer than the preview also carry their opening comment. Only those
  // items are asked for, so a page with short threads costs no extra query. The
  // stored total is an upper bound on the visible one, so this never misses a
  // thread that needs it.
  const longThreadIds = (rows as Array<{ id?: string; comment_count?: number | null } | null>)
    .filter((r): r is { id: string; comment_count?: number | null } => !!r?.id && (r.comment_count ?? 0) > COMMENT_PREVIEW_COUNT)
    .map((r) => r.id);
  const firstCommentsRead = longThreadIds.length === 0
    ? Promise.resolve({ data: [] as unknown[], error: null })
    : Promise.resolve(
      supabase
        .from('feed_comments')
        .select(COMMENT_SELECT)
        .in('feed_item_id', longThreadIds)
        .is('deleted_at', null)
        .order('created_at', { ascending: true })
        .limit(longThreadIds.length * 10),
    ).catch(() => ({ data: [] as unknown[], error: null }));
  // The hidden counts chain off their own reads instead of waiting for the likes/comments round
  // as well (task 309: one round trip off the feed's critical path). Comments also drop the
  // members the viewer blocked (task 155), so that count chains off both reads.
  const hiddenLikesRead = hiddenRead.then((hidden) => hiddenCountsByItem(supabase as never, 'feed_likes', itemIds, hidden));
  hiddenLikesRead.catch(() => {});
  const hiddenCommentsRead = Promise.all([hiddenRead, blockedRead])
    .then(([hidden, blocked]) => hiddenCountsByItem(supabase as never, 'feed_comments', itemIds, hiddenPlus(hidden, blocked)));
  hiddenCommentsRead.catch(() => {});
  // "Liked by me" is an exact lookup (lib/feed/interaction-counts, task 257): the likes read below
  // is one PostgREST page (≤ 1000 rows) for the whole feed page, so on a busy page an early ❤️ of
  // the viewer's could fall off it and the card drew it un-liked while the run detail said given.
  const mineRead = likedByViewer(supabase as never, itemIds, viewer.athleteId);
  // U21 youth (migration 414): no route map on a youth's run, and none for a youth viewer.
  const youthRead = youthAthleteIds(supabase as never);
  // The areas left out of other members' lines (switch route_area_cut): beside the page's other reads. Never throws.
  const areasRead = loadRouteAreas(supabase as never, viewer, (activityRows as Array<{ id: string; athlete_id: string; route_preview?: unknown; route_preview_hd?: unknown }>)
    .filter((a) => Array.isArray(a.route_preview_hd) || Array.isArray(a.route_preview))
    .map((a) => ({ id: a.id, athleteId: a.athlete_id })));
  // A club-record card is about a run whose pace may be hidden. Reads only when the page has such a card. Never throws.
  const recordTimesRead = recordTimesHidden(supabase, rows, viewer);
  // Social layer (#236): the kudos row and the latest-comment line also drop the members this
  // viewer blocked (the same blockedRead). Their likes are counted in one read chained off the two sets, alongside
  // the likes/comments round rather than after it.
  const socialHiddenRead = Promise.all([hiddenRead, blockedRead]).then(([h, b]) => {
    const beyond = blockedBeyondHidden(h, b, viewer.athleteId);
    return { hidden: hiddenPlus(h, beyond), beyond };
  });
  socialHiddenRead.catch(() => {});
  const blockedLikesRead = socialHiddenRead.then(({ beyond }) => blockedLikeCounts(supabase, itemIds, beyond));
  blockedLikesRead.catch(() => {});
  const [likesRes, commentsRes, verdicts, qualityNameByActivity] = await Promise.all([
    // Newest-first so the preview names match what the like sheet shows at the top.
    supabase
      .from('feed_likes')
      .select(LIKER_SELECT)
      .in('feed_item_id', itemIds)
      .order('created_at', { ascending: false }),
    // Newest-first, then trimmed per item in buildCommentPreviewIndex. The row cap
    // is a safety valve against one runaway thread, not a per-item guarantee:
    // Postgres has no cheap "last N per group" here, and at club scale a page's
    // worth of comments is a couple of dozen rows. If a single item ever eats the
    // whole budget the card just shows fewer comments than it could — the count and
    // the full thread stay correct.
    supabase
      .from('feed_comments')
      .select(COMMENT_SELECT)
      .in('feed_item_id', itemIds)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(itemIds.length * COMMENT_PREVIEW_COUNT * 10),
    // Never throws and never rejects — a page with no plans, or a plan read that
    // fails, comes back as an empty map and the cards show no badge.
    //
    // The viewer is passed in because the ring is not public: an accuracy
    // percentage is a score on a named person, so it is graded for the person
    // looking and for staff, and simply not computed for anyone else's runs.
    // Filtering at the source rather than at render time means a stranger's score
    // never reaches the response to be dropped from later.
    loadFeedPlanVerdicts(supabase, activityRows, {
      athleteId: viewer.athleteId,
      isStaff: viewer.isStaff,
    }),
    // A quality session's run goes under the coach's name for it; never throws.
    qualityNamesForPage(supabase, activityRows as never).catch(() => new Map<string, string>()),
  ]);
  if (likesRes.error) throw likesRes.error;
  if (commentsRes.error) throw commentsRes.error;

  const hidden = await hiddenRead;
  // hiddenPlus keeps a test-account caller's allow list an allow list (a plain Set spread would not).
  const hiddenCommenters = hiddenPlus(hidden, await blockedRead);
  const [hiddenLikeCountByItem, hiddenCommentCountByItem, firstRes] = await Promise.all([
    hiddenLikesRead,
    hiddenCommentsRead,
    firstCommentsRead,
  ]);

  const commentsByItem = buildCommentPreviewIndex(
    withoutHiddenInteractors(commentsRes.data || [], hiddenCommenters),
    viewer.athleteId,
    viewer.isStaff,
    COMMENT_PREVIEW_COUNT,
  );
  const likes = buildLikeIndex(withoutHiddenInteractors(likesRes.data || [], hidden), viewer.athleteId, LIKE_PREVIEW_COUNT);

  // #236: the same rows, with the blocked members dropped as well. No extra likes/comments read.
  const socialHidden = (await socialHiddenRead).hidden;
  const kudosGivers = buildLikeIndex(
    withoutHiddenInteractors(likesRes.data || [], socialHidden),
    viewer.athleteId,
    KUDOS_GIVER_PREVIEW_COUNT,
  ).likersByItem;
  const latestCommentByItem = new Map<string, FeedComment>();
  for (const [itemId, [newest]] of buildCommentPreviewIndex(
    withoutHiddenInteractors(commentsRes.data || [], socialHidden),
    viewer.athleteId,
    viewer.isStaff,
    1,
  )) {
    if (newest) latestCommentByItem.set(itemId, newest);
  }
  const blockedLikeCountByItem = await blockedLikesRead;

  return {
    ...base,
    likedItemIds: new Set([...likes.likedItemIds, ...(await mineRead)]),
    likersByItem: likes.likersByItem,
    commentsByItem,
    // A failed read is no opening comment, never a failed page.
    firstCommentByItem: buildFirstCommentIndex(
      firstRes.error ? [] : withoutHiddenInteractors((firstRes.data || []) as unknown[], hiddenCommenters),
      viewer.athleteId,
      viewer.isStaff,
      commentsByItem,
    ),
    planVerdictsByActivity: verdicts,
    qualityNameByActivity,
    hiddenLikeCountByItem,
    hiddenCommentCountByItem,
    youth: await youthRead,
    routeAreas: await areasRead,
    kudosGiversByItem: kudosGivers,
    ...(blockedLikeCountByItem ? { blockedLikeCountByItem } : {}),
    latestCommentByItem,
    recordTimesHidden: await recordTimesRead,
  };
}
