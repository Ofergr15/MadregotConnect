import { addDaysToDateStr, planWeekStartOf, shiftWeekStart } from '@/lib/utils';

/**
 * "מתוכנן עד" (native screen 7, design/screens-19-12/7-academy): how far ahead each
 * trainee's coach has written their PERSONAL plan.
 *
 * The answer is week-grained on purpose: the Saturday that closes the latest plan week
 * (Sun–Sat) with a personal `weekly_plans` row for the trainee. That is the same "a
 * personal week exists" rule `hasPersonalPlan` on the members route already uses, so the
 * two can never disagree about whether this week is written. A date in the past is the
 * native "the plan ran out" alert; null means no personal week inside the lookback.
 *
 * Pure. The read lives in the members route, behind `academy_planned_through` (off).
 */

export const PLANNED_THROUGH_FEATURE = 'academy_planned_through' as const;

/** How far back the read looks. Older than this, a trainee reads as "nothing planned" (null). */
export const PLANNED_THROUGH_LOOKBACK_WEEKS = 26;

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

export interface PlanWeekRow {
  athlete_id: string | null;
  week_start_date: string | null;
}

/** The first plan week the read includes, for a caller on plan week `currentWeekStart`. */
export function plannedThroughSince(currentWeekStart: string): string {
  return shiftWeekStart(currentWeekStart, -PLANNED_THROUGH_LOOKBACK_WEEKS);
}

/**
 * Per trainee: the Saturday (YYYY-MM-DD) closing their latest personal plan week. Rows
 * without an athlete (the club week) or without a readable date are ignored; a stored
 * week start that is not a Sunday is normalised to its plan week first.
 */
export function plannedThroughByAthlete(rows: PlanWeekRow[]): Map<string, string> {
  const latest = new Map<string, string>();
  for (const r of rows) {
    if (!r.athlete_id || typeof r.week_start_date !== 'string' || !DATE_RE.test(r.week_start_date)) continue;
    const week = planWeekStartOf(r.week_start_date.slice(0, 10));
    const prev = latest.get(r.athlete_id);
    if (!prev || week > prev) latest.set(r.athlete_id, week);
  }
  const out = new Map<string, string>();
  for (const [id, week] of latest) out.set(id, addDaysToDateStr(week, 6));
  return out;
}

/**
 * KPI "מתוכננים קדימה": trainees planned past the current plan week, i.e. whose
 * `plannedThrough` is after this week's Saturday. Over the members the caller was sent
 * (the whole academy for a manager, their own trainees for a coach).
 */
export function plannedAheadCount(
  members: Array<{ plannedThrough?: string | null }>,
  currentWeekStart: string,
): number {
  const weekEnd = addDaysToDateStr(currentWeekStart, 6);
  return members.filter((m) => typeof m.plannedThrough === 'string' && m.plannedThrough > weekEnd).length;
}
