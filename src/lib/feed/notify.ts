import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { audienceGroupOf } from './audience';
import { recipientsWhoMaySee } from './author-gate';
import { recordCardOf } from './only-me';
import { notifyOnce, type Once } from '@/lib/notifications/once';
import { feedInteractionCopy, kudosCopy, mentionCopy, threadReplyCopy } from '@/lib/notifications/copy';
import { uniqueMentionedAthleteIds, mentionPreview } from '@/lib/feed/mentions';
import { recipientsWhoBlocked } from '@/lib/moderation/blocks';
import { isTestAccount } from '@/lib/athletes/test-accounts';
import { sameWorldRecipients } from '@/lib/youth/world';
import { isFeatureEnabled } from '@/lib/features/server';
import { isStaffRole } from '@/lib/constants';
import { KIND_CATEGORY } from '@/lib/notifications/prefs';

export interface FeedInteractionInput {
  authorAthleteId: string | null;
  actorAthleteId: string;
  actorName: string;
  kind: 'like' | 'comment';
  /** Comment text, used to preview the comment in the notification body. */
  commentBody?: string;
}

/**
 * How a like is announced, which depends on what was liked.
 *
 * A like on a run is a kudos and has always been called one — that is the
 * wording on the push button, in the Notification Center row, and in Hebrew
 * ("כיף", not "לייק"). Now that the 👍 on a notification and the ❤️ on a feed
 * card write the same `feed_likes` row, they have to say the same thing too:
 * without this the same gesture read as "נתן/ה לך כיף על הריצה" from one entry
 * point and "אהב את הפוסט שלך" from the other, on a run, which isn't a post.
 *
 * `historyKind` is what lands in the notification history — kept as 'kudos' for
 * runs so the Notification Center keeps grouping them the way it already does.
 */
export function likeAnnouncement(itemType: string | null | undefined): {
  isKudos: boolean;
  historyKind: 'like' | 'kudos';
} {
  const isKudos = itemType === 'activity';
  return { isKudos, historyKind: isKudos ? 'kudos' : 'like' };
}

/**
 * Whether this feed interaction is worth a notification at all — false for a
 * system item with no author, or for someone interacting with their own item.
 *
 * This used to also build the title and body, but the recipient's notification
 * language isn't known until the send path resolves it, and this function is
 * called before that. So it keeps the guard (the part with a decision in it)
 * and hands the wording to feedInteractionCopy.
 */
export function shouldNotifyFeedInteraction(input: FeedInteractionInput): boolean {
  const { authorAthleteId, actorAthleteId } = input;
  return !!authorAthleteId && authorAthleteId !== actorAthleteId;
}

/** The history kinds a like is stored under (likeAnnouncement): a run's ❤️ is a kudos, a coach's is its own (Q-012). */
const LIKE_KINDS = ['like', 'kudos', 'coach_kudos'];

/**
 * Q-012: is this a coach reacting to a runner's own run? Then it goes out as `coach_kudos` / `coach_comment`,
 * which the runner's `coach` switch governs, instead of the social kinds under `teammates`.
 *
 * Runs only (a like on a post or a birthday is social whoever gave it), and only to a runner: between two staff
 * members it stays social, or every colleague's like would get past the staff-quiet `teammates` default
 * (prefs.ts STAFF_QUIET_CATEGORIES). A failed read answers false: the notice still goes out, as it always did.
 */
async function isCoachOnRunnersRun(itemType: string | null | undefined, actorId: string, runnerId: string | null | undefined): Promise<boolean> {
  if (itemType !== 'activity' || !runnerId || runnerId === actorId) return false;
  try {
    const { data } = await createServerClient().from('athletes').select('id, role').in('id', [actorId, runnerId]);
    const roles = new Map(((data || []) as Array<{ id: string; role: string | null }>).map((a) => [a.id, a.role]));
    return roles.has(runnerId) && isStaffRole(roles.get(actorId)) && !isStaffRole(roles.get(runnerId));
  } catch {
    return false;
  }
}

/** Has `author` already been notified that `actor` liked this item? Errors count as "no". */
async function alreadyToldOfLike(author: string, actor: string, feedItemId: string): Promise<boolean> {
  try {
    const { data } = await createServerClient()
      .from('scheduled_notifications')
      .select('id')
      .eq('audience_type', 'athlete')
      .eq('audience_id', author)
      .eq('actor_athlete_id', actor)
      .eq('url', `/feed?item=${feedItemId}`)
      .in('kind', LIKE_KINDS)
      .limit(1);
    return (data || []).length > 0;
  } catch {
    return false;
  }
}

