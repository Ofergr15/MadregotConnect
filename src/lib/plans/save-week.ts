import type { createServerClient } from '@/lib/supabase/server';
import { revalidateWeeklyPlans } from '@/lib/plans/cache';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { carryMark } from '@/lib/plans/carry-mark';
import { keysMayMove } from '@/lib/plans/keep-keys';
import { isManualPlan } from '@/lib/plans/scope-server';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { COACH_ID } from '@/lib/constants';
import { keptKeys, recordLegacyPlanWrite, stableJson } from '@/lib/plan-builder/server';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { saveWorkoutsToLibrary } from '@/lib/workouts/library';
import { CLUB, changedSince, holdWeeks, inWeekTurn, storedWeekVersion, type ChangedWeek } from '@/lib/plans/week-guard';

type Db = ReturnType<typeof createServerClient>;

export interface MadeFrom { id: string; status: string | null; parsed_workouts: unknown }

export interface SaveWeekInput {
  weekStart: string;
  parsed: unknown;
  status: string;
  /** A trainee's personal week; omit / null for the club's week. */
  athleteId?: string | null;
  /** undefined = keep the row's own (an update); null / text = write it. */
  originalInput?: string | null;
  by: string | null;
  /** recordLegacyPlanWrite's kind ('pwa', 'week_suggestion', …). */
  kind: string;
  /** The club's week, by a caller that saw none: one that was sent meanwhile is not written over, it comes back as `sent`. */
  refuseSent?: boolean;
  /**
   * With `refuseSent`: the club's row that `parsed` was made from, as it was read (null = there was none). Written only over that very
   * week: changed, sent or gone since, nothing is written and it comes back as `sent`, with `changed` unless it was sent. Two rows for the week are an error, as before.
   */
  madeFrom?: MadeFrom | null;
  /** A trainee's week that is up keeps its status when the save says 'draft': it is not hidden while the watches are sent. */
  keepSent?: boolean;
  /** The caller already holds this trainee's week (week-guard.ts). */
  weekHeld?: boolean;
}

/**
 * The coach's save of one `weekly_plans` row — extracted from POST /api/plans so every door that
 * writes a week the way a coach save does takes the same steps, in the same order:
 *   1. normalize (matcher hints: workoutKey / expectedDistanceM / partIndex),
 *   2. check-then-update the week's row, else insert (no DB uniqueness on the week — see the route),
 *   3. revalidate the 300s plan cache,
 *   4. record a plan-builder version for a sent status (Option C),
 *   5. every workout into the workout library (T122, flag workout_library; best effort).
 * Returns the row and whether it already existed; on a write error nothing after step 2 runs.
 */
export async function saveWeekPlanRow(supabase: Db, input: SaveWeekInput): Promise<{ data: Record<string, unknown> | null; error: unknown; existed: boolean; sent?: Record<string, unknown>; /** Beside `sent`: it wasn't sent, only not the week `madeFrom` any more. */ changed?: boolean; /** A version timed for later was cancelled by this save. */ timedCancelled?: boolean }> {
  const insertRow: Record<string, unknown> = {
    coach_id: COACH_ID,
    week_start_date: input.weekStart,
    parsed_workouts: normalizeParsedWorkouts(input.parsed as never),
    status: input.status,
  };
  // undefined = leave the row's original_input as it is (the approve of a suggestion into a week the
  // coach already started); POST /api/plans always passes one.
  if (input.originalInput !== undefined) insertRow.original_input = input.originalInput || null;
  // Only include athlete_id when targeting an individual athlete, so group-plan
  // saves keep working on DBs where the column hasn't been migrated yet.
  if (input.athleteId) insertRow.athlete_id = input.athleteId;

  // A trainee's row is written in its turn: never between another save's check and its write.
  // The club's too: an approve looks at the week and writes it, and a coach's save does not come between.
  const { data, error, existed, sent, changed } = !input.weekHeld
    ? await inWeekTurn(supabase, input.athleteId || CLUB, input.weekStart, () => writeRow(supabase, input, insertRow))
    : await writeRow(supabase, input, insertRow);
  if (error || sent) return { data: null, error, existed, sent, changed };

  revalidateWeeklyPlans();
  const planId = String((data as { id?: string } | null)?.id);
  const timedCancelled = await recordLegacyPlanWrite(supabase, {
    weekStart: String(input.weekStart), athleteId: input.athleteId ? String(input.athleteId) : null,
    parsed: insertRow.parsed_workouts, status: (data as { status?: string } | null)?.status ?? input.status, planId, by: input.by, kind: input.kind,
  });
  await saveWorkoutsToLibrary(supabase, {
    planId: (data as { id?: string } | null)?.id, parsed: insertRow.parsed_workouts, by: input.by, personal: !!input.athleteId,
  });
  return { data: data as Record<string, unknown>, error: null, existed, timedCancelled };
}

