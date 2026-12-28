/**
 * Planned running workouts missed in a row (row 40, drawing madregot-missed-workouts). One rule for "היום שלי", the top
 * of the trainee's page and the coach's push, behind `academy_missed_streak`.
 *
 * Counted: a run that was REQUIRED (not "רשות", not strength, a ride or rest), in a week that was published, whose day has
 * ended, on or after the day they joined or came back. Two on one day are one. Any run closes the streak, also on another
 * day; a ride does not. A race week and the week after it are left out, and so is a week with no plan: both stop the count
 * and do not reset it. The club's week is a plan only for whoever trains by it: a trainee with no pack and no week of their
 * own has none.
 *
 * Pure: missed-streak-server.ts reads, this decides.
 */

import { isNotRun } from '@/lib/plans/run-of-day';
import type { ParsedWorkout } from '@/lib/ai/types';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';

/** This plan week and the three before it. */
export const STREAK_WEEKS = 4;
/** A push is about something of now: the last miss is at most this many days old. */
export const PUSH_LAST_MISS_DAYS = 7;

const OTHER_SPORT = /אופני|רכיב|שחי|הליכ|\b(bike|biking|ride|riding|cycling|cycle|swim|swimming|walk|walking)\b/i;
const RUN_WORD = /ריצ|\brun/i;

/** Did the plan REQUIRE a run here? */
export function isRequiredRun(w: ParsedWorkout): boolean {
  if (w.optional || isNotRun(w)) return false;
  const name = w.name ?? '';
  return RUN_WORD.test(name) || !OTHER_SPORT.test(name);
}

export interface PlannedRun { date: string; completed: boolean }

export interface StreakInput {
  today: string;
  /** Required runs of the last four plan weeks. */
  planned: PlannedRun[];
  /** Israel dates of every run that was recorded, planned or not. */
  runDays: string[];
  /** The day they joined, or came back to training: nothing before it counts. */
  since?: string | null;
  /** Race days, near or far: their plan week and the next one are left out. */
  races?: string[];
}

export interface Streak {
  count: number;
  /** First and last missed day; null when nothing was missed. */
  first: string | null;
  last: string | null;
  lastRun: string | null;
}

export function countStreak(i: StreakInput): Streak {
  const lastRun = i.runDays.filter((d) => d <= i.today).sort().pop() ?? null;
  const skipped = new Set((i.races ?? []).flatMap((d) => {
    const week = planWeekStartOf(d);
    return [week, addDaysToDateStr(week, 7)];
  }));
  const missed = new Set<string>();
  const done = new Set<string>();
  for (const p of i.planned) {
    if (p.date >= i.today || (i.since && p.date < i.since) || (lastRun && p.date <= lastRun)) continue;
    if (skipped.has(planWeekStartOf(p.date))) continue;
    (p.completed ? done : missed).add(p.date);
  }
  const days = [...missed].filter((d) => !done.has(d)).sort();
  return { count: days.length, first: days[0] ?? null, last: days[days.length - 1] ?? null, lastRun };
}

// ── Do we know? ──────────────────────────────────────────────────────────────

export interface SyncRow {
  has_garmin?: unknown;
  has_strava?: unknown;
  garmin_last_sync_at?: string | null;
  strava_last_sync_at?: string | null;
}

/**
 * `stopped`: nothing came since `since`. `unknown`: no time of a sync is kept (Apple Watch alone, or never stamped), or it
 * was not read whether the club's week is theirs.
 */
export type NoData = { kind: 'stopped'; since: string } | { kind: 'unknown' } | { kind: 'notConnected' };
export type DataKnown = { known: true; lastSyncAt: string } | { known: false; why: NoData };

/**
 * Did data reach us AFTER the last missed day ended? Anything else is "no data", which is never counted and never sent.
 *
 * A connected Garmin has to have answered after that day itself: a fresh Strava says nothing about runs that a Garmin with
 * a broken sign-in did not send. An Apple Watch keeps no time of a sync, so beside it nobody else's time is enough. An old
 * Strava time alone proves nothing (it is asked mostly when the app is opened), so with a fresh Garmin it is not asked for.
 */
export function dataSince(row: SyncRow | null | undefined, apple: boolean, lastMissed: string): DataKnown {
  const stamps = [row?.has_garmin === true ? row.garmin_last_sync_at : null, row?.has_strava === true ? row.strava_last_sync_at : null]
    .filter((s): s is string => !!s && Number.isFinite(Date.parse(s)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const newest = stamps.pop();
  const dayOf = (at: string) => israelToday(new Date(at));
  if (row?.has_garmin === true) {
    const at = row.garmin_last_sync_at;
    if (!at || !Number.isFinite(Date.parse(at))) return { known: false, why: { kind: 'unknown' } };
    if (dayOf(at) <= lastMissed) return { known: false, why: { kind: 'stopped', since: dayOf(at) } };
  }
  if (apple) return { known: false, why: { kind: 'unknown' } };
  if (newest && dayOf(newest) > lastMissed) return { known: true, lastSyncAt: newest };
  if (newest) return { known: false, why: { kind: 'stopped', since: dayOf(newest) } };
  return { known: false, why: row?.has_garmin === true || row?.has_strava === true ? { kind: 'unknown' } : { kind: 'notConnected' } };
}

// ── Who was told already ─────────────────────────────────────────────────────

/** One record per coach, trainee and streak, in the tick's ledger. `day`: the day the coach was told. */
export const STREAK_TAG = 'missed-streak:';
export const streakTag = (coachId: string, traineeId: string, first: string, day: string) => `${STREAK_TAG}${coachId}:${traineeId}:${first}:${day}`;
/** The same record of a pack leader and a runner of their pack (missed-streak-leaders-server.ts). */
export const LEADER_STREAK_TAG = 'missed-streak-leader:';
export const leaderStreakTag = (leaderId: string, runnerId: string, first: string, day: string) => `${LEADER_STREAK_TAG}${leaderId}:${runnerId}:${first}:${day}`;
/** coach + trainee → the last day the coach was told of them. `prefix`: whose records these are. */
export function toldDays(tags: string[], prefix: string = STREAK_TAG): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tags) {
    const at = t.indexOf(prefix);
    if (at < 0) continue;
    const [coach, trainee, , day] = t.slice(at + prefix.length).split(':');
    if (!coach || !trainee || !day) continue;
    const key = `${coach}:${trainee}`;
    if ((out.get(key) ?? '') < day) out.set(key, day);
  }
  return out;
}

/**
 * The coach heard of this streak already. Told once, it is the same one until a run or a return closes it: a late sync, a
 * plan that was edited or the four-week window moving on may change its first day, and none of them is a new streak.
 */
export function alreadyTold(told: string | undefined, s: { lastRun: string | null; since: string | null }): boolean {
  if (!told) return false;
  const closed = [s.lastRun, s.since].filter((d): d is string => !!d).sort().pop();
  return !closed || closed < told;
}