/** Best-effort push to the author of a liked or commented feed item. */
export async function notifyFeedInteraction(opts: {
  feedItemId: string;
  authorAthleteId: string | null;
  actorAthleteId: string;
  actorName: string;
  kind: 'like' | 'comment';
  /** Comment text, used to preview the comment in the notification body. */
  commentBody?: string;
  /** `feed_items.type`: a like on a run is announced as a kudos, and a coach's reaction to one is the coach's (Q-012). */
  itemType?: string | null;
  /** A comment sent under a client id: each person is told of it once. */
  once?: Once | null;
}): Promise<void> {
  const { feedItemId, authorAthleteId, actorAthleteId, actorName, kind, commentBody, itemType } = opts;
  if (!shouldNotifyFeedInteraction(opts)) return;
  // A test account's likes/comments never reach a real member (migration 201).
  if (await isTestAccount(createServerClient(), actorAthleteId)) return;
  // U21 youth closed world (migration 414): no like/comment notice across worlds (staff excepted).
  if (authorAthleteId && (await sameWorldRecipients(createServerClient(), actorAthleteId, [authorAthleteId])).length === 0) return;
  // An author who blocked the actor isn't told of their like/kudos/comment (same check as mentions; fails open).
  if ((await recipientsWhoBlocked(createServerClient(), actorAthleteId, [authorAthleteId as string])).size > 0) return;

  const { isKudos, historyKind } = likeAnnouncement(itemType);
  const asKudos = kind === 'like' && isKudos;

  // One like notification per person per item. Like → unlike → like used to tell
  // the author again every time — a new row in their history and +1 on the badge
  // for the same teammate on the same run. Comments are each new, so only likes.
  if (kind === 'like' && await alreadyToldOfLike(authorAthleteId as string, actorAthleteId, feedItemId)) return;

  const fromCoach = await isCoachOnRunnersRun(itemType, actorAthleteId, authorAthleteId);
  const sentKind = kind === 'like' ? (fromCoach ? 'coach_kudos' : historyKind) : (fromCoach ? 'coach_comment' : kind);

  await notifyOnce({
    athleteId: authorAthleteId as string,
    kind: sentKind,
    actorAthleteId,
    copy: (locale) => (asKudos
      ? kudosCopy(locale, { name: actorName })
      : feedInteractionCopy(locale, { name: actorName, kind, commentBody })),
    url: `/feed?item=${feedItemId}`,
    // Per item, not per pair. Two teammates reacting to the same run replace
    // each other's card on the lock screen rather than stacking two — which is
    // what the feed's own likes have always done, and is why the kudos path's
    // old per-pair tag isn't kept here.
    tag: `feed-${kind}-${feedItemId}`,
    // Same "what my teammates are up to" bucket as notifyTeammatesOfActivity
    // — a like/comment is exactly this kind of low-stakes social ping, and
    // it shouldn't be forced-on when nothing else here is. A coach's, on the
    // runner's own run, is `coach` (Q-012). Read off the kind, so the push and
    // the badge can't disagree about which switch governs it.
    category: KIND_CATEGORY[sentKind],
  }, opts.once);
}

/**
 * The item's author is tagged in a comment on their own item: they get the mention
 * push only, not "X commented" next to "X tagged you" for the same words.
 */
export function authorAlsoTagged(body: string, actorAthleteId: string, authorAthleteId: string | null): boolean {
  return !!authorAthleteId && uniqueMentionedAthleteIds(body, actorAthleteId).includes(authorAthleteId);
}

export interface MentionNotificationInput {
  body: string;
  actorAthleteId: string;
  actorName: string;
  kind: 'post' | 'comment';
}

/**
 * Who to notify about a mention, plus the preview of the text they were
 * mentioned in — or null when nobody's actually mentioned. The body IS the
 * mention's own text, so unlike the title there is nothing here to translate;
 * the title comes from mentionCopy on the send path, once the recipient's
 * language is known.
 */
export function buildMentionNotification(
  input: MentionNotificationInput,
): { mentionedIds: string[]; body: string } | null {
  const { body, actorAthleteId } = input;
  const mentionedIds = uniqueMentionedAthleteIds(body, actorAthleteId);
  if (mentionedIds.length === 0) return null;

  // Tokens rendered as @Name — the raw `@[Name](uuid)` used to reach the lock screen.
  return { mentionedIds, body: mentionPreview(body, 80) };
}

