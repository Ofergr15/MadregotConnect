import { isDeepStrictEqual } from 'node:util';
import type { ParsedWorkout } from '@/lib/ai/types';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { mergePersonalDays } from './personal-week';
import { planDayKey } from './workout-parsing';

/**
 * An easy week of one club runner, as it is stored: an ordinary week written by hand (personal-week.ts), whose days are easy runs by
 * time and rest, with `easyWeek` beside them. Pure. The state (does it hold) is in lib/watch/easy-hold.ts, the writing in easy-week-server.ts.
 */
export const FEWEST_DAYS = 3;
export const MOST_DAYS = 5;
export const LONGEST_MIN = 300;
export const MOST_WEEKS = 4;

/** Day of the week (0 = Sunday) → minutes. */
export type EasyDays = Record<number, number>;
export interface EasyWeekInfo {
  days: EasyDays;
  /** The first day of the whole of it, also in the weeks added later. */
  from: string;
  /** The day staff look again. It ends nothing by itself. */
  checkOn: string;
}

type Blob = Record<string, unknown> & { workouts?: ParsedWorkout[] };

/** What a request may ask for: 3 to 5 days, whole minutes. null = not that. */
export function readDays(v: unknown): EasyDays | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: EasyDays = {};
  for (const [k, m] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[0-6]$/.test(k) || typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > LONGEST_MIN) return null;
    out[Number(k)] = m;
  }
  const n = Object.keys(out).length;
  return n >= FEWEST_DAYS && n <= MOST_DAYS ? out : null;
}

export function infoOf(blob: unknown): EasyWeekInfo | null {
  const e = (blob as { easyWeek?: Partial<EasyWeekInfo> } | null)?.easyWeek;
  const days = readDays(e?.days);
  return e && days && typeof e.from === 'string' && typeof e.checkOn === 'string' ? { days, from: e.from, checkOn: e.checkOn } : null;
}

/** The weeks from the one that holds `from`: the first can be a part of one. */
export const weeksFrom = (from: string, weeks: number): string[] => Array.from({ length: weeks }, (_, i) => addDaysToDateStr(planWeekStartOf(from), 7 * i));
export const checkDay = (from: string, weeks: number): string => addDaysToDateStr(planWeekStartOf(from), 7 * weeks - 1);

export function easyWorkout(date: string, dayOfWeek: number, minutes: number | undefined): ParsedWorkout {
  const base = { dayOfWeek, workoutKey: `personal-${date}` };
  if (!minutes) return { ...base, name: 'מנוחה', steps: [] } as unknown as ParsedWorkout;
  return { ...base, name: 'ריצה קלה', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: minutes * 60, targetType: 'no_target' }] } as unknown as ParsedWorkout;
}

/** The runner's own days in a stored week are the same in every copy it carries; a club's week can have only the packs' copies. */
function listOf(blob: unknown): ParsedWorkout[] {
  const b = (blob ?? {}) as Record<string, unknown>;
  for (const v of [b.workouts, ...['group1', 'group2', 'group3'].map((k) => (b[k] as { workouts?: unknown } | undefined)?.workouts)]) if (Array.isArray(v)) return v as ParsedWorkout[];
  return [];
}

const daysOf = (blob: Blob | null): number[] => (Array.isArray(blob?.personalDays) ? (blob.personalDays as unknown[]).filter((d): d is number => Number.isInteger(d)) : []);

/**
 * The days of a stored easy week that hold something else than the run or the rest we wrote for that day: a race, or a workout staff wrote for
 * this runner since (personal-week.ts keeps both in one row, under the same kind of key). It is never ours to take away.
 */
export function staffDays(blob: unknown, week: string): string[] {
  const info = infoOf(blob);
  if (!info) return [];
  const all = listOf(blob);
  return daysOf(blob as Blob).filter((d) => {
    const ours = easyWorkout(planDayKey(week, d), d, info.days[d]);
    const there = all.filter((w) => w.dayOfWeek === d);
    return there.length !== 1 || there[0].name !== ours.name || !isDeepStrictEqual(there[0].steps ?? [], ours.steps);
  }).map((d) => planDayKey(week, d));
}

/**
 * One week: easy runs and rest from `start` on, every one of those days the runner's own. Days before it stay the club's (`club`: its published
 * week, or null). `before`: an easy week that ended earlier in this same week, whose passed days stay as they were.
 */
export function easyWeekBlob(club: unknown, week: string, start: string, info: EasyWeekInfo, before: unknown = null): Blob {
  const own: ParsedWorkout[] = [0, 1, 2, 3, 4, 5, 6].filter((d) => planDayKey(week, d) >= start).map((d) => easyWorkout(planDayKey(week, d), d, info.days[d]));
  const was = daysOf(before as Blob | null).filter((d) => planDayKey(week, d) < start);
  const kept = listOf(before).filter((w) => was.includes(w.dayOfWeek));
  return { ...mergePersonalDays(club, [...kept, ...own]), personalDays: [...was, ...own.map((w) => w.dayOfWeek)].sort((a, b) => a - b), easyWeek: info };
}

/** The runner is back from the day after `today`: that day and the ones before it stay theirs, and so does a day staff wrote; the others are the club's. null = no such day. */
export function returnedBlob(stored: unknown, club: unknown, week: string, today: string): Blob | null {
  const blob = stored as Blob;
  const written = staffDays(blob, week);
  const days = daysOf(blob).filter((d) => planDayKey(week, d) <= today || written.includes(planDayKey(week, d)));
  if (!days.length) return null;
  const kept = listOf(blob).filter((w) => days.includes(w.dayOfWeek));
  return { ...mergePersonalDays(club, kept), personalDays: days, easyWeek: { ...(blob.easyWeek as object), returned: today } };
}

/** A week that did not begin: nobody's plan any more (a draft with no workouts, not by hand). What was written stays in it, for the record. */
export const unusedBlob = (stored: unknown, today: string): Blob => ({ workouts: [], easyWeekUnused: { returned: today, was: stored } });
export const isUnused = (blob: unknown): boolean => !!(blob as { easyWeekUnused?: unknown } | null)?.easyWeekUnused;
/** The day staff ended it, as this week says it: returned, or called off before it began. */
export const endedOn = (blob: unknown): string | null => {
  const b = blob as { easyWeek?: { returned?: unknown }; easyWeekUnused?: { returned?: unknown } } | null;
  const day = b?.easyWeekUnused?.returned ?? b?.easyWeek?.returned;
  return typeof day === 'string' ? day : null;
};
/** Ended already, in this week. */
export const isReturned = (blob: unknown): boolean => !!(blob as { easyWeek?: { returned?: unknown } } | null)?.easyWeek?.returned;

/** Something to do is written in that week, by whomever and for any day. */
export const hasWorkout = (blob: unknown): boolean => listOf(blob).some((w) => !!w.steps?.length);

/** The dates of the easy runs up to and with `to`, from the stored weeks. */
export function plannedRuns(rows: Array<{ week_start_date: string; parsed_workouts: unknown }>, to: string): string[] {
  return rows.flatMap((r) => {
    const week = r.week_start_date.slice(0, 10);
    const own = daysOf(r.parsed_workouts as Blob);
    return listOf(r.parsed_workouts).filter((w) => own.includes(w.dayOfWeek) && w.steps?.length).map((w) => planDayKey(week, w.dayOfWeek));
  }).filter((d) => d <= to).sort();
}
