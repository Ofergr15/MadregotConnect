/**
 * Club plan-week tools (TP-VS-MADREGOT §2 rank 9 + B3, F-12 "TP #8"): copy last week's club
 * week forward, and insert a library workout into a day of a club week. Pure, no I/O — the
 * routes under /api/coach/club-week read and gate, the builder (and these) shape.
 *
 * A stored club week (`weekly_plans.parsed_workouts`, athlete_id null) is one of two shapes
 * (lib/workouts/library.ts `planWorkouts`):
 *   - flat     `{ workouts: ParsedWorkout[] }` — one plan for every pack;
 *   - grouped  `{ group1: { workouts }, group2: { workouts }, group3: { workouts } }` — a lane per pack.
 * Both are kept as they are: a copy of a grouped week is grouped, a flat one flat.
 */

import type { ParsedWorkout } from '@/lib/ai/types';

export type Pack = 1 | 2 | 3;
export const PACKS: readonly Pack[] = [1, 2, 3];

/**
 * Keys that belong to ONE week's copy of a workout, not to the workout: the matcher's key
 * (rebuilt by normalizeParsedWorkouts from the day and its parts), the original key of a
 * moved session, the part numbering, clipboard artifacts, the parser's fix log, the day
 * session it was linked to, and a one-week pace nudge. A copied or inserted workout drops
 * them so the save re-stamps them for the new week (lib/plans/normalize-plan.ts).
 */
export const WEEK_ONLY_KEYS = [
  'workoutKey', 'originalKey', 'partIndex', 'partCount', 'clipboardImageUrl', 'clipboardText',
  'autoFixes', 'paceAdjust', 'daySession',
] as const;

export function freshWorkout<W extends Partial<ParsedWorkout>>(w: W, dayOfWeek?: number): W {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(w as Record<string, unknown>)) {
    if ((WEEK_ONLY_KEYS as readonly string[]).includes(k) || v === undefined) continue;
    out[k] = v;
  }
  if (dayOfWeek !== undefined) out.dayOfWeek = dayOfWeek;
  return out as W;
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const workoutsOf = (v: unknown): ParsedWorkout[] | null =>
  (isObj(v) && Array.isArray(v.workouts) ? (v.workouts as ParsedWorkout[]) : null);

export function isFlatWeek(parsed: unknown): boolean {
  return !!workoutsOf(parsed);
}

export function isClubWeek(parsed: unknown): boolean {
  if (workoutsOf(parsed)) return true;
  return isObj(parsed) && PACKS.some((g) => !!workoutsOf(parsed[`group${g}`]));
}

/** Map every workout list of a week (flat or grouped), keeping every other key. */
function mapWeek(parsed: unknown, fn: (workouts: ParsedWorkout[], pack: Pack | null) => ParsedWorkout[]): Raw {
  if (!isObj(parsed)) return { workouts: fn([], null) };
  const flat = workoutsOf(parsed);
  if (flat) return { ...parsed, workouts: fn(flat, null) };
  const out: Raw = { ...parsed };
  for (const g of PACKS) {
    const key = `group${g}`;
    const list = workoutsOf(parsed[key]);
    if (list) out[key] = { ...(parsed[key] as Raw), workouts: fn(list, g) };
  }
  return out;
}

/**
 * The club's week, copied to be next week's draft: the same days, the same workouts, every
 * week-only key dropped (WEEK_ONLY_KEYS). The input is never mutated.
 */
export function copyClubWeek(parsed: unknown): Raw {
  return mapWeek(parsed, (workouts) => workouts.map((w) => freshWorkout(w)));
}

export function countWorkouts(parsed: unknown): number {
  let n = 0;
  mapWeek(parsed, (ws) => { n += ws.length; return ws; });
  return n;
}

export type InsertMode = 'add' | 'replace';

export interface InsertInput {
  dayOfWeek: number;
  /**
   * What goes in, per pack. On a grouped week, `1`/`2`/`3` go to their pack and a pack with
   * no entry is left alone; `all` goes to every pack that has no entry of its own. On a flat
   * week only `all` is used.
   */
  workouts: Partial<Record<Pack | 'all', ParsedWorkout>>;
  mode: InsertMode;
}

export interface InsertResult {
  parsed: Raw;
  /** Where something went in: pack numbers, or null for a flat week. */
  inserted: Array<Pack | null>;
}

/**
 * A workout into one day of a club week. `add` puts it after that day's sessions (a second
 * part — normalize numbers it); `replace` takes that day's sessions out first. Pure; the input
 * is never mutated. Day order is kept: the list is re-sorted by day, stable inside a day.
 */
export function insertIntoWeek(parsed: unknown, input: InsertInput): InsertResult {
  const inserted: Array<Pack | null> = [];
  const day = input.dayOfWeek;
  const next = mapWeek(isClubWeek(parsed) ? parsed : { workouts: [] }, (list, pack) => {
    const w = pack == null ? input.workouts.all : (input.workouts[pack] ?? input.workouts.all);
    if (!w) return list;
    inserted.push(pack);
    const kept = input.mode === 'replace' ? list.filter((x) => x.dayOfWeek !== day) : list;
    const withNew = [...kept, freshWorkout(w, day)];
    return withNew
      .map((x, i) => ({ x, i }))
      .sort((a, b) => (a.x.dayOfWeek - b.x.dayOfWeek) || (a.i - b.i))
      .map(({ x }) => x);
  });
  return { parsed: next, inserted };
}

/** A week start that is a plan week (Sunday) — the only key a club week is stored under. */
export function isSunday(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
}