/**
 * Best-effort push to every athlete @mentioned in a new post/comment body
 * (excluding a self-mention). One push per mentioned athlete — a mention is
 * a direct "someone tagged you" ping, not a group broadcast, so this always
 * runs regardless of who else got notified for the same post/comment (a
 * like/comment notifies only the author; a mention can reach anyone tagged,
 * author included if they're one of the people tagged by someone else).
 */
export async function notifyMentions(opts: {
  feedItemId: string;
  body: string;
  actorAthleteId: string;
  actorName: string;
  kind: 'post' | 'comment';
  /** The commented item's author and `feed_items.type` (Q-012, see below). Omitted for a new post. */
  itemAuthorId?: string | null;
  itemType?: string | null;
  /** A comment sent under a client id: each person is told of it once. */
  once?: Once | null;
}): Promise<void> {
  const { feedItemId, actorAthleteId, actorName, kind, itemAuthorId, itemType } = opts;
  const notification = buildMentionNotification(opts);
  if (!notification) return;
  const { body: preview } = notification;
  // Someone who blocked the actor isn't told the actor tagged them (fails open).
  const blockers = await recipientsWhoBlocked(createServerClient(), actorAthleteId, notification.mentionedIds);
  // Nor is anyone who may not see the item itself: the tag carries its words and a link to it.
  const mentionedIds = await recipientsWhoMaySee(createServerClient(), feedItemId, notification.mentionedIds.filter((id) => !blockers.has(id)));

  // A coach tagging the runner in a comment on that runner's own run: the mention replaces the comment push
  // (authorAlsoTagged), so for the runner it has to be the coach's comment too. Anyone else tagged: a mention.
  const coachCommentTo = itemAuthorId && mentionedIds.includes(itemAuthorId)
    && await isCoachOnRunnersRun(itemType, actorAthleteId, itemAuthorId) ? itemAuthorId : null;

  await Promise.all(
    mentionedIds.map((athleteId) => {
      const sentKind = athleteId === coachCommentTo ? 'coach_comment' : 'mention';
      return notifyOnce({
        athleteId,
        kind: sentKind,
        actorAthleteId,
        // One preview shared by everyone tagged; only the title follows each
        // recipient's own language.
        copy: (locale) => ({ ...mentionCopy(locale, { name: actorName, kind }), body: preview }),
        // A tag in a comment says so (`comments=1`), so the app can open the comments. A client that does not read it opens the
        // item, as before. `coach_comment` opens them by its kind, and its url stays the one the other comment rows have.
        url: `/feed?item=${feedItemId}${sentKind === 'mention' && kind === 'comment' ? '&comments=1' : ''}`,
        tag: `feed-mention-${feedItemId}-${athleteId}`,
        category: KIND_CATEGORY[sentKind],
      }, opts.once);
    }),
  );
}

/** SC-1: the flag (club rollout, resolved for the commenter) that turns on thread-reply notifications. */
export const THREAD_REPLIES_FEATURE = 'notif_thread_replies' as const;

/**
 * SC-1, pure: who else hears about a new comment — everyone who commented on the item before, once each.
 * Never the commenter, never the item's author (notifyFeedInteraction tells them, or the mention does), and never
 * someone this comment tags (the mention push says more — one push per person per comment).
 */
export function threadReplyRecipients(input: {
  commenterIds: ReadonlyArray<string | null | undefined>;
  actorAthleteId: string;
  authorAthleteId: string | null;
  mentionedIds: readonly string[];
}): string[] {
  const skip = new Set<string>([input.actorAthleteId, ...input.mentionedIds]);
  if (input.authorAthleteId) skip.add(input.authorAthleteId);
  const out: string[] = [];
  for (const id of input.commenterIds) {
    if (typeof id !== 'string' || !id || skip.has(id)) continue;
    skip.add(id);
    out.push(id);
  }
  return out;
}

/**
 * SC-1: a new comment notifies the thread's earlier participants (flag notif_thread_replies, off = nothing here).
 * The same gates as a comment push to the author — a test-account actor reaches nobody; notifyAthlete applies the
 * youth world, pending actors, the `teammates` category switch and quiet hours — plus: someone who blocked the
 * commenter is not told, and only people who may still see the item are (recipientsWhoMaySee; the pack's own check stays).
 * Best-effort; never throws.
 */
