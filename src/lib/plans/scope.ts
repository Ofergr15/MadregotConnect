// Whose weekly plan a reader gets (2026-10-10).
//
// `weekly_plans` holds two kinds of row under the same coach_id: the club's
// group plan (`athlete_id` null) and an academy trainee's personal week
// (`athlete_id` set, migration 019). The readers filtered on coach_id alone, so
// a trainee's personal week could be served to the whole club as "the plan" —
// and a dedupe that preferred any 'pushed' row made it the likely winner — while
// the trainee themself could get the group plan or nothing.
//
// The rule, in one place: a reader sees the group plan and their OWN personal
// rows, never anyone else's; for a given week their own row wins over the
// group's, and within the same kind a 'pushed' row wins over a draft.

import { looksLikeAthleteId } from '@/lib/auth/view-as';

/** PostgREST `or=` filter: the group plan, plus the reader's own rows. */
export function planRowsFilter(athleteId: string | null | undefined): string {
  return looksLikeAthleteId(athleteId) ? `athlete_id.is.null,athlete_id.eq.${athleteId}` : 'athlete_id.is.null';
}

type Row = { athlete_id?: string | null; status?: string | null };

/** Higher = preferred: own personal row, then pushed over draft. */
function rank(row: Row, athleteId: string | null | undefined): number {
  const own = !!athleteId && row.athlete_id === athleteId ? 2 : 0;
  return own + (row.status === 'pushed' ? 1 : 0);
}

/** Whether `candidate` should replace `current` as the week's plan for this reader. */
export function prefersPlan(candidate: Row, current: Row | undefined, athleteId: string | null | undefined): boolean {
  if (!current) return true;
  return rank(candidate, athleteId) >= rank(current, athleteId);
}

/** The best row of one week's rows for this reader, or undefined. */
export function pickPlan<T extends Row>(rows: T[] | null | undefined, athleteId: string | null | undefined): T | undefined {
  let best: T | undefined;
  for (const row of rows || []) {
    if (row.athlete_id && row.athlete_id !== athleteId) continue;
    if (prefersPlan(row, best, athleteId)) best = row;
  }
  return best;
}

/**
 * An academy-only trainee (in the academy, no club group) has no club week: their week is
 * the one their coach writes, or none yet (2026-10-19, academy-dash.html). So the club's
 * rows — and the club's one-day sessions — are not theirs on any card that reads "my week".
 */
export function isAcademyOnly(row: { is_academy?: boolean | null; group_id?: string | null } | null | undefined): boolean {
  return !!row && !!row.is_academy && 'group_id' in row && row.group_id === null;
}

export function rowsForReader<T extends Row>(rows: T[] | null | undefined, athleteId: string | null | undefined, academyOnly: boolean): T[] {
  return academyOnly ? (rows || []).filter((r) => !!athleteId && r.athlete_id === athleteId) : (rows || []);
}

/**
 * A draft is the coach's work in progress, never a runner's plan (plan H3, 2026-11-20): for a
 * reader who is not staff, draft rows are dropped BEFORE picking, so a draft-only week reads as
 * no plan and a draft can't outrank a sent ('pushed' / 'partial') row. Staff keep them to preview.
 *
 * `byHand`: a week staff wrote for this very runner stays too. It is always stored as a draft, and it is on their watch, so
 * without it the screen had the club's workout on the day of their own. Only a row that says so (`inOwnWeek`); not for a
 * reader with no club week, whose row holds the club's days.
 */
export function withoutDraftsFor<T extends Row & { parsed_workouts?: unknown }>(rows: T[] | null | undefined, isStaff: boolean, byHand = false): T[] {
  return isStaff ? (rows || []) : (rows || []).filter((r) => r.status !== 'draft' || (byHand && inOwnWeek(r)));
}

/**
 * Written by hand for one runner by personal-week.ts since 29.12.2026: they see it in their week, and the club's other days in
 * it are their pack's (pack-copies.ts). A row from before does not say so, and is read as it always was.
 */
export function inOwnWeek(row: { athlete_id?: string | null; parsed_workouts?: unknown }): boolean {
  const blob = row.parsed_workouts as { manual?: unknown; inOwnWeek?: unknown } | null | undefined;
  return !!row.athlete_id && blob?.manual === true && blob.inOwnWeek === true;
}
