import type { PushResult } from '@/lib/garmin/push-week';

// Garmin refused to delete an earlier workout: what is new arrived, and the old one may be on the watch beside it.
// The send is still a success (an app that does not know the fields would call any error "not sent", which is not
// true), and the answer says it in fields of its own. Sending again tries the delete again.

export type OldStaysCode = 'old-not-removed' | 'old-not-removed-rest';
const named = (days: string[]) => days.map((d) => `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}`).join(', ');

/** '-rest': only days that became rest had something to take off, so nothing new arrived. */
const WORDS: Record<'coach' | 'runner', Record<OldStaysCode, string>> = {
  coach: {
    'old-not-removed': 'האימונים החדשים הגיעו, אבל אימון קודם אולי עדיין בשעון',
    'old-not-removed-rest': 'אימון קודם אולי עדיין בשעון, ביום שהפך למנוחה',
  },
  runner: {
    'old-not-removed': 'האימון החדש הגיע, אבל אימון קודם אולי עדיין בשעון. אפשר למחוק אותו ב-Garmin Connect',
    'old-not-removed-rest': 'אימון קודם אולי עדיין בשעון, ביום שהפך למנוחה. אפשר למחוק אותו ב-Garmin Connect',
  },
};

/** What one send left behind. */
export interface LeftBehind { days: string[]; arrived: boolean }

/** Nothing when nothing stayed. */
export function leftBehind(r: Pick<PushResult, 'oldStays' | 'notRemoved' | 'workoutIds'>): LeftBehind | undefined {
  const days = [...new Set([...(r.oldStays ?? []), ...(r.notRemoved ?? [])])].sort();
  return days.length ? { days, arrived: !!r.workoutIds?.length } : undefined;
}

/** Days with a workout that did not go because one of the day was run (push-week `ranUnclear`). */
export const RAN_UNCLEAR = 'ran-unclear' as const;
/** `sentDates`: the days of the send that got a workout. Such a day was partly sent, so it is not called "not updated". */
export const ranUnclearText = (days: string[], sentDates: string[] = []) => {
  const none = days.filter((d) => !sentDates.includes(d));
  const part = days.filter((d) => sentDates.includes(d));
  return [
    ...(none.length ? [`${named(none)}: כבר בוצע אימון ביום הזה ולא ברור איזה מהם, אז השעון לא עודכן ואימון קודם אולי עדיין בו`] : []),
    ...(part.length ? [`${named(part)}: אחד מאימוני היום לא נשלח, כי כבר בוצע אימון ביום הזה`] : []),
  ].join('. ');
};

export interface OldStaysAnswer { oldStays: true; code: OldStaysCode | typeof RAN_UNCLEAR; message: string; days: string[];
  /** Of `days`, those where a workout was held and nothing went. A held day that is not here was partly sent. There whenever a day was held. */
  unclearDays?: string[] }

/** The fields for the answer; none when nothing stayed. */
export function oldStaysAnswer(left: LeftBehind | undefined, who: 'coach' | 'runner'): OldStaysAnswer | Record<string, never> {
  if (!left?.days.length) return {};
  const code: OldStaysCode = left.arrived ? 'old-not-removed' : 'old-not-removed-rest';
  return { oldStays: true, code, message: WORDS[who][code], days: left.days };
}

/** For a coach, of one send: what stayed on the watch, and the days left as they are. The same fields, for every app that shows them. */
export function stayedAnswer(r: Pick<PushResult, 'oldStays' | 'notRemoved' | 'workoutIds' | 'ranUnclear' | 'sentDates'>): OldStaysAnswer | Record<string, never> {
  const old = oldStaysAnswer(leftBehind(r), 'coach');
  const days = r.ranUnclear ?? [];
  if (!days.length) return old;
  const said = { message: ranUnclearText(days, r.sentDates), unclearDays: days.filter((d) => !r.sentDates?.includes(d)) };
  return 'code' in old
    ? { ...old, ...said, message: `${old.message}. ${said.message}`, days: [...new Set([...old.days, ...days])].sort() } as OldStaysAnswer
    : { oldStays: true, code: RAN_UNCLEAR, days, ...said };
}

/**
 * A send that went through and put no workout on the watch: only rest days, or it only took something off. Said beside the
 * success, in a field of its own. A sender that doesn't list its workouts (Apple's queue, "already has it") is not known, and says nothing.
 */
export const nothingNew = (r: { status?: string; workoutIds?: unknown; nothingSent?: boolean }): boolean =>
  r.status === 'success' && !r.nothingSent && Array.isArray(r.workoutIds) && !r.workoutIds.length;

/** The field for an answer; none when a workout was sent, or it is not known. */
export const nothingNewAnswer = (r: Parameters<typeof nothingNew>[0]): { nothingNew?: true } => (nothingNew(r) ? { nothingNew: true } : {});

/** A cancelled workout went (lib/watch/cancelled-off): the days, and the same line in both languages. */
export interface TakenOff { days: string[]; message: string; messageEn: string }

/** The field for a coach's answer; none when nothing went. */
export function takenOffAnswer(days: string[] | undefined): { takenOff: TakenOff } | Record<string, never> {
  if (!days?.length) return {};
  const one = days.length === 1;
  return { takenOff: {
    days,
    message: `${one ? 'אימון שבוטל ירד' : 'אימונים שבוטלו ירדו'} מ-Garmin Connect: ${named(days)}`,
    messageEn: `${one ? 'A cancelled workout was' : 'Cancelled workouts were'} taken off Garmin Connect: ${named(days)}`,
  } };
}