export async function notifyThreadParticipants(opts: {
  feedItemId: string;
  authorAthleteId: string | null;
  audienceGroupId?: string | null;
  actorAthleteId: string;
  actorName: string;
  commentBody: string;
  once?: Once | null;
}): Promise<number> {
  const { feedItemId, authorAthleteId, actorAthleteId, actorName, commentBody } = opts;
  try {
    const db = createServerClient();
    if (!(await isFeatureEnabled(THREAD_REPLIES_FEATURE, actorAthleteId, db).catch(() => false))) return 0;
    if (await isTestAccount(db, actorAthleteId)) return 0;
    const { data, error } = await db
      .from('feed_comments')
      .select('athlete_id, created_at')
      .eq('feed_item_id', feedItemId)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(500);
    if (error) return 0;
    let ids = threadReplyRecipients({
      commenterIds: ((data || []) as Array<{ athlete_id: string | null; created_at?: string }>)
        // A repeat: whoever joined the thread after this comment was not to be told of it.
        .filter((r) => !opts.once?.firstAt || !r.created_at || Date.parse(r.created_at) <= Date.parse(opts.once.firstAt)).map((r) => r.athlete_id),
      actorAthleteId,
      authorAthleteId,
      mentionedIds: uniqueMentionedAthleteIds(commentBody, actorAthleteId),
    });
    if (ids.length === 0) return 0;
    if (opts.audienceGroupId) {
      // A pack-only post: fail closed — only the pack and staff, as they read it now.
      const { data: rows, error: e2 } = await db.from('athletes').select('id, group_id, role').in('id', ids);
      if (e2) return 0;
      const ok = new Set(((rows || []) as Array<{ id: string; group_id: string | null; role: string | null }>)
        .filter((a) => isStaffRole(a.role) || a.group_id === opts.audienceGroupId)
        .map((a) => a.id));
      ids = ids.filter((id) => ok.has(id));
    }
    const blockers = await recipientsWhoBlocked(db, actorAthleteId, ids);
    // An earlier commenter may no longer be someone who sees this item (or its author) at all.
    ids = await recipientsWhoMaySee(db, feedItemId, ids.filter((id) => !blockers.has(id)));
    for (let i = 0; i < ids.length; i += 10) {
      await Promise.all(ids.slice(i, i + 10).map((athleteId) => notifyOnce({
        athleteId,
        kind: 'comment',
        actorAthleteId,
        copy: (locale) => threadReplyCopy(locale, { name: actorName, commentBody }),
        url: `/feed?item=${feedItemId}`,
        tag: `feed-comment-${feedItemId}`,
        category: 'teammates',
      }, opts.once)));
    }
    return ids.length;
  } catch (err) {
    console.error('Feed thread-reply notify error:', errorCode(err));
    return 0;
  }
}

export async function loadFeedItemMeta(
  feedItemId: string,
): Promise<{ authorAthleteId: string | null; type: string | null; audienceGroupId?: string | null; visibility?: string | null; recordCard?: unknown; activityId?: string } | null> {
  const supabase = createServerClient();
  const { data } = await supabase
    .from('feed_items')
    .select('author_athlete_id, type, payload, deleted_at, visibility, activity_id')
    .eq('id', feedItemId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!data) return null;
  // A club post about one member (a birthday, lib/feed/birthday.ts) has no author; its
  // likes and comments go to the person it is about, the way a post's go to its author.
  const honoree = (data.payload as { honoreeId?: unknown } | null)?.honoreeId;
  return {
    authorAthleteId: data.author_athlete_id ?? (typeof honoree === 'string' ? honoree : null),
    type: (data.type as string) ?? null,
    // T121: the pack a pack-only post is for (lib/feed/audience.ts) — the like/comment routes check it.
    audienceGroupId: audienceGroupOf(data.payload),
    // ROLE-AUDIT S2: a run marked "רק אני" — only its author and staff may like or comment on it.
    visibility: typeof data.visibility === 'string' ? data.visibility : null,
    // A card about a record follows its run's own mark (lib/feed/only-me).
    ...(recordCardOf(data.payload) && { recordCard: data.payload }),
    // ...and so does the card of a second copy of a run.
    ...(data.activity_id && { activityId: String(data.activity_id) }),
  };
}
