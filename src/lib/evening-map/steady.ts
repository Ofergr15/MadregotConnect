/**
 * Which runs may have a line on the pack's evening map: only one that is KNOWN to have gone on from start to end. Pure.
 *
 * It is known by three things together: the run's own trace (`activity_streams`: seconds and metres), its whole time by the clock
 * (`elapsed_duration`), and its recording. Any of them missing, or not agreeing with the others = not known = no line. The trace says
 * when and not where, so nothing is cut out of the middle: the whole line is left out, and the runner is a name like others without one.
 *
 * What is looked for: a minute or more in one place, the 40 m around it included, so a wait of 45 seconds can already count. Half a
 * minute at a traffic light is going on.
 */
import { haversineM, type LatLng } from '@/lib/privacy/route-ends';

/** This long in one place is a stop. */
export const STOP_S = 60;
/** Less than this in STOP_S is standing: a slow walk is about 65 m. */
export const STAND_M = 40;
/** This much of the way without leaving STAND_M is walking to and fro in one place. */
export const TURN_M = 120;
/** So near either end the runner's own hole covers it (lines.ts: an end is 200 m or more inside). */
export const ENDS_M = 100;

export interface Trace { t: unknown; d: unknown }

const numbers = (v: unknown): number[] | null =>
  (Array.isArray(v) && v.length > 1 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null);

/** true = the run is known to have had no stop away from its ends. `elapsed`: its whole time in seconds, stops included. */
export function isSteady(run: { distance: unknown; elapsed: unknown; points: LatLng[]; trace: Trace | null | undefined }): boolean {
  const [t, d] = [numbers(run.trace?.t), numbers(run.trace?.d)];
  const [elapsed, distance] = [Number(run.elapsed), Number(run.distance)];
  if (!t || !d || t.length !== d.length || !(elapsed > 0) || !(distance > 0)) return false;
  const total = d[d.length - 1];
  // A trace that is not of the whole run says nothing about the rest: a watch that was stopped, a trace that was cut short.
  if (t[0] < 0 || t[0] >= STOP_S || elapsed - (t[t.length - 1] - t[0]) >= STOP_S) return false;
  if (Math.abs(total - distance) > Math.max(ENDS_M, distance * 0.05)) return false;
  return !stands(t, d, total) && !turnsAbout(run.points);
}

/** Somewhere away from the ends: a minute with hardly a metre, or a minute that was not recorded. */
function stands(t: number[], d: number[], total: number): boolean {
  let from = 0;
  for (let i = 1; i < t.length; i++) {
    if (t[i] < t[i - 1] || d[i] < d[i - 1]) return true; // not in order: not known
    const away = d[i] > ENDS_M && d[i - 1] < total - ENDS_M;
    if (away && t[i] - t[i - 1] >= STOP_S) return true;
    while (d[i] - d[from] >= STAND_M) from++;
    if (away && d[from] < total - ENDS_M && t[i] - t[from] >= STOP_S) return true;
  }
  return false;
}

/** Somewhere away from the ends, a stretch of the way that stays around the place where it began. */
function turnsAbout(points: LatLng[]): boolean {
  const at: number[] = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + haversineM(points[i - 1], points[i]));
  const last = at[at.length - 1] - ENDS_M;
  for (let i = 0; i < points.length && at[i] < last; i++) {
    let j = i + 1;
    while (j < points.length && haversineM(points[i], points[j]) < STAND_M) j++;
    // `j - 1` is the last point that is still there.
    if (at[j - 1] > ENDS_M && at[j - 1] - at[i] >= TURN_M) return true;
  }
  return false;
}
