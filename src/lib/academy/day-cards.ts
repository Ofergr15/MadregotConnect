import type { ParsedWorkout } from '@/lib/ai/types';
import { planWeekStartOf } from '@/lib/utils';
import { pickPlan } from '@/lib/plans/scope';
import { isManualPlan } from '@/lib/plans/scope-server';
import { planEstimateOptions } from '@/lib/plans/step-estimate';
import { plannedLoad, restateOptions, restateSteps, thresholdOn, type TestPoint } from './load';
import type { ShownPacks } from './book-server';
import { workoutWithoutPackPaces } from './pack-pace';
import { DISPLAY_REFERENCE, forNoTest, planPaceBasis } from './plan-basis';
import { extractWorkouts } from './report';
import type { SecondWorkouts } from './same-day';
import { tellsWorkoutsApart } from '@/lib/plans/day-sessions';
import { mainWorkoutOf, todayCard, type TodayCard } from './trainee-today';

/**
 * A trainee's planned day as the card the home draws (lib/academy/trainee-today.ts
 * `todayCard`), for a few dates at once — shared by GET /api/academy/today and the morning
 * reminder (morning-reminder-server.ts), so the push says exactly what the home shows.
 *
 * WHOSE PLAN: per week the trainee's OWN weekly_plans row, else the club's group plan in
 * their group's variant, never another trainee's (`pickPlan`, lib/plans/scope.ts). `planRows`
 * are what `planRowsFilter(athleteId)` returned for the weeks involved. A race that staff wrote is passed over: its row
 * holds the club's days (R75-01, step 1; the race's own day is not drawn yet).
 */

export { DISPLAY_REFERENCE };

export interface DayCardsInput {
  dates: string[];
  athleteId: string;
  groupId: string | null;
  planRows: Array<{ id?: string | null; week_start_date: string; parsed_workouts: unknown; athlete_id: string | null; created_at?: string }>;
  /** The club's packs by goal (book-server loadShownPacks): whose version of the week, and what its paces were written for. */
  packs: ShownPacks;
  /** Usable tests, oldest first (loadTestsFor). */
  tests: TestPoint[];
  /** Dates whose workout is on the watch. */
  onWatch: Set<string>;
  /** A run is already in on this date. */
  doneOn: (date: string) => boolean;
  /** The days of a week with two workouts, and whose each run is (same-day.ts). Absent: one workout a day, as the reminder says it. */
  second?: (weekStart: string, plan: { id: string | null; own: boolean; workouts: ParsedWorkout[] }) => SecondWorkouts | null;
  /** Whether this very workout is on the watch, asked for a day's other workouts. */
  keyOnWatch?: (date: string, workoutKey: string | undefined) => boolean;
}