/** `parsed` with the keys of the row it is saved over. */
const withKeys = async (supabase: Db, week: string, athleteId: string | null | undefined, row: { id: string; parsed_workouts?: unknown }, parsed: unknown): Promise<unknown> =>
  (!keysMayMove([row.parsed_workouts], parsed) ? parsed : keptKeys(supabase, week, athleteId || null, parsed, undefined, { id: row.id, parsed: row.parsed_workouts }));

async function writeRow(supabase: Db, input: SaveWeekInput, insertRow: Record<string, unknown>): Promise<{ data: unknown; error: unknown; existed: boolean; sent?: Record<string, unknown>; changed?: boolean }> {
  const { data: existing, error: existingError } = await (input.athleteId ? academyRow(supabase, input.weekStart, input.athleteId) : supabase
    .from('weekly_plans')
    .select(input.refuseSent ? 'id, coach_id, athlete_id, week_start_date, status, created_at, parsed_workouts' : 'id, parsed_workouts')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', input.weekStart)
    .is('athlete_id', null)
    .maybeSingle());
  // Without it there is no saying which row is the trainee's: a second one would hide the first.
  // Nor whether the club's was sent, for a caller that asked.
  if (existingError && (input.athleteId || input.refuseSent)) return { data: null, error: existingError, existed: false };
  if (existing && input.refuseSent) {
    const week = existing as unknown as { id: string; status: string };
    const { given, unread } = await splitGivenPlans(supabase, [week]);
    if (unread.length) return { data: null, error: new Error('whether the week was sent could not be read'), existed: true };
    if (given.length) return { data: null, error: null, existed: true, sent: week };
  }

  // A workout that is saved keeps its key, whatever numbers came (keep-keys.ts).
  const kept = existing ? await withKeys(supabase, input.weekStart, input.athleteId, existing as unknown as { id: string; parsed_workouts?: unknown }, input.parsed) : input.parsed;
  if (kept !== input.parsed) insertRow.parsed_workouts = normalizeParsedWorkouts(kept as never);
  insertRow.parsed_workouts = carryMark((existing as { parsed_workouts?: unknown } | null)?.parsed_workouts, insertRow.parsed_workouts);
  if (input.athleteId) insertRow.parsed_workouts = await (await import('@/lib/academy/typed-paces')).withTypedPaces(supabase, input.athleteId, input.weekStart, insertRow.parsed_workouts, async () => [(existing as { parsed_workouts?: unknown } | null)?.parsed_workouts]);
  const up = !!input.athleteId && !!input.keepSent && input.status === 'draft'
    && (PLAN_STATUSES as readonly string[]).includes(String((existing as { status?: unknown } | null)?.status));
  const { status, ...words } = insertRow;
  if (input.madeFrom !== undefined && (input.madeFrom || existing)) return overThatWeek(supabase, input.madeFrom, existing as MadeFrom | null, insertRow);
  const { data, error } = !existingError && existing
    ? await supabase.from('weekly_plans').update(up ? words : { ...words, status }).eq('id', (existing as { id: string }).id).select().single()
    : await supabase.from('weekly_plans').insert(insertRow).select().single();
  return { data, error, existed: !!existing };
}

