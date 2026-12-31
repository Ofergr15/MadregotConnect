import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { keptCopies, type TwinCandidate } from '@/lib/academy/twins';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { activityLocalDateStr } from '@/lib/utils';

type SupabaseServer = ReturnType<typeof createServerClient>;

export interface RunMatch {
  workoutKey: string;
  groupNumber: number | null;
  /** The pack the runner said they ran with (migration 221), else null. */
  ranLane: 1 | 2 | 3 | null;
  /** The lane a surface already graded this run on (migration 227), else null. */
  resolvedLane: 1 | 2 | 3 | null;
  laneSource: string | null;
}

const asLane = (v: unknown): 1 | 2 | 3 | null => (v === 1 || v === 2 || v === 3 ? v : null);

// Newest shape first; each older one is the fallback while its migration is unpasted.
const SHAPES = [
  'workout_key, group_number, ran_lane, resolved_lane, lane_source',
  'workout_key, group_number, ran_lane',
  'workout_key, group_number',
];
const missingAny = (error: unknown) =>
  ['resolved_lane', 'lane_source', 'ran_lane'].some((c) => isMissingColumn(error as never, c));

type Row = { activity_id?: string; workout_key: string; group_number: number | null; ran_lane?: number | null; resolved_lane?: number | null; lane_source?: string | null };
const toMatch = (row: Row): RunMatch => ({
  workoutKey: row.workout_key,
  groupNumber: row.group_number ?? null,
  ranLane: asLane(row.ran_lane),
  resolvedLane: asLane(row.resolved_lane),
  laneSource: row.lane_source ?? null,
});

/**
 * The stored plan match for one run, or null when there is none (or the table isn't
 * there). Falls back to the pre-227 / pre-221 shapes when those aren't pasted in yet.
 * Throws when it could not be read: that is not "no match", and the run would be graded by another workout.
 */
export async function readRunMatch(supabase: SupabaseServer, activityId: string): Promise<RunMatch | null> {
  for (const cols of SHAPES) {
    const res = await supabase.from('activity_plan_matches').select(cols).eq('activity_id', activityId).maybeSingle();
    if (res.error && missingAny(res.error)) continue;
    if (res.error && !isMissingTable(res.error)) throw res.error;
    if (res.error || !res.data) return null;
    return toMatch(res.data as unknown as Row);
  }
  return null;
}

/** How many ids go in one address: an academy's week is hundreds of runs, and the list is part of the request's line. */
const IDS_AT_ONCE = 100;

/** Batch form for the feed: activity id → match. Same fallback, and throws the same: one part that was not read, and there is no answer. */
export async function readRunMatches(supabase: SupabaseServer, activityIds: string[]): Promise<Map<string, RunMatch>> {
  const out = new Map<string, RunMatch>();
  if (!activityIds.length) return out;
  for (const cols of SHAPES) {
    const parts = Array.from({ length: Math.ceil(activityIds.length / IDS_AT_ONCE) }, (_, i) => activityIds.slice(i * IDS_AT_ONCE, (i + 1) * IDS_AT_ONCE));
    const all = await Promise.all(parts.map(async (ids) => supabase.from('activity_plan_matches').select(`activity_id, ${cols}`).in('activity_id', ids)));
    const errors = all.map((res) => res.error).filter(Boolean);
    const failed = errors.find((error) => !missingAny(error) && !isMissingTable(error as never));
    if (failed) throw failed;
    if (errors.some(missingAny)) continue;
    if (errors.length) return out;
    for (const res of all) for (const row of (res.data || []) as unknown as Row[]) out.set(row.activity_id!, toMatch(row));
    return out;
  }
  return out;
}

/**
 * A run saved twice, and the match is on the copy the grids drop (academy/twins.ts): there it counts for the recording that
 * is kept, so it does here too. For runs from this day on: a grade somebody already saw on an older run stays as it was.
 */
export const COPY_MATCH_FROM = '2026-12-27';

/** `start_time`: only its day is read. */
export interface RunOfDay { id: string; athlete_id: string; start_time: string }

