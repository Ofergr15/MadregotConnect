import type { createServerClient } from '@/lib/supabase/server';
import type { GroupedWeeklyPlans, ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import type { PlannedWorkout } from '@/lib/run-chat/mock-workout';
import {
  parsedWorkoutToClipboard,
  workoutToClipboardText,
} from '@/lib/plans/clipboard';
import { isClubMatch, matchIsTheirs } from '@/lib/plans/club-week';
import {
  findComputedActivityMatch,
  isMissingMatchesTable,
  matchAthleteActivities,
  type MatchMethod,
} from '@/lib/plans/match-athlete-activities';
import { droppedCopiesOf } from '@/lib/plan-execution/run-match';
import { errorCode } from '@/lib/errors/swallowed';

type SupabaseServer = ReturnType<typeof createServerClient>;

export interface MatchedWorkout {
  weeklyPlanId: string;
  workoutKey: string;
  groupNumber: number;
  matchMethod: MatchMethod;
  score: number | null;
  workout: ParsedWorkout;
  plannedText: string;
  plannedWorkout: PlannedWorkout;
  clipboardImageUrl: string | null;
}

function selectPlan(value: unknown, groupNumber: number): ParsedWeeklyPlan | null {
  const grouped = value as Partial<GroupedWeeklyPlans> | null;
  const selected = grouped?.[`group${groupNumber}` as keyof GroupedWeeklyPlans];
  if (selected?.workouts) return selected;
  const plan = value as ParsedWeeklyPlan | null;
  return Array.isArray(plan?.workouts) ? plan : null;
}

async function lookup(
  supabase: SupabaseServer,
  activityId: string,
  athleteId: string,
): Promise<MatchedWorkout | null> {
  const { data: match, error: matchError } = await supabase
    .from('activity_plan_matches')
    .select('weekly_plan_id, workout_key, group_number, match_method, score')
    .eq('activity_id', activityId)
    .maybeSingle();
  if (matchError) throw matchError;
  if (!match) return null;

  const { data: weeklyPlan, error: planError } = await supabase
    .from('weekly_plans')
    .select('id, parsed_workouts, athlete_id, week_start_date')
    .eq('id', match.weekly_plan_id)
    .maybeSingle();
  if (planError) throw planError;
  if (!weeklyPlan) return null;
  if (isClubMatch(weeklyPlan, match.match_method) && !(await matchIsTheirs(supabase, [athleteId], [weeklyPlan]))(athleteId, weeklyPlan, match.match_method)) return null;

  const workout = selectPlan(weeklyPlan.parsed_workouts, match.group_number)?.workouts.find(
    (candidate: ParsedWorkout) => candidate.workoutKey === match.workout_key,
  );
  if (!workout) return null;
  const plannedText = workout.clipboardText || workoutToClipboardText(workout);
  const clipboard = parsedWorkoutToClipboard({ ...workout, clipboardText: plannedText });
  return {
    weeklyPlanId: weeklyPlan.id,
    workoutKey: match.workout_key,
    groupNumber: match.group_number,
    matchMethod: match.match_method,
    score: match.score == null ? null : Number(match.score),
    workout,
    plannedText,
    plannedWorkout: {
      ...clipboard,
      source: {
        weeklyPlanId: weeklyPlan.id,
        workoutKey: match.workout_key,
        groupNumber: match.group_number,
        matchMethod: match.match_method,
        matchScore: match.score == null ? null : Number(match.score),
      },
      structured: workout,
    } as PlannedWorkout,
    clipboardImageUrl: workout.clipboardImageUrl || null,
  };
}

async function lookupOnCopy(supabase: SupabaseServer, activityId: string, athleteId: string, opts: { orThrow?: boolean }): Promise<MatchedWorkout | null> {
  const { data, error } = await supabase.from('athlete_activities').select('start_time').eq('id', activityId).maybeSingle();
  if (error && opts.orThrow) throw error;
  if (!data?.start_time) return null;
  const copies = await droppedCopiesOf(supabase, [{ id: activityId, athlete_id: athleteId, start_time: data.start_time as string }], opts);
  for (const id of copies.get(activityId) ?? []) {
    const match = await lookup(supabase, id, athleteId);
    if (match) return match;
  }
  return null;
}

function toMatchedWorkout(
  computed: Awaited<ReturnType<typeof findComputedActivityMatch>>,
): MatchedWorkout | null {
  if (!computed) return null;
  const plannedText = computed.workout.clipboardText || workoutToClipboardText(computed.workout);
  const clipboard = parsedWorkoutToClipboard({ ...computed.workout, clipboardText: plannedText });
  return {
    weeklyPlanId: computed.weeklyPlanId,
    workoutKey: computed.workoutKey,
    groupNumber: computed.groupNumber,
    // Whatever the computation actually was — 'garmin_workout' when the watch
    // named the workout itself. Hardcoding 'auto' here reported a fact as a guess.
    matchMethod: computed.matchMethod,
    score: computed.score,
    workout: computed.workout,
    plannedText,
    plannedWorkout: {
      ...clipboard,
      source: {
        weeklyPlanId: computed.weeklyPlanId,
        workoutKey: computed.workoutKey,
        groupNumber: computed.groupNumber,
        matchMethod: computed.matchMethod,
        matchScore: computed.score,
      },
      structured: computed.workout,
    } as PlannedWorkout,
    clipboardImageUrl: computed.workout.clipboardImageUrl || null,
  };
}

/**
 * The planned session a run was matched to. Null only when there is none: a failure throws, or a caller would tell
 * the runner that nothing was planned. A missing matches table is not a failure (computed in memory).
 */
export async function ensureMatchedWorkout(
  supabase: SupabaseServer,
  activityId: string,
  athleteId: string,
  /**
   * Answer from what is stored, or computed in memory, and persist nothing — for
   * an admin viewing the app as this athlete (lib/auth/view-as.ts).
   * `copies`: the match may be on the run's dropped copy (run-match.ts). For grading only: who is asked about a run
   * (feedback/quality-hour) and the pack choice go by the run's own match, as before.
   * `orThrow`: that the copies were not read throws, before anything is matched or computed in its place.
   */
  opts: { readOnly?: boolean; copies?: boolean; orThrow?: boolean } = {},
): Promise<MatchedWorkout | null> {
  let noTable = false;
  try {
    const existing = await lookup(supabase, activityId, athleteId);
    if (existing) return existing;
    // The plan slot is taken by the copy, so the matcher below would not give it to this run.
    const onCopy = opts.copies ? await lookupOnCopy(supabase, activityId, athleteId, opts) : null;
    if (onCopy) return onCopy;
  } catch (error) {
    // Not read: there may be one made by hand, and it wins over anything computed here.
    if (!isMissingMatchesTable(error)) throw error;
    noTable = true;
  }
  if (!noTable && !opts.readOnly) {
    try {
      await matchAthleteActivities(supabase, athleteId);
      const persisted = await lookup(supabase, activityId, athleteId);
      if (persisted) return persisted;
    } catch (error) {
      if (!isMissingMatchesTable(error)) console.warn(`Matcher for ${activityId} skipped:`, errorCode(error));
    }
  }
  return toMatchedWorkout(await findComputedActivityMatch(supabase, activityId, athleteId));
}
