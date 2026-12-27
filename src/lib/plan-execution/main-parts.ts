import type { createServerClient } from '@/lib/supabase/server';
import type { BlockReport } from '@/lib/academy/execution';
import { dominantWatchStep, type WatchStepReport } from '@/lib/academy/watch-steps';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { MAIN_PARTS_FROM } from './grade-dates';

/**
 * Row 115 (board Tmy34lgfy): "10 km, then 5 km more" was scored on the 10 alone, the longest part. With this the pace
 * of every main part counts, each by its length. The pace row still names the longest one. Off, or before the first day:
 * as before.
 */
export interface MainPart { label: string; lengthM: number; plannedMin: number; plannedMax: number; actual: number }

/** The first day it is for, or null: off, or the switch could not be read. */
export async function mainPartsSince(db: ReturnType<typeof createServerClient>): Promise<string | null> {
  if (!MAIN_PARTS_FROM) return null;
  try {
    return resolveClubScope('athlete_score_all_main_parts', (await enablementRows('athlete_score_all_main_parts', db)) ?? []) ? MAIN_PARTS_FROM : null;
  } catch { return null; }
}

const NOT_MAIN = new Set(['warmup', 'cooldown', 'rest', 'recovery']);

/**
 * The main parts the pace was read for, from the same account the longest one is taken from (dominant-pace.ts), or null
 * where there is one or none. A part cut short is left out, as the longest one is: the distance says that already.
 */
export function mainPartsOf(watched: WatchStepReport | null, blocks: BlockReport | null): MainPart[] | null {
  const parts: MainPart[] = watched && dominantWatchStep(watched)
    ? watched.steps.flatMap((s) => (s.graded && s.status !== 'unknown' && !s.truncated && !NOT_MAIN.has(s.type) && s.actualPace != null && s.plannedPaceMin != null && s.plannedPaceMax != null
      ? [{ label: s.label, lengthM: s.actualDistanceM, plannedMin: s.plannedPaceMin, plannedMax: s.plannedPaceMax, actual: s.actualPace }] : []))
    : (blocks?.blocks ?? []).flatMap((b) => (b.status !== 'unknown' && !b.truncated && !NOT_MAIN.has(b.type) && b.actualPace != null
      ? [{ label: b.label, lengthM: b.plannedLengthM, plannedMin: b.plannedPaceMin, plannedMax: b.plannedPaceMax, actual: b.actualPace }] : []));
  const real = parts.filter((p) => p.lengthM > 0);
  return real.length > 1 ? real : null;
}
