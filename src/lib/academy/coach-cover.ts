import { isCalendarDate } from '@/lib/calendar-date';
import type { NotificationLocale } from '@/lib/notifications/locale';
import type { PushCopy } from '@/lib/notifications/copy';
import { addDaysToDateStr } from '@/lib/utils';
import { israelInstant } from './offerSlots';

/**
 * An academy coach is away for some days and another academy coach covers (switch `coach_cover`, whole club, off by default).
 * The rules alone, no reads: who is told and what opens is ./coach-cover-server.ts.
 *
 * Nobody is paired with anybody: the trainees stay the away coach's, who keeps hearing everything. Both dates are Israel days
 * and both count, so it ends by itself: nothing runs at the end and nothing has to be taken back.
 */
export const COACH_COVER_FEATURE = 'coach_cover' as const;
/** One row of app_settings, a list. Ids and days only, no names. */
export const COACH_COVER_KEY = 'academy_coach_cover';
export const COVER_MAX_DAYS = 60;
/** An ended one is dropped from the list this long after, at the next save. */
const KEEP_DAYS = 30;

export interface CoachCover {
  /** Who is away. One cover per coach: another one is saved over it only by who names the one they change (`refuseReplace`). */
  coachId: string;
  /** Who covers. */
  byId: string;
  from: string;
  to: string;
  setBy: string | null;
  setAt: string;
}

export function isCoverList(v: unknown): v is CoachCover[] {
  return Array.isArray(v) && v.every((c) => !!c && typeof c === 'object'
    && ['coachId', 'byId', 'from', 'to'].every((k) => typeof (c as Record<string, unknown>)[k] === 'string'));
}

export const coversOn = (list: CoachCover[], day: string): CoachCover[] => list.filter((c) => c.from <= day && day <= c.to);

/**
 * When a cover begins, in ms: 00:00 in Israel on its first day, and one that was set during that day from the moment it was set.
 * A day that is none, or a moment of setting that is not there, begins never, so it opens nothing.
 */
export function coverStart(c: Pick<CoachCover, 'from' | 'setAt'>): number {
  const day = isCalendarDate(c.from) ? Date.parse(israelInstant(c.from, '00:00') ?? '') : NaN;
  const start = Math.max(day, Date.parse(c.setAt ?? ''));
  return Number.isFinite(start) ? start : Infinity;
}

/** Of two, the one that began first. */
export const earlier = (a: CoachCover, b: CoachCover): CoachCover => (coverStart(b) < coverStart(a) ? b : a);

/**
 * The one rule of what whoever covers may read: what was written from the first day of the cover on, and nothing from before.
 * `from`: `coverStart`, or null for a reader who is not here by a cover (all of it is theirs). No time, or one that can't be read, is a no.
 */
export function openFrom(from: number | null | undefined, writtenAt: string | Date | null | undefined): boolean {
  if (from == null) return true;
  const at = writtenAt instanceof Date ? writtenAt.getTime() : Date.parse(writtenAt ?? '');
  return Number.isFinite(at) && at >= from;
}

/**
 * As it is saved. A cover that is set late begins today, so that nothing which was written before anybody covered is opened by a
 * date in the past. Only the one that is on now, with the same two coaches, keeps its first day and the moment it was first set
 * when it is changed: a longer one does not close what was open already.
 */
export function asSaved(c: CoachCover, list: CoachCover[], today: string): CoachCover {
  const same = coversOn(list, today).find((o) => o.coachId === c.coachId && o.byId === c.byId);
  const floor = same?.from ?? today;
  return { ...c, from: c.from < floor ? floor : c.from, setAt: same?.setAt ?? c.setAt };
}

