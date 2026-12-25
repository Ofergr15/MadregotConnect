// Was the whole day run? The installed app's own answer for a runner's week (DayWorkouts.outcome in the app),
// for the screens that speak about somebody else's week. A day may ask for two workouts and a workout may be
// recorded in pieces: each workout is read against its own run, and the day is done only when all of them are.
// Not read here: a scored run's main block, which the app prefers to the kilometres when it has one.

import { isStrengthSession } from '@/lib/activities/strength-adherence';
import { RANGE_SLACK } from './plan-range';
import { APP_DONE_SHARE } from './week-status';
import type { WeekSession } from './workout-parsing';

export type AskedSession = Pick<WeekSession, 'name' | 'type' | 'optional' | 'kmMin' | 'kmMax' | 'kmFrom'>;

/** How far a run may be from a workout's length and still be that workout (ScoreRingRule.distanceTolerance). */
const TOLERANCE = 0.15;
const EPS = 0.0001; // 0.8 × 6 is 4.800000000000001

const isRun = (s: AskedSession) => s.kmMax > 0 && !isStrengthSession(s.name, s.type);
/** What the day asks to be run: not an optional run, strength or a rest row. */
export const requiredRuns = <T extends AskedSession>(day: T[]): T[] => day.filter((s) => !s.optional && isRun(s));

const shortest = (s: AskedSession) => (s.kmMin > 0 ? Math.min(s.kmMin, s.kmMax) : s.kmMax);
const gap = (km: number, s: AskedSession) => Math.abs(km - (shortest(s) + s.kmMax) / 2);
const near = (km: number, s: AskedSession) => km >= shortest(s) * (1 - TOLERANCE) && km <= s.kmMax * (1 + TOLERANCE);

/** Under 80% of the shortest it asks for; of a range the coach wrote, under its short end less what a GPS can be off by. */
function isShort(km: number, s: AskedSession): boolean {
  const lo = shortest(s);
  const written = s.kmFrom === 'coach' && s.kmMin > 0 && s.kmMax - lo > 0.05;
  return km < lo * (written ? 1 - RANGE_SLACK : APP_DONE_SHARE) - EPS;
}

/** One workout: its longest run, or all of them when together they are about its length (a warm-up and a cool-down recorded apart). */
function oneDone(s: AskedSession, optional: AskedSession[], kms: number[]): boolean {
  const all = kms.reduce((a, b) => a + b, 0);
  const fits = all <= s.kmMax * (1 + TOLERANCE);
  // An easy run is only its kilometres; a quality workout cut short is not made whole by a long jog.
  const joined = optional.length === 0
    ? fits || s.type === 'easy' || s.type === 'progressive'
    : fits && !kms.some((km) => optional.some((o) => near(km, o)));
  return !isShort(kms[0] < shortest(s) && joined ? all : kms[0], s);
}

/** As many runs as workouts: the longest is the longest workout, or each takes the run nearest to it when that leaves none short. */
function pairedDone(asked: AskedSession[], kms: number[]): boolean {
  const byLength = [...asked].sort((a, b) => b.kmMax - a.kmMax);
  if (byLength.every((s, i) => !isShort(kms[i], s))) return true;
  const sessions = [...asked];
  const left = [...kms];
  while (sessions.length) {
    let best = { s: 0, r: 0, gap: Infinity };
    sessions.forEach((s, i) => left.forEach((km, j) => { if (gap(km, s) < best.gap) best = { s: i, r: j, gap: gap(km, s) }; }));
    if (isShort(left[best.r], sessions[best.s])) return false;
    sessions.splice(best.s, 1);
    left.splice(best.r, 1);
  }
  return true;
}

/** Every required workout of the day was run, none of them in part. `day` = all its sessions; false when nothing was run or asked for. */
export function isDayDone(day: AskedSession[], runKms: number[]): boolean {
  const asked = requiredRuns(day);
  const kms = runKms.filter((km) => km > 0).sort((a, b) => b - a);
  if (!asked.length || !kms.length) return false;
  if (asked.length === 1) return oneDone(asked[0], day.filter((s) => s.optional && isRun(s)), kms);
  if (kms.length === 1) {
    // "2 warm-up" and "10 tempo" in one recording of 12 are both of them; 18 on a day of 18 and 4 is the 18.
    const lo = asked.reduce((a, s) => a + shortest(s), 0);
    const hi = asked.reduce((a, s) => a + s.kmMax, 0);
    return kms[0] >= lo * APP_DONE_SHARE - EPS && Math.abs(kms[0] - (lo + hi) / 2) < Math.min(...asked.map((s) => gap(kms[0], s)));
  }
  return kms.length >= asked.length && pairedDone(asked, kms.slice(0, asked.length));
}
