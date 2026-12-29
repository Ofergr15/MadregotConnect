import type { ExecutionVerdict } from './verdict';
import { alignLaps, isRestType, isSideType, type Lap, type PlannedSegment } from '@/lib/academy/segments';

/**
 * `score_one_truth`: two ways a session run as asked comes out as a bad one, because its laps are not the plan's steps:
 *  - the warm-up (or the cool-down) was not recorded, and every lap is taken for the step beside it;
 *  - automatic laps of a kilometre are taken for repeats of about a kilometre.
 * Read otherwise only where the laps show the other reading clearly, and there is one such reading. Else null: read as before.
 */
export interface SessionReading {
  laps: Lap[];
  /** The lap of each planned step, -1 = it was not recorded. */
  lapFor: number[];
  /** The laps are not the watch's own: made again from automatic laps, each repeat at the pace of them all. */
  rebuilt?: true;
}

const isWork = (s: PlannedSegment) => !isRestType(s.type) && !isSideType(s.type);
const near = (is: number, asked: number, share: number, least: number) => Math.abs(is - asked) <= Math.max(asked * share, least);
/** Metres for a step in metres, seconds for one in time; a step with neither is not told apart by its length. */
function fits(step: PlannedSegment, lap: Lap | undefined, share: number): boolean | null {
  if (!lap) return false;
  if (step.distanceM) return near(lap.distance, step.distanceM, share, 15);
  if (step.durationSec) return near(lap.duration, step.durationSec, share, 3);
  return null;
}

/** Is this the lap of each step? The work by its length, a rest roughly, and a warm-up of at least 40% of what was asked. */
function isReading(planned: PlannedSegment[], laps: Lap[], lapFor: number[]): boolean {
  let work = 0;
  for (const [i, step] of planned.entries()) {
    const lap = lapFor[i] < 0 ? undefined : laps[lapFor[i]];
    if (isWork(step)) {
      if (fits(step, lap, 0.1) !== true) return false;
      work += 1;
    } else if (lap && isRestType(step.type)) {
      if (fits(step, lap, 0.35) === false) return false;
    } else if (lap && ((step.distanceM && lap.distance < step.distanceM * 0.4) || (step.durationSec && lap.duration < step.durationSec * 0.4))) return false;
  }
  return work >= 2;
}

/** A side of the session that was not recorded. Only where today's reading takes a lap for a step it is not. */
function withoutSides(planned: PlannedSegment[], laps: Lap[]): SessionReading | null {
  const today = alignLaps(planned, laps);
  if (!today || isReading(planned, laps, today)) return null;
  const last = planned.length - 1, warm = planned[0].type === 'warmup', cool = planned[last].type === 'cooldown';
  const closing = planned.map((s, i) => i > 0 && isRestType(s.type) && planned[i + 1]?.type !== planned[i - 1].type);
  const found: number[][] = [];
  for (const noWarm of warm ? [true, false] : [false]) for (const noCool of cool ? [true, false] : [false]) for (const noRest of [true, false]) {
    if (!noWarm && !noCool) continue;
    const out = planned.map((_, i) => (noWarm && i === 0) || (noCool && i === last) || (noRest && closing[i]));
    if (noRest && !closing.some(Boolean)) continue;
    if (out.filter((x) => !x).length !== laps.length) continue;
    let at = 0;
    const lapFor = out.map((x) => (x ? -1 : at++));
    if (isReading(planned, laps, lapFor)) found.push(lapFor);
  }
  return found.length === 1 ? { laps, lapFor: found[0] } : null;
}

/** Least squares, by the normal equations. A column with nothing in it comes out 0. */
function solve(rows: number[][], y: number[]): number[] {
  const n = rows[0].length;
  const m = Array.from({ length: n }, (_, i) => [...Array.from({ length: n }, (_, j) => rows.reduce((t, r) => t + r[i] * r[j], i === j ? 1e-9 : 0)), rows.reduce((t, r, k) => t + r[i] * y[k], 0)]);
  for (let i = 0; i < n; i += 1) {
    const p = m.slice(i).reduce((best, _, k) => (Math.abs(m[i + k][i]) > Math.abs(m[best][i]) ? i + k : best), i);
    [m[i], m[p]] = [m[p], m[i]];
    for (let j = 0; j < n; j += 1) if (j !== i) { const f = m[j][i] / m[i][i]; for (let k = i; k <= n; k += 1) m[j][k] -= f * m[i][k]; }
  }
  return m.map((r, i) => r[n] / r[i]);
}

interface Explained { rep: number; rest: number; warmKm: number; warm: number; cool: number; /** How far the laps are from it, seconds (root mean square). */ rms: number }
const STEP_KM = 0.05, OFF_SEC = 8, OTHER_OFF_SEC = 14, REST_SLOWER = 40, REST_LEAST_M = 300, SPREAD_SEC = 15, SIDE_SLOWER = 75, TWO_PACES = 20, CLEARLY = 0.85;

