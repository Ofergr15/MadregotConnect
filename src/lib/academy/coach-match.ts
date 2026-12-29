import { extractWorkouts } from '@/lib/academy/report';
import { keptCopies } from '@/lib/academy/twins';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { ErrorCode } from '@/lib/api-error';
import { recordingsAround } from '@/lib/plan-execution/run-match';
import { givenPlans } from '@/lib/plans/given-plan';
import { DERIVED_METHODS, groupNumberForAthlete } from '@/lib/plans/match-athlete-activities';
import { isNotPlanned, notPlannedKey } from '@/lib/plans/not-planned';
import { isManualPlan } from '@/lib/plans/scope-server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr, addDaysToDateStr, planWeekStartOf } from '@/lib/utils';

/**
 * `academy_coach_match`: a coach says which workout of the trainee's own week a run was (docs/contracts/academy-run-match.md).
 * It is a `manual` row of activity_plan_matches, as the club's own (api/plans/[planId]/matches): the sync leaves it alone and every
 * screen that grades a run reads it. The rows it moved are kept in its `evidence`, and undo puts them back.
 */
type Db = ReturnType<typeof createServerClient>;

const REASON = 'academy_coach';
const COLUMNS = 'activity_id, weekly_plan_id, workout_key, group_number, match_method, score, evidence';
/** Postgres: the place is held by another row; the plan is gone. */
const PLACE_GONE = new Set(['23505', '23503']);

interface Stored { activity_id: string; weekly_plan_id: string; workout_key: string; group_number: number; match_method: string; score: number | null; evidence: { reason?: string; before?: Stored[] } | null }

