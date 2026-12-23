import { readAudience } from './model';

/**
 * Who can see the FEED POST a message leaves, next to who it was sent to. Only a message to one pack or more, with
 * `pack_feed_audience` on, is written as a pack post (lib/feed/audience); every other post is the whole club's.
 *
 *  - people + no push: the feed post would be the only thing sent, and it has no private form, so nothing is published
 *    and the sender is told (`peopleNeedPush`). Until 22.12 it went up club-wide.
 *  - a pack, or the academy, whose post is club-wide: it goes out as before (the flag is the owner's decision), and the
 *    answer says so in `notice` + `visibleTo: 'club'`, so nobody believes only that pack can read it.
 */
export type FeedReach = 'club' | 'pack' | 'none';

export const PEOPLE_NEED_PUSH = {
  code: 'people_need_push',
  error: 'הודעה לאנשים מסוימים יוצאת רק כהתראה לטלפון. בלי התראה היא הייתה עולה לפיד של כל המועדון, ולכן לא פורסם דבר. אפשר להדליק את ההתראה ולשלוח שוב.',
} as const;

export const CLUB_WIDE_NOTICE = 'הפוסט בפיד גלוי לכל המועדון, לא רק לקהל שנבחר.';

/** A message to named people with the push off: refused, whoever sends it and however it arrives. */
export function peopleNeedPush(body: unknown): boolean {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return b.push === false && readAudience(b.audience)?.mode === 'people';
}

/** The feed post of one audience row (scheduled_notifications / surveys words for it). */
export function feedReach(audienceType: string | null | undefined, packOnly: boolean): FeedReach {
  if (audienceType === 'athlete') return 'none';
  return audienceType === 'group' && packOnly ? 'pack' : 'club';
}

/** What the sender is told about the post: always `visibleTo`, and `notice` when it is wider than who they picked. */
export function reachAnswer(audienceType: string | null | undefined, packOnly: boolean): { visibleTo: FeedReach; notice?: string } {
  const visibleTo = feedReach(audienceType, packOnly);
  const wider = visibleTo === 'club' && !!audienceType && audienceType !== 'all';
  return { visibleTo, ...(wider ? { notice: CLUB_WIDE_NOTICE } : {}) };
}

/** The circle (עיגול מדרגות) has no audience: it is always the whole club's. */
export const PEOPLE_NO_CIRCLE = {
  code: 'people_no_circle',
  error: 'העיגול גלוי לכל המועדון, ולכן הודעה לאנשים מסוימים לא יכולה לעלות גם בו. לא פורסם דבר. אפשר לבחור רק בפיד, עם התראה לטלפון.',
} as const;

/** A circle asked for with a message to named people. */
export function peopleInCircle(body: unknown): boolean {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return b.audience !== undefined && readAudience(b.audience)?.mode === 'people';
}