/**
 * Every length of warm-up for which automatic laps come out, within `most` seconds each, of `block` run at one pace of the repeats and one of the
 * rests. Each lap is then a known share of repeat and of rest, so all of them together have to agree.
 */
function explained(block: PlannedSegment[], laps: Lap[], most: number, sides: { warm: boolean; cool: boolean }, /** Repeats at a pace of their own: only answers where the two differ. */ apart: ((n: number) => boolean) | null = null): Explained[] {
  const total = laps.reduce((t, l) => t + l.distance, 0) / 1000, blockKm = block.reduce((t, s) => t + s.distanceM!, 0) / 1000, found: Explained[] = [];
  const ends = laps.reduce<number[]>((e, l) => [...e, e[e.length - 1] + l.distance / 1000], [0]);
  for (let warmKm = 0; warmKm <= (sides.warm ? total - blockKm + 1e-9 : 0); warmKm += STEP_KM) {
    if (!sides.cool && total - blockKm - warmKm > 0.2) continue;
    // Share of each lap: repeat, rest, warm-up, cool-down, and the repeats that are apart.
    const parts: Array<[number, number, number]> = [[0, warmKm, 2]];
    let at = warmKm, nth = 0;
    for (const s of block) { parts.push([at, at + s.distanceM! / 1000, isWork(s) ? (apart?.(nth++) ? 4 : 0) : 1]); at += s.distanceM! / 1000; }
    parts.push([at, total, 3]);
    const share = laps.map((_, i) => { const r = apart ? [0, 0, 0, 0, 0] : [0, 0, 0, 0]; for (const [a, b, k] of parts) r[k] += Math.max(0, Math.min(b, ends[i + 1]) - Math.max(a, ends[i])); return r; });
    const inside = share.map((_, i) => i).filter((i) => share[i][0] + share[i][1] + (share[i][4] ?? 0) > 0.05 && laps[i].distance > 500);
    if (inside.length < 6) continue;
    const by = solve(inside.map((i) => share[i]), inside.map((i) => laps[i].duration)), [rep, rest, warmEdge, coolEdge, other] = by;
    if (apart && Math.abs(rep - other) < TWO_PACES) continue;
    const edge = (k: number, pace: number) => inside.reduce((t, i) => t + share[i][k], 0) < 0.15 || (pace >= rep + 20 && pace <= 720);
    if (rest - rep < REST_SLOWER || rest > 900 || !edge(2, warmEdge) || !edge(3, coolEdge)) continue;
    const off = inside.map((i) => Math.abs(laps[i].duration - share[i].reduce((t, x, k) => t + x * by[k], 0)) / (laps[i].distance / 1000));
    if (Math.max(...off) > most) continue;
    // A whole lap of the warm-up or the cool-down is much slower than a repeat, or there is a repeat in it.
    if (laps.some((l, i) => !inside.includes(i) && l.distance > 500 && l.duration / (l.distance / 1000) < rep + SIDE_SLOWER)) continue;
    // The sides' own time: their whole laps, and their share of the laps they are in with the set.
    const side = (k: number, pace: number) => laps.reduce((t, l, i) => t + (share[i][k] <= 0 ? 0 : inside.includes(i) ? share[i][k] * pace : (l.duration * share[i][k]) / (l.distance / 1000)), 0);
    found.push({ rep, rest, warmKm, warm: side(2, warmEdge), cool: side(3, coolEdge), rms: Math.sqrt(off.reduce((t, x) => t + x * x, 0) / off.length) });
  }
  return found;
}

/**
 * One set of repeats in metres, about a kilometre each, recorded in automatic laps of a kilometre. It is read only where the laps agree
 * with the whole set at one pace, do not agree with a set that is one repeat short, and are not told clearly better by a set at two paces
 * (in turn, or a first and a second half) or by shorter repeats. A set at two paces, a set that was cut and rests
 * under 300 m (too short to be told apart) are read as before. Of the readings that agree, the one that says the worst of the repeats.
 */