export function dayCards(input: DayCardsInput): { cards: Record<string, TodayCard>; planWeeks: Record<string, boolean> } {
  const { athleteId, packs, tests } = input;
  const lane = packs.versionOf(input.groupId);
  const newest = tests.length ? tests[tests.length - 1].thresholdSec : null;
  const weekStarts = [...new Set(input.dates.map(d => planWeekStartOf(d)))];

  const planWeeks: Record<string, boolean> = {};
  const byWeek = new Map<string, { workouts: ParsedWorkout[]; referenceSec: number; drawAtSec: number; scale: number; noPace: boolean; second: SecondWorkouts | null }>();
  for (const weekStart of weekStarts) {
    const plan = pickPlan(input.planRows.filter(p => String(p.week_start_date).slice(0, 10) === weekStart && !isManualPlan(p)), athleteId);
    const stored = plan ? extractWorkouts(plan.parsed_workouts as never, lane) : [];
    const workouts = plan && !plan.athlete_id ? forNoTest(plan.parsed_workouts, stored, lane, newest) : stored;
    planWeeks[weekStart] = workouts.length > 0;
    if (!plan) continue;
    // Whose paces the steps are in (lib/academy/plan-basis.ts): the trainee's own row is at
    // their own threshold; the club's week at a squad lane's, restated to the trainee's.
    const basis = planPaceBasis({
      planAthleteId: plan.athlete_id,
      parsedWorkouts: plan.parsed_workouts,
      lane,
      laneRefs: packs.refs,
      thresholdSec: newest,
    });
    // Nobody knows whose paces the club's week is in: the card has the session, and no pace, time or ⚡.
    const noPace = !!basis.packsUnclear;
    byWeek.set(weekStart, {
      workouts: noPace ? workouts.map(workoutWithoutPackPaces) : workouts,
      referenceSec: basis.referenceSec, drawAtSec: basis.drawAtSec, scale: basis.scale, noPace,
      second: input.second?.(weekStart, { id: plan.id ?? null, own: !!plan.athlete_id, workouts }) ?? null,
    });
  }

  const cards: Record<string, TodayCard> = {};
  for (const date of input.dates) {
    const week = byWeek.get(planWeekStartOf(date));
    if (!week) continue;
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    const sessions = week.second?.days.get(date);
    // The week's row of that day: the second workout, when only it was run.
    const workout = (sessions && week.second?.rowOf.get(dow)) || mainWorkoutOf(week.workouts.filter(w => w.dayOfWeek === dow));
    if (!workout) continue;
    const T = thresholdOn(date, tests)?.thresholdSec ?? null;
    // Priced in the trainee's paces, over the same legs (a repeat's last jog is between the
    // reps, as the card's bar draws it), so "כ־51 דק׳" and "⚡ 62" count the same session.
    const opts = restateOptions(planEstimateOptions(week.workouts), week.scale);
    const cardOf = (w: ParsedWorkout, onWatch: boolean, done: boolean) => todayCard(w, {
      date,
      referenceSec: week.referenceSec,
      drawAtSec: week.drawAtSec,
      onWatch,
      expectedLoad: T && !week.noPace ? plannedLoad(restateSteps(w.steps, week.scale), T, opts) : null,
      done,
      // No test: the steps are the plan's shape at a lane's paces, not the trainee's.
      ownPace: newest != null && !week.noPace,
    });
    // Two workouts: each is done by its own run, not by any run of the day.
    const doneBy = (parts: ParsedWorkout[]) => input.doneOn(date) && parts.some(w => !!w.workoutKey && !!week.second?.placed.get(w.workoutKey)?.length);
    const others = (sessions ?? []).filter(parts => !parts.includes(workout));
    cards[date] = {
      ...cardOf(workout, input.onWatch.has(date), sessions && tellsWorkoutsApart(date) ? doneBy(sessions.find(parts => parts.includes(workout)) ?? [workout]) : input.doneOn(date)),
      ...(others.length ? { sameDay: others.map(parts => {
        // The key the week's list opens it by.
        const w = week.second!.others.find(o => o.date === date && parts.includes(o.raw))?.raw ?? mainWorkoutOf(parts) ?? parts[0];
        return { ...cardOf(w, !!input.keyOnWatch?.(date, w.workoutKey), doneBy(parts)), workoutKey: w.workoutKey, ...(w.optional ? { optional: true as const } : {}) };
      }) } : {}),
    };
  }
  return { cards, planWeeks };
}

/**
 * The dates whose SHOWN workout is on the watch (2026-10-19). A delivery counts only
 * when it is of the plan row the day card is drawn from — the trainee's own week when
 * they have one, else the club's — so a club session or a day session that reached the
 * watch no longer reads as "on the watch" above a personal workout that did not.
 * A day session (no plan_id, `workout_key` `day:<date>`) counts only under the club
 * week, where it is the club's session of that day.
 */
export function watchDates(input: {
  dates: string[];
  athleteId: string;
  planRows: Array<{ id?: string | null; week_start_date: string; athlete_id?: string | null; status?: string | null; parsed_workouts?: unknown }>;
  deliveries: Array<{ workout_date: string; status: string; plan_id?: string | null; workout_key?: string | null }>;
  weekStartOf: (date: string) => string;
}): Set<string> {
  const out = new Set<string>();
  for (const date of input.dates) {
    const weekStart = input.weekStartOf(date);
    const plan = pickPlan(input.planRows.filter(p => String(p.week_start_date).slice(0, 10) === weekStart && !isManualPlan(p)), input.athleteId);
    const personal = !!plan?.athlete_id;
    const hit = input.deliveries.some((d) => {
      if (d.status !== 'success' || String(d.workout_date).slice(0, 10) !== date) return false;
      if (d.plan_id) return !!plan?.id && String(d.plan_id) === String(plan.id);
      return !personal && !!d.workout_key?.startsWith('day:');
    });
    if (hit) out.add(date);
  }
  return out;
}
