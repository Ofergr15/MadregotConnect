import type { PushResult } from '@/lib/garmin/push-week';

// Garmin refused to delete an earlier workout: what is new arrived, and the old one may be on the watch beside it.
// The send is still a success (an app that does not know the fields would call any error "not sent", which is not
// true), and the answer says it in fields of its own. Sending again tries the delete again.

export type OldStaysCode = 'old-not-removed' | 'old-not-removed-rest';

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

export interface OldStaysAnswer { oldStays: true; code: OldStaysCode; message: string; days: string[] }

/** The fields for the answer; none when nothing stayed. */
export function oldStaysAnswer(left: LeftBehind | undefined, who: 'coach' | 'runner'): OldStaysAnswer | Record<string, never> {
  if (!left?.days.length) return {};
  const code: OldStaysCode = left.arrived ? 'old-not-removed' : 'old-not-removed-rest';
  return { oldStays: true, code, message: WORDS[who][code], days: left.days };
}

/** A cancelled workout went (lib/watch/cancelled-off): the days, and the same line in both languages. */
export interface TakenOff { days: string[]; message: string; messageEn: string }

/** The field for a coach's answer; none when nothing went. */
export function takenOffAnswer(days: string[] | undefined): { takenOff: TakenOff } | Record<string, never> {
  if (!days?.length) return {};
  const named = days.map((d) => `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}`).join(', ');
  const one = days.length === 1;
  return { takenOff: {
    days,
    message: `${one ? 'אימון שבוטל ירד' : 'אימונים שבוטלו ירדו'} מ-Garmin Connect: ${named}`,
    messageEn: `${one ? 'A cancelled workout was' : 'Cancelled workouts were'} taken off Garmin Connect: ${named}`,
  } };
}
