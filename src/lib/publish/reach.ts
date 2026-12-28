import { isTrackAudience } from '@/lib/academy/track-audience';
import { readAudience } from './model';

/**
 * Who can see the FEED POST a message leaves, next to who it was sent to. Only a message to one pack or more, with
 * `pack_feed_audience` on, is written as a pack post (lib/feed/audience); every other post is the whole club's.
 *
 *  - one track of the academy: no post at all, whatever was asked for.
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

/** To one track of the academy: the feed has no post that only they can see, so none is written (lib/feed/announce). */
export const TRACK_ONLY_NOTICE = 'זה מגיע רק למי שבמסלול שנבחר, ולכן אין פוסט בפיד.';

export const CLUB_WIDE_NOTICE = 'הפוסט בפיד גלוי לכל המועדון, לא רק לקהל שנבחר.';

/**
 * A pin was asked for and the post is not pinned: a pin is put on a post, so a message that is still waiting to be sent has
 * nothing to pin. `waits`: no post is up yet; `some`: a part of the packs' posts is not. Sent, and not in the feed (writing a
 * post never fails the send, lib/feed/announce): `lost` for a part of the packs, `missing` for the one post.
 * `failed`: the post is up and the pin was refused; the message is out, so it must not be sent again for it.
 */
export const NOT_PINNED = {
  waits: 'הפוסט יעלה כשההודעה תישלח, ולכן הוא עוד לא נעוץ. אחרי שיעלה אפשר לנעוץ אותו מהאפליקציה.',
  some: 'חלק מהפוסטים עוד לא עלו, ולכן הם לא נעוצים. אחרי שיעלו אפשר לנעוץ אותם מהאפליקציה.',
  failed: 'הנעיצה לא נשמרה. ההודעה כבר פורסמה, ולא צריך לשלוח אותה שוב. אפשר לנעוץ את הפוסט מהאפליקציה.',
  lost: 'לא לכל הדבוקות נמצא פוסט בפיד, ולכן לא הכול נעוץ. אפשר לבדוק באפליקציה לאיזו דבוקה חסר פוסט.',
  missing: 'הפוסט לא נמצא בפיד, ולכן הוא לא נעוץ. אפשר לבדוק באפליקציה אם הוא עלה.',
} as const;

/** A survey went out and its card on the feed did not end up as asked: the survey is not sent again for it, or people get it twice. */
export const SURVEY_OUT = {
  notPinned: 'הנעיצה לא נשמרה. הסקר כבר פורסם, ולא צריך לשלוח אותו שוב. אפשר לנעוץ את הפוסט מהאפליקציה.',
  noCard: 'הסקר פורסם, אבל הוא לא עלה לפיד. לא צריך לשלוח אותו שוב, אחרת יהיו שני סקרים זהים.',
} as const;

/** A message to named people with the push off: refused, whoever sends it and however it arrives. */
export function peopleNeedPush(body: unknown): boolean {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return b.push === false && readAudience(b.audience)?.mode === 'people';
}

/** The feed post of one audience row (scheduled_notifications / surveys words for it). */
export function feedReach(audienceType: string | null | undefined, packOnly: boolean): FeedReach {
  if (audienceType === 'athlete' || isTrackAudience(audienceType)) return 'none';
  return audienceType === 'group' && packOnly ? 'pack' : 'club';
}

/** What the sender is told about the post: always `visibleTo`, and `notice` when it is wider than who they picked. */
export function reachAnswer(audienceType: string | null | undefined, packOnly: boolean): { visibleTo: FeedReach; notice?: string } {
  const visibleTo = feedReach(audienceType, packOnly);
  if (isTrackAudience(audienceType)) return { visibleTo, notice: TRACK_ONLY_NOTICE };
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
