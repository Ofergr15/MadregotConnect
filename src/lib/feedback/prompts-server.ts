import { notPausedToday } from '@/lib/athletes/away-server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { getPlanWeekStart, israelNow, israelToday } from '@/lib/utils';
import { pickPlan, planRowsFilter, rowsForReader } from '@/lib/plans/scope';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { publishedForRunner } from '@/lib/plans/published-week';
import { clubWeekRuleOn, withoutClubWeeksNotTheirs } from '@/lib/plans/club-week';
import { ownPlanRowsCount, withoutOwnRows, youthPlanReader } from '@/lib/plans/scope-server';
import { ownDayWorkouts, workoutKeysOf } from '@/lib/plans/run-workout';
import { buildWeekBreakdown, extractWorkouts } from '@/lib/plans/workout-parsing';
import { normalizeAvailability, sessionKind } from '@/lib/coach/attention';
import {
  plannedKindOf, shouldAskFeedback, type PlannedKind, type PromptDecision, type PromptHistoryRow,
} from './prompt-rules';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

const LONG_NAME = /ארוכ|long/i;

/** The plan's kind for one date — the athlete's own academy week wins (lib/plans/scope); a youth, or a trainee with no pack when the week started, has only their own. A week nobody was given is none; not read, it throws. `runId`: on a day with two workouts told apart, the kind of the one this run was matched to; without a match, of the day. */
export async function plannedKindForDate(db: Db, dateStr: string, athleteId: string, runId?: string): Promise<PlannedKind | null> {
  const weekStart = getPlanWeekStart(new Date(`${dateStr}T12:00:00`));
  const [{ data: rowsRaw, error }, ownCounts, youth] = await Promise.all([
    db.from('weekly_plans').select('id, week_start_date, parsed_workouts, status, athlete_id, created_at').eq('coach_id', COACH_ID)
      .or(planRowsFilter(athleteId)).eq('week_start_date', weekStart).order('created_at', { ascending: true }),
    ownPlanRowsCount(athleteId),
    youthPlanReader(athleteId),
  ]);
  if (error) throw error;
  const rows = rowsForReader(withoutOwnRows(rowsRaw, ownCounts), athleteId, clubWeekRuleOn(weekStart) && youth !== false);
  // Whose the club's week is, not read: not known to be theirs (lib/plans/club-week.ts).
  const theirs = await withoutClubWeeksNotTheirs(db as never, athleteId, rows).catch(() => rows.filter((r) => r.athlete_id));
  const plan = pickPlan(await publishedForRunner(db, theirs, athleteId), athleteId);
  if (!plan?.parsed_workouts) return null;
  const dow = new Date(`${dateStr}T12:00:00`).getDay();
  const ofDay = extractWorkouts(plan.parsed_workouts).filter((w) => w.dayOfWeek === dow);
  if (!ofDay.length) return null;
  const apart = runId ? ownDayWorkouts(plan, dateStr) : null;
  const key = apart && (await workoutKeysOf(db, [runId!])).get(runId!);
  const its = key ? apart?.sessions.find((parts) => parts.some((w) => w.workoutKey === key)) : undefined;
  const workouts = its ?? ofDay;
  const day = buildWeekBreakdown(apart && its ? apart.weekWith(its) : plan.parsed_workouts).dailyDistances.find((d) => d.dayOfWeek === dow);
  const km = day?.requiredMax ?? day?.max ?? 0; // km
  const kinds = workouts.map(sessionKind);
  const kind = kinds.includes('quality') ? 'quality' : kinds.includes('easy') ? 'easy' : 'other';
  const isLong = workouts.some((w) => LONG_NAME.test(`${w.workoutName ?? ''} ${w.name ?? ''}`));
  return plannedKindOf(kind, km, isLong);
}

/** `orThrow`: a history that was not read is an error, not "never asked". */
export async function promptHistory(db: Db, athleteId: string, opts: { orThrow?: boolean } = {}): Promise<PromptHistoryRow[]> {
  const { data, error } = await db.from('feedback_prompts')
    .select('created_at, mode, planned_kind, pushed, pushed_on, answered_at, dismissed_at')
    .eq('athlete_id', athleteId).order('created_at', { ascending: false }).limit(30);
  if (error && opts.orThrow) throw error;
  return ((data || []) as Array<Record<string, unknown>>).map((r) => ({
    createdAt: String(r.created_at), mode: r.mode as PromptHistoryRow['mode'],
    plannedKind: (r.planned_kind as PlannedKind | null) ?? null, pushed: !!r.pushed,
    pushedOn: (r.pushed_on as string | null) ?? null, answeredAt: (r.answered_at as string | null) ?? null,
    dismissedAt: (r.dismissed_at as string | null) ?? null,
  }));
}

/**
 * Evaluate one matched run for an athlete who has feedback_pain switched on, and
 * record the decision (every run gets a row — it is the 1-in-4 sampling history).
 * Returns null when the run was already evaluated or the table is missing.
 */
export async function evaluateFeedbackPrompt(
  db: Db,
  opts: { athleteId: string; activityId: string; /** Its athlete_activities id, which the plan match is kept by. */ runId?: string; dateStr: string; distanceKm: number; now?: Date },
): Promise<PromptDecision | null> {
  const now = opts.now ?? new Date();
  const { data: existing, error: exErr } = await db.from('feedback_prompts').select('id')
    .eq('athlete_id', opts.athleteId).eq('activity_id', opts.activityId).maybeSingle();
  if (exErr || existing) return null;
  const [{ data: a }, kind, history] = await Promise.all([
    db.from('athletes').select('availability').eq('id', opts.athleteId).maybeSingle(),
    plannedKindForDate(db, opts.dateStr, opts.athleteId, opts.runId).catch((err) => { noteSwallowed('feedback.plan', err); return null; }),
    promptHistory(db, opts.athleteId),
  ]);
  // A break with days ends by itself. Not read: as it is stored.
  const stored = normalizeAvailability(a?.availability);
  const over = stored === 'paused' && !!(await notPausedToday(db as never, [opts.athleteId], israelToday(now)))?.has(opts.athleteId);
  const decision = shouldAskFeedback(
    { activityId: opts.activityId, distanceKm: opts.distanceKm },
    { kind },
    history,
    { now, israelHour: israelNow(now).hour, israelDate: israelToday(now), availability: over ? 'active' : stored },
  );
  const { error } = await db.from('feedback_prompts').insert({
    athlete_id: opts.athleteId, activity_id: opts.activityId, planned_kind: kind, mode: decision.mode,
    pushed: decision.push, pushed_on: decision.push ? israelToday(now) : null, held: decision.held ?? null,
  });
  if (error) return null;
  return decision;
}
