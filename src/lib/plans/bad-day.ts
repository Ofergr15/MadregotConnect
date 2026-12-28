import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * A WORKOUT WHOSE DAY IS NO DAY OF THE WEEK (0 = Sunday … 6 = Saturday).
 *
 * The runners' pages leave such a workout out, and the coach's review lists days 0-6 only: nobody saw it was missing. It is
 * never dropped and its day is never taken for known. It is put on a day of its own, with the question in its name, and the
 * coach moves it. 7 is not read as Sunday: the reader's instructions (lib/ai/prompt.ts) name 0 to 6 and give 7 no meaning.
 */

const isDay = (d: unknown): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6;

/** Said in the workout's name: the one place every page shows, and the coach can write over. */
export const ASK_DAY = 'לבדוק באיזה יום';

type Named = { dayOfWeek?: unknown; name?: unknown };
const nameOf = (w: Named | null | undefined) => (typeof w?.name === 'string' ? w.name.trim() : '');

/** The highest part number of a day: a page and the server know a workout by its day and its part. One with none counts by its place. */
const lastPart = (day: ParsedWorkout[]): number => Math.max(day.length, ...day.map((w) => (typeof w.partIndex === 'number' ? w.partIndex : 0)));

/** Every workout on a day of the week. All are already = the very same list. No day is free = after the last part of Sunday. */
export function settleDays<T extends ParsedWorkout>(workouts: T[]): T[] {
  if (workouts.every((w) => isDay(w?.dayOfWeek))) return workouts;
  // "3" is the number 3, written as a text.
  const read = workouts.map((w) => (typeof w?.dayOfWeek === 'string' && /^[0-6]$/.test(w.dayOfWeek) ? { ...w, dayOfWeek: Number(w.dayOfWeek) } : w));
  const taken = new Set(read.map((w) => w?.dayOfWeek));
  let part = lastPart(read.filter((w) => w?.dayOfWeek === 0));
  return read.map((w) => {
    if (!w || isDay(w.dayOfWeek)) return w;
    const free = [0, 1, 2, 3, 4, 5, 6].find((d) => !taken.has(d));
    const day = free ?? 0;
    taken.add(day);
    // One put on Sunday while it was free is part of it for the next.
    if (day === 0) part = free === 0 ? lastPart([w]) : part + 1;
    return { ...w, ...(free === undefined ? { partIndex: part } : {}), dayOfWeek: day, dayUnsure: true as const, name: nameOf(w).includes(ASK_DAY) ? nameOf(w) : [nameOf(w), ASK_DAY].filter(Boolean).join(' · ') };
  });
}

/** The day of one of them was not read. */
export const asksForDay = (workouts: ParsedWorkout[]): boolean => workouts.some((w) => w.dayUnsure);

/**
 * A saved week as a page opens it. One saved before days were checked can hold such a workout: it is shown on a day, marked as a
 * part that was not read, so the coach can move it and save. Nothing is written here. A week with no such workout = the same object.
 */
export function openable<V extends { body: { workouts: ParsedWorkout[] } } | null | undefined>(version: V): V {
  const was = version?.body?.workouts;
  if (!version || !Array.isArray(was)) return version;
  const now = settleDays(was);
  if (now === was) return version;
  const workouts = now.map((w) => (!w?.dayUnsure || !Array.isArray(w.steps) ? w
    : { ...w, steps: w.steps.map((s, i) => (i === 0 ? { ...s, flags: ['unread'] } : s)) }));
  return { ...version, body: { ...version.body, workouts } } as unknown as V;
}

/** Every workout of a week as /api/plans gets it: one list, or a list for each pack. */
function workoutsOf(parsed: unknown): unknown[] {
  const p = parsed as Record<string, unknown> | null | undefined;
  const lists = [p, p?.group1, p?.group2, p?.group3].map((x) => (x as { workouts?: unknown } | null | undefined)?.workouts);
  return lists.flatMap((l) => (Array.isArray(l) ? l : []));
}

/** What did not happen: a save, a publish, or a send to the watches of a week that may be published already. */
type Refused = 'save' | 'publish' | 'send';

const NAME_MOST = 30;
/** The name as the sentence says it: without the question, and never so long that the phone would not show the sentence. */
function said(name: string): string {
  const own = name.split(ASK_DAY).join('').replace(/^[\s·]+|[\s·]+$/g, '');
  const letters = Array.from(own);
  return own ? `״${letters.length > NAME_MOST ? `${letters.slice(0, NAME_MOST - 1).join('').trimEnd()}…` : own}״` : 'אימון בלי שם';
}

/**
 * Why this week does not go out, or null: a workout with no day of the week, or one whose name still asks for it (ASK_DAY, those very
 * words). `workouts`: each one by its place in the list, its name and what stands as its day now. `error` is for the coach: the app
 * shows a sentence of the server only when it is under 200 characters, so one workout is named and the others are counted.
 */
export function badDayBody(workouts: unknown[], what: Refused) {
  const bad = workouts.flatMap((x, index) => {
    const w = x as Named | null;
    return isDay(w?.dayOfWeek) && !nameOf(w).includes(ASK_DAY) ? [] : [{ index, name: nameOf(w), dayOfWeek: w?.dayOfWeek ?? null }];
  });
  return bad.length ? refusal(bad, what) : null;
}

/** The same for /api/plans, by the name alone. The packs hold the same workouts, so each is counted once. */
export function askedDayBody(parsed: unknown, what: Refused) {
  const bad = workoutsOf(parsed).flatMap((x, index) => {
    const w = x as Named | null;
    return nameOf(w).includes(ASK_DAY) ? [{ index, name: nameOf(w), dayOfWeek: w?.dayOfWeek ?? null }] : [];
  });
  const once = bad.filter((b, i) => bad.findIndex((o) => o.name === b.name && o.dayOfWeek === b.dayOfWeek) === i);
  return once.length ? refusal(once, what) : null;
}

function refusal(bad: Array<{ index: number; name: string; dayOfWeek: unknown }>, what: Refused) {
  const more = bad.length > 1 ? ` ועוד ${bad.length - 1}` : '';
  const [no, again] = { save: ['השבוע לא נשמר', 'ולשמור'], publish: ['השבוע לא פורסם', 'ולפרסם'], send: ['לא נשלח לשעונים', 'ולשלוח'] }[what];
  return {
    error: `${no}: לא ידוע באיזה יום ${said(bad[0].name)}${more}. כדאי לפתוח את השבוע, לבחור את היום, למחוק מהשם את המילים ״${ASK_DAY}״ ${again} שוב.`,
    code: 'bad_day' as const, workouts: bad,
  };
}
