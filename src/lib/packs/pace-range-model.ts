/** The stored form of a pack's range (./pace-range.ts). Without the database, so that the deletion of a person can read it. */
export const RANGE_KEY = 'pack_pace_range';
export const RANGE_LIMITS = { steady: { min: 5, max: 20 }, repeats: { min: 2, max: 8 } } as const;
/** In force until somebody sets one. */
export const RANGE_DEFAULT = { steady: 10, repeats: 3 } as const;

export interface Range { steady: number; repeats: number }
/** `from`: the first day it counts for. `by`: who saved it, null when they are gone. */
export interface RangeEntry extends Range { from: string; by: string | null; at: string }

const within = (v: unknown, { min, max }: { min: number; max: number }): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
export const isRange = (v: unknown): v is Range =>
  !!v && typeof v === 'object' && within((v as Range).steady, RANGE_LIMITS.steady) && within((v as Range).repeats, RANGE_LIMITS.repeats);
export const isRangeList = (v: unknown): v is RangeEntry[] =>
  Array.isArray(v) && v.every((e) => isRange(e) && /^\d{4}-\d\d-\d\d$/.test((e as RangeEntry).from) && typeof (e as RangeEntry).at === 'string');

/** The stored list without this person's id, or with `to` in its place. Null = it is not in there, or the list is not readable. */
export function rangeWithout(value: string | null, id: string, to: string | null = null): string | null {
  let list: unknown;
  try { list = JSON.parse(value ?? ''); } catch { return null; }
  if (!isRangeList(list) || !list.some((e) => e.by === id)) return null;
  return JSON.stringify(list.map((e) => (e.by === id ? { ...e, by: to } : e)));
}
