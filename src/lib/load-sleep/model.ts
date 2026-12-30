import { addDaysToDateStr } from '@/lib/utils';

/**
 * R168: a runner's own last seven days against their usual, their longest run against the month before it, and sleep beside
 * them. Distance only: no heart rate, no score. The borders below pick a word; they say nothing about the body.
 */

export const LEARN_DAYS = 28;
/** So long without a run, and the usual is learned from the start: one week back would be measured against almost nothing. */
export const BREAK_DAYS = 21;
export const LONGEST_BACK = 30;
/** The days that are read: the last seven, and thirty before the first of them. */
export const DAYS_READ = 6 + LONGEST_BACK;
/** With more than this share of the runs left out, the rest would be shown as if it were all of them. */
export const LEFT_OUT_SHARE = 0.2;
export const USUAL_NIGHTS = 14;
export const NIGHTS_READ = 30;

export interface LoadRun { id: string; date: string; km: number; strava: boolean }
export interface SleepNight {
  date: string; seconds: number;
  /** 'HH:MM' on the athlete's own clock; absent before migration 470 or for a night Garmin gave no times for. */
  bedtime?: string | null; wake?: string | null;
}

export type WeekWord = 'less' | 'usual' | 'bit_more' | 'more';
export type LongestWord = 'within' | 'bit_more' | 'clear_step';

export interface OwnLoad {
  /** `not_enough`: too many of the runs came only from Strava, and those are not counted. */
  status: 'ready' | 'learning' | 'none' | 'not_enough';
  daysKnown: number;
  daysLeft: number;
  week: { km: number; usualKm: number; word: WeekWord } | null;
  longest: { km: number; date: string; beforeKm: number | null; word: LongestWord | null } | null;
  /** Runs of these days that were left out because Strava is their only source. */
  stravaOnlyRuns: number;
}
export interface OwnSleep { date: string; seconds: number; usualSeconds: number | null }
/**
 * What the watch gave, as it came: the nights with sleep of the last seven days, oldest first, and the newest one of `NIGHTS_READ`
 * days. `lastDate` null = none in all of them, which is not the same as a week with none.
 */
export interface OwnNights { week: SleepNight[]; lastDate: string | null }

const r1 = (n: number) => Math.round(n * 10) / 10;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const sum = (runs: LoadRun[]) => runs.reduce((s, r) => s + r.km, 0);

export function weekWord(km: number, usual: number): WeekWord {
  const ratio = km / usual;
  if (ratio < 0.8) return 'less';
  if (ratio <= 1.1) return 'usual';
  return ratio <= 1.3 ? 'bit_more' : 'more';
}

export function longestWord(km: number, before: number): LongestWord {
  if (km <= before) return 'within';
  return km <= before * 1.1 ? 'bit_more' : 'clear_step';
}

/** Since when there are runs with no long break, up to today. null = none now. */
function knownSince(runs: LoadRun[], today: string): string | null {
  let since: string | null = null;
  for (const date of runs.map((r) => r.date).sort().reverse()) {
    if (daysBetween(date, since ?? today) > BREAK_DAYS) break;
    since = date;
  }
  return since;
}

export function buildOwnLoad(all: LoadRun[], today: string): OwnLoad {
  const read = all.filter((r) => r.km > 0 && r.date <= today && r.date >= addDaysToDateStr(today, -DAYS_READ));
  const runs = read.filter((r) => !r.strava);
  const stravaOnlyRuns = read.length - runs.length;
  const since = knownSince(runs, today);
  const daysKnown = since ? Math.min(daysBetween(since, today) + 1, LEARN_DAYS) : 0;
  const base = { daysKnown, daysLeft: LEARN_DAYS - daysKnown, week: null, longest: null, stravaOnlyRuns };
  // Of all the days, and of the last seven by themselves: three runs left out this week are not "0 km, less than usual".
  const weekFrom = addDaysToDateStr(today, -6);
  const tooMany = (of: LoadRun[]) => of.filter((r) => r.strava).length > of.length * LEFT_OUT_SHARE;
  if (tooMany(read) || tooMany(read.filter((r) => r.date >= weekFrom))) return { ...base, status: 'not_enough' };
  if (!since) return { ...base, status: 'none' };
  if (daysKnown < LEARN_DAYS) return { ...base, status: 'learning' };

  const last7 = runs.filter((r) => r.date >= weekFrom);
  const km = r1(sum(last7));
  const usualKm = r1(sum(runs.filter((r) => r.date >= addDaysToDateStr(today, 1 - LEARN_DAYS))) / 4);
  const top = [...last7].sort((a, b) => b.km - a.km || a.date.localeCompare(b.date))[0];
  let longest: OwnLoad['longest'] = null;
  if (top) {
    const before = runs.filter((r) => r.date < top.date && r.date >= addDaysToDateStr(top.date, -LONGEST_BACK));
    const beforeKm = before.length ? r1(Math.max(...before.map((r) => r.km))) : null;
    longest = { km: r1(top.km), date: top.date, beforeKm, word: beforeKm ? longestWord(r1(top.km), beforeKm) : null };
  }
  return { ...base, status: 'ready', week: usualKm > 0 ? { km, usualKm, word: weekWord(km, usualKm) } : null, longest };
}

/** The nights with sleep in them, newest first. A night that was asked for and came empty is stored too, and is not one of them. */
const withSleep = (nights: SleepNight[], today: string) => nights
  .filter((n) => n.seconds > 0 && n.date <= today && n.date > addDaysToDateStr(today, -NIGHTS_READ))
  .sort((a, b) => b.date.localeCompare(a.date));

export function buildOwnNights(nights: SleepNight[], today: string): OwnNights {
  const known = withSleep(nights, today);
  const from = addDaysToDateStr(today, -6);
  return {
    week: known.filter((n) => n.date >= from).reverse().map((n) => ({ date: n.date, seconds: n.seconds, bedtime: n.bedtime ?? null, wake: n.wake ?? null })),
    lastDate: known[0]?.date ?? null,
  };
}

/** The last night, today's or yesterday's: an older one is not "last night". The usual is of the nights before it. */
export function buildOwnSleep(nights: SleepNight[], today: string): OwnSleep | null {
  const known = withSleep(nights, today);
  const last = known[0];
  if (!last || last.date < addDaysToDateStr(today, -1)) return null;
  const rest = known.slice(1);
  const usualSeconds = known.length >= USUAL_NIGHTS ? Math.round(rest.reduce((s, n) => s + n.seconds, 0) / rest.length) : null;
  return { date: last.date, seconds: last.seconds, usualSeconds };
}
