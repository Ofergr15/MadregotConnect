import { createServerClient } from '@/lib/supabase/server';
import { audienceGroupOf } from './audience';
import { notifyAthlete } from '@/lib/push';
import { feedInteractionCopy, kudosCopy, mentionCopy } from '@/lib/notifications/copy';
import { uniqueMentionedAthleteIds, mentionPreview } from '@/lib/feed/mentions';
import { recipientsWhoBlocked } from '@/lib/moderation/blocks';
import { isTestAccount } from '@/lib/athletes/test-accounts';
import { sameWorldRecipients } from '@/lib/youth/world';
import { isStaffRole } from '@/lib/constants';

/**
 * How a comment is announced: from staff (coach / academy_coach / admin) it is the coach's
 * feedback on your run, under `coach` (kind coach_comment), so muting teammates' likes and
 * comments doesn't also silence it. From anyone else it stays a `teammates` comment.
 */
export function commentNotice(actorRole: string | null | undefined): { kind: 'comment' | 'coach_comment'; category: 'teammates' | 'coach' } {
  return isStaffRole(actorRole) ? { kind: 'coach_comment', category: 'coach' } : { kind: 'comment', category: 'teammates' };
}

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

/** The history kinds a like is stored under (likeAnnouncement): a run's ❤️ is a kudos. */
const LIKE_KINDS = ['like', 'kudos'];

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
  /** `feed_items.type`, so a like on a run is announced as a kudos. */
  itemType?: string | null;
}): Promise<void> {
  const { feedItemId, authorAthleteId, actorAthleteId, actorName, kind, commentBody, itemType } = opts;
  if (!shouldNotifyFeedInteraction(opts)) return;
  // A test account's likes/comments never reach a real member (migration 201).
  if (await isTestAccount(createServerClient(), actorAthleteId)) return;
  // U21 youth closed world (migration 414): no like/comment notice across worlds (staff excepted).
  if (authorAthleteId && (await sameWorldRecipients(createServerClient(), actorAthleteId, [authorAthleteId])).length === 0) return;

  const { isKudos, historyKind } = likeAnnouncement(itemType);
  const asKudos = kind === 'like' && isKudos;

  // One like notification per person per item. Like → unlike → like used to tell
  // the author again every time — a new row in their history and +1 on the badge
  // for the same teammate on the same run. Comments are each new, so only likes.
  if (kind === 'like' && await alreadyToldOfLike(authorAthleteId as string, actorAthleteId, feedItemId)) return;

  let notice: ReturnType<typeof commentNotice> | null = null;
  if (kind === 'comment') {
    // Best-effort: a failed read keeps the old teammates comment rather than losing the push.
    try {
      const { data: actorRow } = await createServerClient().from('athletes').select('role').eq('id', actorAthleteId).maybeSingle();
      notice = commentNotice((actorRow as { role?: string | null } | null)?.role);
    } catch { notice = commentNotice(null); }
  }

  await notifyAthlete({
    athleteId: authorAthleteId as string,
    kind: kind === 'like' ? historyKind : (notice?.kind ?? kind),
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
    // it shouldn't be forced-on when nothing else here is.
    category: notice?.category ?? 'teammates',
  });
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
}): Promise<void> {
  const { feedItemId, actorAthleteId, actorName, kind } = opts;
  const notification = buildMentionNotification(opts);
  if (!notification) return;
  const { body: preview } = notification;
  // Someone who blocked the actor isn't told the actor tagged them (fails open).
  const blockers = await recipientsWhoBlocked(createServerClient(), actorAthleteId, notification.mentionedIds);
  const mentionedIds = notification.mentionedIds.filter((id) => !blockers.has(id));

  await Promise.all(
    mentionedIds.map((athleteId) =>
      notifyAthlete({
        athleteId,
        kind: 'mention',
        actorAthleteId,
        // One preview shared by everyone tagged; only the title follows each
        // recipient's own language.
        copy: (locale) => ({ ...mentionCopy(locale, { name: actorName, kind }), body: preview }),
        url: `/feed?item=${feedItemId}`,
        tag: `feed-mention-${feedItemId}-${athleteId}`,
        category: 'teammates',
      }),
    ),
  );
}

export async function loadFeedItemMeta(
  feedItemId: string,
): Promise<{ authorAthleteId: string | null; type: string | null; audienceGroupId?: string | null } | null> {
  const supabase = createServerClient();
  const { data } = await supabase
    .from('feed_items')
    .select('author_athlete_id, type, payload, deleted_at')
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
  };
}
