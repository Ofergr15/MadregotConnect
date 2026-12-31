/** Pure pieces of "workouts like this one" (which run is like which, pace at HR 130–140). */
import type { Workout } from '@/lib/run-analysis/workout';

export type SimilarScope = 'same' | 'type' | 'all';

export interface SimilarSession {
  id: string;
  date: string;
  title: string;
  distanceM: number;
  avgPace: number | null;
  avgHr: number | null;
  repPaces: number[];
  repsOnTarget: number | null;
  repsTotal: number | null;
  paceAtHr: number | null;
  today?: true;
}

export interface SimilarFacts { quality: boolean; repLen: number; repCount: number; distanceM: number; /** No rest between the rounds. */ continuous?: boolean }

const HR_LO = 130;
const HR_HI = 140;

const within = (a: number, b: number, frac: number) => b > 0 && Math.abs(a - b) / b <= frac;

/**
 * Is a past workout like this one, for the short list on the run's page? The same length of a
 * round (±25%), rest between rounds in both or in neither, and between half and twice the work:
 * 8 × 1000 with a rest is not a 24 km run cut into kilometres, though both start with 1000 m.
 */
export function likeWorkout(today: Workout, past: Workout): boolean {
  const work = (w: Workout) => w.reps.reduce((s, r) => s + r.meters, 0);
  const ratio = work(past) / (work(today) || 1);
  return past.set.continuous === today.set.continuous && within(past.set.meters, today.set.meters, 0.25) && ratio >= 0.5 && ratio <= 2;
}

/** Does a past run belong in this scope, against today's run? */
export function matchesScope(scope: SimilarScope, today: SimilarFacts, past: SimilarFacts): boolean {
  if (today.quality) {
    if (!past.quality) return false;
    if (scope === 'all') return true;
    if (!!past.continuous !== !!today.continuous) return false;
    if (!within(past.repLen, today.repLen, 0.25)) return false;
    return scope === 'type' || Math.abs(past.repCount - today.repCount) <= 1;
  }
  if (past.quality) return false;
  if (scope === 'same') return within(past.distanceM, today.distanceM, 0.15);
  if (scope === 'type') return within(past.distanceM, today.distanceM, 0.30);
  return past.distanceM >= 0.6 * today.distanceM;
}

/** Moving pace (s/km) over the samples whose HR sits in [130, 140]; pauses (≥5 s gaps) skipped. */
export function paceAtHrOf(series: { t?: number[]; d?: number[]; hr?: number[] } | null | undefined): number | null {
  const { t, d, hr } = series || {};
  if (!t || !d || !hr || t.length < 2 || d.length !== t.length || hr.length !== t.length) return null;
  let sec = 0; let m = 0;
  for (let i = 1; i < t.length; i++) {
    const h = hr[i]; const dt = t[i] - t[i - 1]; const dd = d[i] - d[i - 1];
    if (h == null || h < HR_LO || h > HR_HI || dt <= 0 || dt >= 5 || dd <= 0) continue;
    sec += dt; m += dd;
  }
  return m >= 500 ? Math.round(sec / (m / 1000)) : null;
}