/** Writes over the week `from` only while it is still that week. Looked at last thing before the write, and the write itself asks for its status. */
async function overThatWeek(supabase: Db, from: MadeFrom | null, existing: MadeFrom | null, row: Record<string, unknown>): Promise<{ data: unknown; error: unknown; existed: boolean; sent?: Record<string, unknown>; changed?: boolean }> {
  const stays = (now: unknown, changed: boolean) => ({ data: null, error: null, existed: true, sent: (now ?? existing ?? from) as Record<string, unknown>, changed });
  if (!from || !existing) return stays(existing, true);
  const { data: now, error } = await supabase.from('weekly_plans').select('id, status, parsed_workouts').eq('id', from.id).maybeSingle();
  if (error) return { data: null, error, existed: true };
  const week = now as MadeFrom | null;
  if (week && week.status !== from.status) return stays(week, false);
  if (!week || stableJson(week.parsed_workouts) !== stableJson(from.parsed_workouts)) return stays(week, true);
  const put = await supabase.from('weekly_plans').update(row).eq('id', from.id).eq('status', from.status as never).select().maybeSingle();
  return put.error || put.data ? { data: put.data, error: put.error, existed: true } : stays(null, false);
}

export interface TraineeWeek { athleteId: string; parsed: unknown; /** What GET gave with it ('' = no week). Absent = not checked. */ weekVersion?: string }
export type TraineeWeeksSaved =
  | { status: 'busy' }
  | { status: 'changed'; changed: ChangedWeek[] }
  | { status: 'saved'; rows: Array<{ athleteId: string; data: (Record<string, unknown> & { weekVersion: string }) | null; error: unknown }> };

/** So many rows are written side by side. */
const AT_ONCE = 6;

/**
 * The same week for one trainee or more, each with their own copy: all of them are checked before the first is
 * written, so a day that somebody else changed stops the save for everybody. Throws when a week could not be read.
 */
export async function saveTraineeWeeks(supabase: Db, o: Omit<SaveWeekInput, 'parsed' | 'athleteId' | 'weekHeld'>, weeks: TraineeWeek[]): Promise<TraineeWeeksSaved> {
  const out = await holdWeeks(supabase, weeks.map((w) => w.athleteId), o.weekStart, async (): Promise<TraineeWeeksSaved> => {
    const checks = await Promise.all(weeks.map(async (w) => {
      if (w.weekVersion === undefined) return null;
      const { data, error } = await academyRow(supabase, o.weekStart, w.athleteId);
      if (error) throw error;
      return changedSince(w.athleteId, w.weekVersion, data?.parsed_workouts, carryMark(data?.parsed_workouts, normalizeParsedWorkouts((data ? await withKeys(supabase, o.weekStart, w.athleteId, data, w.parsed) : w.parsed) as never)));
    }));
    const changed = checks.filter((c): c is ChangedWeek => !!c);
    if (changed.length) return { status: 'changed', changed };
    const rows: Extract<TraineeWeeksSaved, { status: 'saved' }>['rows'] = [];
    for (let i = 0; i < weeks.length; i += AT_ONCE) {
      rows.push(...await Promise.all(weeks.slice(i, i + AT_ONCE).map(async (w) => {
        const { data, error } = await saveWeekPlanRow(supabase, { ...o, parsed: w.parsed, athleteId: w.athleteId, weekHeld: true })
          .catch((e: unknown) => ({ data: null, error: e ?? 'save failed' }));
        return { athleteId: w.athleteId, data: data && { ...data, weekVersion: storedWeekVersion(data.parsed_workouts) }, error };
      })));
    }
    return { status: 'saved', rows };
  });
  if (out.busy) return { status: 'busy' };
  return out.value;
}

/** The trainee's newest week that their coach planned. A race written by hand stands beside it and is never saved over. */
async function academyRow(supabase: Db, weekStart: string, athleteId: string): Promise<{ data: { id: string; status?: string | null; parsed_workouts: unknown } | null; error: unknown }> {
  const { data, error } = await supabase
    .from('weekly_plans')
    .select('id, status, parsed_workouts')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStart)
    .eq('athlete_id', athleteId)
    .order('created_at', { ascending: false });
  return { data: ((data ?? []) as Array<{ id: string; status?: string | null; parsed_workouts: unknown }>).find((r) => !isManualPlan(r)) ?? null, error };
}