function fromAutomaticLaps(planned: PlannedSegment[], laps: Lap[]): SessionReading | null {
  const work = planned.filter(isWork), rests = planned.filter((s) => isRestType(s.type)), one = work[0];
  if (work.length < 5 || laps.length < 8 || laps.slice(0, -1).some((l) => Math.abs(l.distance - 1000) > 15) || laps[laps.length - 1].distance > 1015) return null;
  if (!one.distanceM || !one.paceMin || Math.abs(one.distanceM - 1000) > 200) return null;
  if (work.some((s) => s.distanceM !== one.distanceM || s.paceMin !== one.paceMin || s.paceMax !== one.paceMax) || rests.length < work.length - 1 || rests.some((s) => (s.distanceM ?? 0) < REST_LEAST_M)) return null;
  const from = planned[0].type === 'warmup' ? 1 : 0, to = planned.length - (planned[planned.length - 1].type === 'cooldown' ? 1 : 0);
  const block = planned.slice(from, to), sides = { warm: from > 0, cool: to < planned.length };
  if (block.some((s, i) => isSideType(s.type) || isRestType(s.type) !== (i % 2 === 1))) return null;

  const agree = explained(block, laps, OFF_SEC, sides);
  if (!agree.length || Math.max(...agree.map((a) => a.rep)) - Math.min(...agree.map((a) => a.rep)) > SPREAD_SEC) return null;
  if (explained(block.slice(0, block.length - 2), laps, OTHER_OFF_SEC, { warm: true, cool: true }).length) return null;
  const best = (list: Explained[]) => Math.min(...list.map((a) => a.rms)), half = Math.ceil(work.length / 2);
  const shorter = block.map((s) => ({ ...s, distanceM: s.distanceM! + (isWork(s) ? -0.2 : 0.2) * one.distanceM! }));
  const rival = Math.min(best(explained(block, laps, OFF_SEC, sides, (n) => n % 2 === 1)), best(explained(block, laps, OFF_SEC, sides, (n) => n >= half)), best(explained(shorter, laps, OFF_SEC, sides)));
  if (rival < best(agree) * CLEARLY) return null;
  const middle = (one.paceMin + (one.paceMax ?? one.paceMin)) / 2;
  const { rep, rest, warmKm, warm, cool } = agree.reduce((worst, a) => (Math.abs(a.rep - middle) > Math.abs(worst.rep - middle) ? a : worst));

  const total = laps.reduce((t, l) => t + l.distance, 0) / 1000, coolKm = total - block.reduce((t, s) => t + s.distanceM!, 0) / 1000 - warmKm;
  const lap = (kilometres: number, seconds: number): Lap => ({ distance: kilometres * 1000, duration: seconds, averagePace: Math.round(seconds / kilometres) });
  const out: Lap[] = [], lapFor = planned.map((s, i) => {
    if ((i < from && warmKm < 0.1) || (i >= to && coolKm < 0.1)) return -1;
    const kilometres = s.distanceM! / 1000;
    out.push(i < from ? lap(warmKm, warm) : i >= to ? lap(coolKm, cool) : lap(kilometres, kilometres * (isWork(s) ? rep : rest)));
    return out.length - 1;
  });
  return { laps: out, lapFor, rebuilt: true };
}

export function readSession(planned: PlannedSegment[], laps: Lap[]): SessionReading | null {
  if (planned.length < 3 || laps.length < 3) return null;
  return withoutSides(planned, laps) ?? fromAutomaticLaps(planned, laps);
}

/** The work of a session, in metres: what was asked, what was run, and its pace. */
export interface WorkRan { plannedM: number; ranM: number; pace: number }

/**
 * The work of a session whose warm-up or cool-down was not recorded. The app lowers the score of a run that is short, by the main block when
 * it is sent and else by the whole run: with none sent, the kilometres that were not recorded took the score down a second time. Else null.
 */
export function workRan(planned: PlannedSegment[], read: SessionReading | null): WorkRan | null {
  if (!read || !planned.some((s, i) => read.lapFor[i] < 0 && isSideType(s.type))) return null;
  let plannedM = 0, ranM = 0, sec = 0;
  for (const [i, step] of planned.entries()) {
    if (!isWork(step)) continue;
    const lap = read.laps[read.lapFor[i]];
    if (!lap || !(lap.distance > 0) || !(lap.duration > 0)) return null;
    // A step in minutes: the metres it is at the pace it was run.
    plannedM += step.distanceM || ((step.durationSec ?? lap.duration) / lap.duration) * lap.distance;
    ranM += lap.distance; sec += lap.duration;
  }
  return ranM > 0 ? { plannedM: Math.round(plannedM), ranM: Math.round(ranM), pace: Math.round(sec / (ranM / 1000)) } : null;
}

/** The run page's answer with that block in it, and the pace of the work where the pace of the whole run stood. Where a stretch is named already, as it is. */
export function withWorkRan(verdict: ExecutionVerdict, work: WorkRan | null): ExecutionVerdict {
  if (!work || verdict.paceScope || verdict.score == null) return verdict;
  return {
    ...verdict,
    paceScope: { label: '', fromM: null, toM: null, plannedLengthM: work.plannedM, ranLengthM: work.ranM, truncated: false, resolutionM: null, source: 'laps' },
    metrics: verdict.metrics.map((m) => (m.key === 'pace' ? { ...m, actual: work.pace } : m)),
  };
}