/** What people write in the questionnaire when there is nothing: that is no limitation. Anything else is one, also what is not clear. */
const NOTHING_TO_SAY = new Set(['', 'אין', 'לא', 'ללא', 'אין לי', 'כלום', 'שום דבר', 'אין מגבלות', 'אין מגבלה', 'ללא מגבלות', 'אין לי מגבלות', 'none', 'no', 'nope', 'nothing', 'n a', 'na', 'no limitations', 'no limitation']);
export const saysLimitation = (text: string | null | undefined): boolean =>
  !NOTHING_TO_SAY.has((text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim());

export type CoverRefusal = 'bad_dates' | 'too_long' | 'same_coach' | 'cover_is_away' | 'coach_is_covering';

type Asked = Pick<CoachCover, 'coachId' | 'byId' | 'from' | 'to'>;
/** The covers of other coaches that share a day with this one. */
const meeting = (c: Asked, list: CoachCover[]) => list.filter((o) => o.coachId !== c.coachId && o.from <= c.to && c.from <= o.to);

/** Why it can't be saved, or null. Nobody covers while they are away themselves, so a cover never passes on to a third coach. */
export function refuseCover(c: Asked, list: CoachCover[], today: string): CoverRefusal | null {
  if (!isCalendarDate(c.from) || !isCalendarDate(c.to) || c.to < c.from || c.to < today) return 'bad_dates';
  if (c.to > addDaysToDateStr(c.from, COVER_MAX_DAYS - 1)) return 'too_long';
  if (c.coachId === c.byId) return 'same_coach';
  const meets = meeting(c, list);
  if (meets.some((o) => o.coachId === c.byId)) return 'cover_is_away';
  if (meets.some((o) => o.byId === c.coachId)) return 'coach_is_covering';
  return null;
}

/** The other cover because of which `refuseCover` said no: the first one, by its first day. */
export function coverInTheWay(c: Asked, list: CoachCover[], why: CoverRefusal): CoachCover | null {
  if (why !== 'cover_is_away' && why !== 'coach_is_covering') return null;
  return meeting(c, list).filter((o) => (why === 'cover_is_away' ? o.coachId === c.byId : o.byId === c.coachId))
    .sort((a, b) => a.from.localeCompare(b.from))[0] ?? null;
}

/** The one this coach has: on now, or still to come. */
export const coverOfCoach = (list: CoachCover[], coachId: string, today: string): CoachCover | null =>
  list.find((o) => o.coachId === coachId && o.to >= today) ?? null;

/** The cover that somebody has before them while they change it. */
export type Replaces = Pick<CoachCover, 'byId' | 'from' | 'to'>;
const sameCover = (a: Replaces, b: Replaces): boolean => a.byId === b.byId && a.from === b.from && a.to === b.to;
export type ReplaceRefusal = 'coach_has_cover' | 'cover_changed';

/**
 * One cover is never saved over another by accident. A coach who has one: only for whoever says which one they change, and only
 * while it is still that one. `c` is what would be saved (`asSaved`): when it is there already, this is the same save once more.
 */
export function refuseReplace(c: Asked, list: CoachCover[], today: string, replaces: Replaces | null): ReplaceRefusal | null {
  const has = coverOfCoach(list, c.coachId, today);
  if (has && sameCover(has, c)) return null;
  if (!replaces) return has ? 'coach_has_cover' : null;
  return has && sameCover(has, replaces) ? null : 'cover_changed';
}

/** Ending the one somebody has before them (`seen`): not when it is another one by now. None left is ended already. */
export function refuseEnd(list: CoachCover[], coachId: string, today: string, seen: Replaces | null): 'cover_changed' | null {
  const has = coverOfCoach(list, coachId, today);
  return has && seen && !sameCover(has, seen) ? 'cover_changed' : null;
}

const kept = (list: CoachCover[], coachId: string, today: string) =>
  list.filter((c) => c.coachId !== coachId && c.to >= addDaysToDateStr(today, -KEEP_DAYS));

export const withCover = (list: CoachCover[], c: CoachCover, today: string): CoachCover[] => [...kept(list, c.coachId, today), c];
export const withoutCover = (list: CoachCover[], coachId: string, today: string): CoachCover[] => kept(list, coachId, today);

/** For whoever covers, where the coach's own push opens the trainee's page or tests: those stay closed to them, the conversation is open. */
export function coveringCopy(locale: NotificationLocale, title: string, fact?: string | null): PushCopy {
  const said = (fact || '').trim().replace(/\.$/, '');
  const why = locale === 'he'
    ? 'ההודעה הגיעה אליך כי ההחלפה אצלך. לחיצה פותחת את השיחה.'
    : 'You are covering for their coach. Tap to open the conversation.';
  return { title, body: `${said ? `${said}. ` : ''}${why}` };
}

/** A push as it is, or for whoever covers: the same words, and why it came to them. */
export const asCoverer = (locale: NotificationLocale, covers: boolean, copy: PushCopy): PushCopy =>
  (covers ? coveringCopy(locale, copy.title, copy.body) : copy);

/**
 * `created_by` of an inbox row that somebody got because they cover, with the last day as it was then. Whether it is still shown and
 * counted is asked of the covers there are now (`withoutOverCovers`): one may be ended early or made longer.
 */
export const COVER_ROW = 'cover:';
export const isCoverRow = (r: { created_by?: string | null }): boolean => !!r.created_by?.startsWith(COVER_ROW);