export class MatchRefused extends Error {
  constructor(readonly status: 400 | 404 | 409, readonly code: ErrorCode | (string & {}), message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}

const byCoach = (row: Stored | undefined): boolean => row?.match_method === 'manual' && row.evidence?.reason === REASON;

/** The week the trainee was given, the one that grades them (report.ts). Never the club's, and not a race that staff wrote. */
async function ownWeek(db: Db, athleteId: string, weekStart: string): Promise<{ id: string; workouts: ParsedWorkout[] } | null> {
  const { data, error } = await db.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts, created_at, status')
    .eq('athlete_id', athleteId).eq('week_start_date', weekStart).order('created_at', { ascending: false });
  if (error) throw error;
  const [plan] = await givenPlans(db, (data || []).filter((p) => !isManualPlan(p)));
  return plan ? { id: plan.id, workouts: extractWorkouts(plan.parsed_workouts).filter((w) => w.workoutKey) } : null;
}

async function rowsOf(db: Db, athleteId: string, activityIds: string[]): Promise<Stored[]> {
  if (!activityIds.length) return [];
  const { data, error } = await db.from('activity_plan_matches').select(COLUMNS).eq('athlete_id', athleteId).in('activity_id', activityIds);
  if (error) throw error;
  return (data || []) as unknown as Stored[];
}

/** The run, by the recording that counts, and all of its recordings (academy/twins.ts). Another person's run and no run are one answer. */
async function runOf(db: Db, athleteId: string, activityId: string): Promise<{ id: string; day: string; recordings: string[] }> {
  const { data, error } = await db.from('athlete_activities').select('id, athlete_id, start_time').eq('id', activityId).eq('athlete_id', athleteId).maybeSingle();
  if (error) throw error;
  if (!data?.start_time) throw new MatchRefused(404, 'run_not_found', 'No such run of this trainee');
  const around = await recordingsAround(db, [data]), copies = keptCopies(around);
  if (!around.some((r) => r.id === data.id)) throw new MatchRefused(400, 'not_a_run', 'This activity is not a run');
  const id = copies.get(data.id) ?? data.id, kept = around.find((r) => r.id === id)!;
  return { id, day: activityLocalDateStr(kept.start_time), recordings: around.map((r) => r.id).filter((x) => (copies.get(x) ?? x) === id) };
}

/** One row brought to `to`, in one statement: what the runner said of it ("I ran with pack N") stays on it. The pack it was graded by is worked out again. */
async function move(db: Db, athleteId: string, activityId: string, to: Omit<Stored, 'activity_id'>, overridden_by: string | null, only: { key?: string; methods?: string[] } = {}): Promise<{ moved: boolean; gone: boolean }> {
  const run = (more: Record<string, null>) => {
    let q = db.from('activity_plan_matches').update({
      weekly_plan_id: to.weekly_plan_id, workout_key: to.workout_key, group_number: to.group_number, match_method: to.match_method, score: to.score, evidence: to.evidence ?? {},
      overridden_by, updated_at: new Date().toISOString(), ...more,
    }).eq('athlete_id', athleteId).eq('activity_id', activityId);
    if (only.key) q = q.eq('workout_key', only.key);
    if (only.methods) q = q.in('match_method', only.methods);
    return q.select('activity_id');
  };
  let { data, error } = await run({ resolved_lane: null, lane_source: null });
  if (error && (isMissingColumn(error, 'resolved_lane') || isMissingColumn(error, 'lane_source'))) ({ data, error } = await run({}));
  if (error && !PLACE_GONE.has(error.code)) throw error;
  return { moved: !error && !!data?.length, gone: !!error };
}

/** Undo: the rows as they were before the coach. A place that was taken since stays taken, and the next sync pairs that run again. */
async function putBack(db: Db, athleteId: string, id: string, before: Stored[]): Promise<void> {
  const own = before.find((r) => r.activity_id === id);
  if (own) {
    const { gone } = await move(db, athleteId, id, own, null);
    if (gone) await move(db, athleteId, id, { ...own, weekly_plan_id: (await rowsOf(db, athleteId, [id]))[0]?.weekly_plan_id ?? own.weekly_plan_id, workout_key: notPlannedKey(id), match_method: 'auto', evidence: {} }, null);
  } else {
    const { error } = await db.from('activity_plan_matches').delete().eq('athlete_id', athleteId).eq('activity_id', id).eq('match_method', 'manual');
    if (error) throw error;
  }
  for (const row of before) if (row.activity_id !== id) await move(db, athleteId, row.activity_id, row, null, { key: notPlannedKey(row.activity_id) });
}

export interface MatchSaid { activityId: string; workoutKey: string | null; byHand: boolean; canUndo: boolean }
const said = (activityId: string, row: Stored | undefined): MatchSaid => ({
  activityId, workoutKey: row && !isNotPlanned(row.workout_key) ? row.workout_key : null, byHand: row?.match_method === 'manual', canUndo: byCoach(row),
});

/** The week for the choice: the workouts of the trainee's own plan, and the runs of its days. */
export async function weekToMatch(db: Db, athleteId: string, weekStart: string) {
  const plan = await ownWeek(db, athleteId, weekStart);
  if (!plan) throw new MatchRefused(404, 'no_own_week', 'This trainee has no week of their own then');
  const from = { id: '', athlete_id: athleteId, start_time: `${weekStart}T00:00:00` }, to = { ...from, start_time: `${addDaysToDateStr(weekStart, 6)}T00:00:00` };
  const around = await recordingsAround(db, [from, to]), copies = keptCopies(around);
  const runs = around.filter((r) => !copies.has(r.id) && planWeekStartOf(activityLocalDateStr(r.start_time)) === weekStart).sort((a, b) => (a.start_time < b.start_time ? -1 : 1));
  const rows = await rowsOf(db, athleteId, around.map((r) => r.id));
  const rowOf = (id: string) => rows.find((r) => r.activity_id === id) ?? rows.find((r) => copies.get(r.activity_id) === id && !isNotPlanned(r.workout_key));
  const list = runs.map((r) => ({ ...said(r.id, rowOf(r.id)), startTime: r.start_time, distanceM: Number(r.distance) || 0, inPlan: rowOf(r.id)?.weekly_plan_id === plan.id }));
  return {
    weekStart,
    workouts: plan.workouts.map((w) => ({
      workoutKey: w.workoutKey!, name: w.name, date: addDaysToDateStr(weekStart, w.dayOfWeek), activityId: list.find((r) => r.inPlan && r.workoutKey === w.workoutKey)?.activityId ?? null,
    })),
    runs: list.map(({ inPlan, ...r }) => ({ ...r, workoutKey: inPlan ? r.workoutKey : null, otherPlan: !inPlan && r.workoutKey !== null })),
  };
}

export async function matchByCoach(db: Db, a: { athleteId: string; activityId: string; workoutKey: string; replace: boolean; by: { athleteId: string | null; email: string } }): Promise<MatchSaid> {
  const run = await runOf(db, a.athleteId, a.activityId), weekStart = planWeekStartOf(run.day);
  // Only the week of the run: every reader looks the workout up in the week the run is in.
  const plan = await ownWeek(db, a.athleteId, weekStart);
  if (!plan) throw new MatchRefused(404, 'no_own_week', 'This trainee has no week of their own on the day of this run');
  const workout = plan.workouts.find((w) => w.workoutKey === a.workoutKey);
  if (!workout) throw new MatchRefused(400, 'workout_not_in_week', 'This workout is not in the trainee\'s own week of this run');

  let rows = await rowsOf(db, a.athleteId, run.recordings);
  let mine = rows.find((r) => r.activity_id === run.id);
  const held = [mine, ...rows].find((r) => r && !isNotPlanned(r.workout_key));
  const same = held?.weekly_plan_id === plan.id && held.workout_key === a.workoutKey;
  if (same && byCoach(mine)) return said(run.id, mine);
  if (held && !same && !a.replace) {
    throw new MatchRefused(409, 'run_already_matched', 'This run is matched to another workout. With `replace` it moves, and that workout is left with no run', {
      workoutKey: held.weekly_plan_id === plan.id ? held.workout_key : null, byHand: held.match_method === 'manual',
    });
  }
  const { data: there, error } = await db.from('activity_plan_matches').select(COLUMNS)
    .eq('athlete_id', a.athleteId).eq('weekly_plan_id', plan.id).eq('workout_key', a.workoutKey).maybeSingle();
  if (error) throw error;
  const other = there && !run.recordings.includes((there as unknown as Stored).activity_id) ? there as unknown as Stored : null;
  if (other?.match_method === 'manual') throw new MatchRefused(409, 'workout_taken_by_hand', 'Another run was matched to this workout by hand. Undo that one first', { activityId: other.activity_id });
  if (other && !a.replace) throw new MatchRefused(409, 'workout_taken', 'Another run is matched to this workout. With `replace` that run is left with no workout, until a sync finds it one', { activityId: other.activity_id });

  // A second choice of the coach starts from what was there before the first, so undo is always back to before the coach.
  if (byCoach(mine)) {
    await putBack(db, a.athleteId, run.id, mine!.evidence?.before ?? []);
    rows = await rowsOf(db, a.athleteId, run.recordings);
    mine = rows.find((r) => r.activity_id === run.id);
  }
  // Read again: putting back may have filled the place.
  const aside = [...rows.filter((r) => r.activity_id !== run.id && !isNotPlanned(r.workout_key)), ...(other ? [other] : [])];
  const done: Stored[] = [];
  const restore = async () => { for (const r of done) await move(db, a.athleteId, r.activity_id, r, null, { key: notPlannedKey(r.activity_id) }); };
  const taken = () => new MatchRefused(409, 'changed_meanwhile', 'The matches changed meanwhile. Nothing was saved; read them again');
  try {
    for (const r of aside) {
      // Another run is free for the next sync. A copy of this one is not: it would be paired with a workout of its own.
      const copy = r.activity_id !== other?.activity_id;
      const { moved } = await move(db, a.athleteId, r.activity_id, { ...r, workout_key: notPlannedKey(r.activity_id), ...(copy ? { match_method: 'manual', evidence: { reason: 'copy_of_matched' } } : {}) }, null, { key: r.workout_key, ...(copy ? {} : { methods: DERIVED_METHODS }) });
      if (!moved) throw taken();
      done.push(r);
    }
    const before = [...(mine ? [mine] : []), ...aside].map(({ activity_id, weekly_plan_id, workout_key, group_number, match_method, score, evidence }) => ({ activity_id, weekly_plan_id, workout_key, group_number, match_method, score, evidence }));
    const to = {
      weekly_plan_id: plan.id, workout_key: a.workoutKey, group_number: await groupNumberForAthlete(db, a.athleteId, run.day), match_method: 'manual', score: 100,
      evidence: { reason: REASON, by: a.by.athleteId, before },
    };
    if (mine) {
      if (!(await move(db, a.athleteId, run.id, to, a.by.email, { key: mine.workout_key })).moved) throw taken();
    } else {
      const { error: failed } = await db.from('activity_plan_matches').insert({ activity_id: run.id, athlete_id: a.athleteId, ...to, overridden_by: a.by.email });
      if (failed) throw PLACE_GONE.has(failed.code) ? taken() : failed;
    }
  } catch (err) {
    await restore();
    throw err;
  }
  return { activityId: run.id, workoutKey: a.workoutKey, byHand: true, canUndo: true };
}

export async function undoByCoach(db: Db, a: { athleteId: string; activityId: string }): Promise<MatchSaid> {
  const run = await runOf(db, a.athleteId, a.activityId), [mine] = await rowsOf(db, a.athleteId, [run.id]);
  if (!byCoach(mine)) throw new MatchRefused(409, 'nothing_to_undo', 'This run was not matched by a coach here');
  await putBack(db, a.athleteId, run.id, mine.evidence?.before ?? []);
  return said(run.id, (await rowsOf(db, a.athleteId, [run.id]))[0]);
}