/** Everything these runners recorded from the first of these days to the last, to look for copies in. Throws when it could not be read. */
export async function recordingsAround(supabase: SupabaseServer, runs: RunOfDay[]): Promise<TwinCandidate[]> {
  if (!runs.length) return [];
  const days = runs.map((r) => activityLocalDateStr(r.start_time)).sort();
  // Two recordings of one run may start on both sides of midnight.
  const edge = (day: string, clock: string, ms: number) => new Date(Date.parse(`${day}T${clock}Z`) + ms).toISOString();
  const quarter = 15 * 60_000;
  return fetchAllRows<TwinCandidate>((from, to) => supabase.from('athlete_activities')
    .select('id, athlete_id, start_time, distance, duration, source').or(RUNS_ONLY_OR)
    .in('athlete_id', [...new Set(runs.map((r) => r.athlete_id))])
    .gte('start_time', edge(days[0], '00:00:00', -quarter)).lte('start_time', edge(days[days.length - 1], '23:59:59', quarter))
    .order('id').range(from, to).returns<TwinCandidate[]>());
}

/**
 * The dropped copies of each of these runs, for the runs that are the kept recording. One read for all of them, and none
 * when they are all from before the first day. Not read: none, and the runs are graded alone, as before (`orThrow`: it throws,
 * for a run under `score_one_truth`: graded alone it would have another score).
 */
export async function droppedCopiesOf(supabase: SupabaseServer, runs: RunOfDay[], opts: { orThrow?: boolean } = {}): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const asked = runs.filter((r) => activityLocalDateStr(r.start_time) >= COPY_MATCH_FROM);
  if (!asked.length) return out;
  try {
    const rows = await recordingsAround(supabase, asked);
    const ids = new Set(asked.map((r) => r.id));
    for (const [copy, kept] of keptCopies(rows)) if (ids.has(kept)) out.set(kept, [...(out.get(kept) ?? []), copy]);
    return out;
  } catch (err) { if (opts.orThrow) throw err; return new Map(); }
}

/** The match each of these runs has through its dropped copy. Ask only for runs with no match of their own: that one stands. */
export async function readCopyMatches(supabase: SupabaseServer, runs: RunOfDay[], opts: { orThrow?: boolean } = {}): Promise<Map<string, RunMatch>> {
  const out = new Map<string, RunMatch>();
  const copies = await droppedCopiesOf(supabase, runs, opts);
  // Not read: none, and the runs are graded alone, as before (`orThrow`: it throws).
  const matches = await readRunMatches(supabase, [...copies.values()].flat()).catch((err) => { if (opts.orThrow) throw err; return new Map<string, RunMatch>(); });
  for (const [kept, ids] of copies) {
    const id = ids.find((x) => matches.has(x));
    if (id) out.set(kept, matches.get(id)!);
  }
  return out;
}

/**
 * Save the lane a run was graded on (227) when it differs from what is stored, so the
 * next surface reads it instead of resolving again. Best-effort: a missing column or
 * a run with no match row writes nothing and changes no answer.
 */
export async function saveResolvedLane(
  supabase: SupabaseServer,
  activityId: string,
  resolved: { lane: number; source: string },
  stored: Pick<RunMatch, 'resolvedLane' | 'laneSource'> | null | undefined,
): Promise<void> {
  if (!stored) return; // no match row to write onto
  if (stored.resolvedLane === resolved.lane && stored.laneSource === resolved.source) return;
  const write = async () => {
    try {
      await supabase.from('activity_plan_matches')
        .update({ resolved_lane: resolved.lane, lane_source: resolved.source })
        .eq('activity_id', activityId);
    } catch { /* best effort */ }
  };
  // After the answer went out: the feed and the run page don't wait for a write that changes nothing in them.
  try { after(write); } catch { await write(); } // outside a request there is no "after"
}

/** Of these runs, the copies the grids drop, each with the recording that is kept, when both began on one day. Not read: none (`orThrow`: it throws). */
export async function keptRecordings(supabase: SupabaseServer, runs: RunOfDay[], opts: { orThrow?: boolean } = {}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const rows = await recordingsAround(supabase, runs), day = new Map(rows.map((r) => [r.id, activityLocalDateStr(r.start_time)])), ids = new Set(runs.map((r) => r.id));
    for (const [copy, kept] of keptCopies(rows)) if (ids.has(copy) && day.get(copy) === day.get(kept)) out.set(copy, kept);
    return out;
  } catch (err) { if (opts.orThrow) throw err; return new Map(); }
}
