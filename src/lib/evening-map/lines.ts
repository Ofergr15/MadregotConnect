/**
 * What may be drawn of a run on the pack's evening map (switch `native_pack_evening_map`). Pure.
 *
 * The rule is `route_area_cut`'s own (lib/privacy): the same places, the same moved circle, the same cutter. On top of it:
 *  - The hole is worked out from that circle alone, never from the place itself. The run's own page already shows the circle, so the
 *    two maps together say no more than the page does.
 *  - The circle's middle is rounded to a square of 200 m, and the hole is 800 m around the square. It covers the whole circle and the
 *    200 m that the page takes off each end.
 *  - A runner's own square comes first; without one, a square that somebody else has nearby. The squares are kept.
 */
import { PACK_MIN_MEMBERS } from '@/lib/club/pack-week';
import { cutHiddenAreas, type Circle } from '@/lib/privacy/area-cut';
import { haversineM, isPlace, type LatLng } from '@/lib/privacy/route-ends';

/** The club's rule for a pack's numbers: under this many people, nothing. */
export const EVENING_MIN = PACK_MIN_MEMBERS;
export const CELL_M = 200;
/** How far a circle's middle may be from a square somebody else has. More than half a new square's diagonal (141 m). */
export const REACH_M = 240;
/** From the runner's own square: further, so that a wandering first fix does not make a second hole. */
export const OWN_REACH_M = 300;
/** A start is at most 100 (grouping) + 200 (AREA_SHIFT_M) + OWN_REACH_M from the square's middle: 200 m or more inside. */
export const HOLE_R_M = 800;
/** Two circles of one place are never further apart (2 x AREA_SHIFT_M, and a wandering fix). */
export const ONE_PLACE_M = 450;
/** A longer step in a recording is a hole in it: both its sides are treated as an end. */
export const GAP_M = 200;
export const STEP_M = 50;
/** A shorter evening stays a name: its line would make every other line as short (capLines). */
export const MIN_LINE_KM = 3;
const MIN_PIECE_M = 100;
const M_PER_DEG = 111_320;

export type Pair = [lat: number, lng: number];

export interface Square { row: number; col: number; since: string }
export const squareKey = (s: { row: number; col: number }) => `${s.row}:${s.col}`;

export const rowOf = (lat: number) => Math.floor((lat * M_PER_DEG) / CELL_M);
const lngScale = (row: number) => M_PER_DEG * Math.cos(((((row + 0.5) * CELL_M) / M_PER_DEG) * Math.PI) / 180);
export function squareOf(p: LatLng): { row: number; col: number } {
  const row = rowOf(p.lat);
  return { row, col: Math.floor((p.lng * lngScale(row)) / CELL_M) };
}
export const middleOf = (s: { row: number; col: number }): LatLng => ({
  lat: ((s.row + 0.5) * CELL_M) / M_PER_DEG, lng: ((s.col + 0.5) * CELL_M) / lngScale(s.row),
});
export const holeOf = (s: { row: number; col: number }): Circle => ({ ...middleOf(s), r: HOLE_R_M });

/** Rows of squares whose middle can be within reach of this circle's middle. */
export const rowsNear = (p: LatLng): number[] => {
  const n = Math.ceil(OWN_REACH_M / CELL_M) + 1;
  return Array.from({ length: 2 * n + 1 }, (_, i) => rowOf(p.lat) - n + i);
};

/** The square for one circle: the runner's own, else the oldest that anybody has, else a new one. `all` is oldest first and gets the new one. */
export function pickSquare(circle: LatLng, own: ReadonlySet<string>, all: Square[], now: string): Square {
  const within = (m: number) => (s: Square) => haversineM(middleOf(s), circle) <= m;
  const known = all.filter((s) => own.has(squareKey(s))).find(within(OWN_REACH_M)) ?? all.find(within(REACH_M));
  if (known) return known;
  const made = { ...squareOf(circle), since: now };
  all.push(made);
  return made;
}

/** The recording without lost fixes, in parts where it has no hole, and the places on both sides of each hole. */
export function partsOf(stored: unknown): { points: LatLng[]; parts: LatLng[][]; stops: LatLng[] } {
  const points = (Array.isArray(stored) ? stored : [])
    .map((p) => ({ lat: Number((p as LatLng | null)?.lat ?? NaN), lng: Number((p as LatLng | null)?.lng ?? NaN) })).filter(isPlace);
  const parts: LatLng[][] = [];
  const stops: LatLng[] = [];
  points.forEach((p, i) => {
    const before = points[i - 1];
    if (before && haversineM(before, p) <= GAP_M) { parts[parts.length - 1].push(p); return; }
    if (before) stops.push(before, p);
    parts.push([p]);
  });
  return { points, parts, stops };
}

/** Can the hole of this circle touch the line at all? */
export const nearLine = (points: LatLng[], circle: LatLng): boolean =>
  points.some((p) => haversineM(p, circle) <= HOLE_R_M + OWN_REACH_M + GAP_M);

/**
 * The parts without the holes, as they are kept and sent: a point every 50 m, four digits (about 10 m), southern end first. The first and last
 * 200 m are NOT taken off as well: a line that stops short of the hole's edge would say how near the edge the start is.
 */
export function drawn(parts: LatLng[][], holes: Circle[]): Pair[][] {
  return parts.flatMap((part) => cutHiddenAreas(part, holes)).map(even).filter((l) => lengthOf(l) >= MIN_PIECE_M);
}

const round = (p: LatLng): Pair => [Math.round(p.lat * 1e4) / 1e4, Math.round(p.lng * 1e4) / 1e4];
/** By place only: south to north, then west to east. */
const byPlace = (a: Pair, b: Pair) => a[0] - b[0] || a[1] - b[1];

function even(piece: LatLng[]): Pair[] {
  const line = byPlace(round(piece[0]), round(piece[piece.length - 1])) <= 0 ? piece : [...piece].reverse();
  const out: Pair[] = [round(line[0])];
  let toNext = STEP_M;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const len = haversineM(a, b);
    let at = toNext;
    for (; at <= len; at += STEP_M) out.push(round({ lat: a.lat + ((b.lat - a.lat) * at) / len, lng: a.lng + ((b.lng - a.lng) * at) / len }));
    toNext = at - len;
  }
  return out;
}

/** Every step is 50 m along the run. */
export const lengthOf = (l: Pair[]) => (l.length - 1) * STEP_M;

/** At most `m` metres of one person's lines, the longest first. So that no line is too long for the shortest number beside a name. */
export function capLines(lines: Pair[][], m: number): Pair[][] {
  let left = m;
  const out: Pair[][] = [];
  for (const l of [...lines].sort((a, b) => b.length - a.length || byPlace(a[0], b[0]))) {
    const part = l.slice(0, Math.floor(left / STEP_M) + 1);
    if (lengthOf(part) < MIN_PIECE_M) break;
    out.push(part);
    left -= lengthOf(part);
  }
  return out;
}

/** One list, by place: nothing in the order says whose line it is or when it was added. */
export const mixed = (lines: Pair[][]): Pair[][] =>
  [...lines].sort((a, b) => byPlace(a[0], b[0]) || a.length - b.length || (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
