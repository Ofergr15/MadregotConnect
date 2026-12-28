// The reads behind the trainee's own academy screens, shared by GET /api/academy/me (the
// v1 home) and GET /api/academy/today (the v2 home), so the two can never name a
// different coach, count a different unread badge or read the race from a different row.
// Server-only. Every helper is scoped to the ONE athlete whose screen this is.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getStreamServerClient } from '@/lib/stream/server';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { errorCode } from '@/lib/errors/swallowed';
import { readCharacterization, type Characterization } from './characterization';
import { loadGoal, readCharacterizationRows } from './goal-server';
import type { GoalKind } from './goal';
import { traineeUnreadCount } from './thread-server';
import { coachIdsOf } from './trainee-coaches';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export interface CoachRow {
  id: string;
  name: string;
  avatar_url: string | null;
}

/**
 * All their coaches (a shared trainee has several), legacy first. `unread`: a read failed, so
 * `data` is only what is known and may be short or empty; it does not mean "no coach".
 */
export async function loadCoachRows(supabase: Db, athleteId: string, legacyCoachId: string | null): Promise<{ data: CoachRow[]; error: null; unread: boolean }> {
  let unread = false;
  const ids = await coachIdsOf(supabase, athleteId, legacyCoachId, { orThrow: true }).catch((err: unknown) => {
    console.error('academy: a trainee\'s coaches not read:', errorCode(err));
    unread = true;
    // The first coach is on the trainee's own row, which was read (never the trainee themselves, as in mergeCoachLinks).
    return legacyCoachId && legacyCoachId !== athleteId ? [legacyCoachId] : [];
  });
  if (!ids.length) return { data: [], error: null, unread };
  const { data, error } = await supabase.from('athletes').select('id, name, avatar_url').in('id', ids);
  if (error) {
    console.error('academy: the coaches\' names not read:', errorCode(error));
    unread = true;
  }
  const rows = (error ? [] : (data || [])) as CoachRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { data: ids.map((id) => byId.get(id)).filter((r): r is CoachRow => !!r), error: null, unread };
}

/**
 * The characterization call's answers, through the candidate row that became this
 * athlete. Only the three goal fields — never the coach's verdict or the limitations
 * note, which the goal card has no use for.
 */
/** The goal card's read: the characterization's goal half, plus the goal time when 144's row has one. */
export type GoalCharacterization = Omit<Characterization, 'goalType'> & {
  goalType: GoalKind | null;
  goalTimeSec?: number | null;
  /** Migration 148: what is being run, and whether the day is only a month. */
  distanceKm?: number | null;
  dateIsEstimate?: boolean;
  /** Set once the race has been run (G5). */
  resultSec?: number | null;
};

export async function loadGoalCharacterization(supabase: Db, athleteId: string): Promise<GoalCharacterization | null> {
  // Migration 144's own goal row first: a trainee who was in the academy before the funnel has
  // no candidate row at all, and a goal set since the call is the one they train for now.
  // A missing table (144 not pasted) or any read error falls through to the call's answers.
  // The goal time comes along: screens 2 and 4 save it, and the trainee's own race line shows it.
  // The call's answers are read once, beside the goal row (R16 launch path): loadGoal's own
  // fallback and the one below share this read instead of each asking it after the goal.
  const chars = readCharacterizationRows(supabase, [athleteId]);
  chars.catch(() => { /* awaited below, unless the goal row answers */ });
  try {
    // Through goal-server, so migration 148's race fields come along (with the 144 fallback),
    // and a goal that is a club race takes the race's current day from the calendar.
    const read = await loadGoal(supabase, athleteId, { characterizations: chars });
    if (read.source === 'goals') {
      const g = read.goal;
      return {
        ...readCharacterization({ candidate_id: '' }),
        goalType: g.goalType, targetRace: g.targetRace, targetRaceDate: g.targetRaceDate,
        goalTimeSec: g.goalTimeSec, distanceKm: g.distanceKm ?? null, dateIsEstimate: !!g.dateIsEstimate, resultSec: g.resultSec ?? null,
      };
    }
  } catch { /* the characterization below */ }
  const found = await chars;
  if (!found || !found.rows.length) return null;
  // More than one candidate row for a person is a re-application; the one with a race
  // named is the one that says what they are training for now.
  const read = found.rows.map((r) => readCharacterization(r));
  return read.find((c) => c.targetRace) ?? read.find((c) => c.goalType) ?? null;
}

/** The red dot. Never throws and never waits more than 1.5 s. */
export async function loadTraineeUnread(athleteId: string): Promise<number> {
  try { return await traineeUnreadCount(getStreamServerClient(), athleteId); } catch { return 0; }
}

/**
 * Every activity since they joined, for the journey tiles — runs, kilometres and
 * the longest one. Paged because PostgREST caps a response at 1000 rows, and ordered
 * by id because without a total order each page may come back in a different order:
 * past 1000 runs (a member with no join date reads their whole history) the tiles
 * counted some runs twice and others never.
 */
export async function loadJourneyActivities(
  supabase: Db,
  athleteId: string,
  since: string | null,
): Promise<{ runs: number; meters: number; longest: number }> {
  const acc = { runs: 0, meters: 0, longest: 0 };
  for (let offset = 0; ; offset += 1000) {
    let q = supabase
      .from('athlete_activities')
      .select('distance, activity_type').or(RUNS_ONLY_OR)
      .eq('athlete_id', athleteId);
    if (since) q = q.gte('start_time', `${since}T00:00:00Z`);
    const { data: page, error } = await q.order('id').range(offset, offset + 999);
    if (error || !page || page.length === 0) break;
    for (const r of page as Array<{ distance: unknown; activity_type?: string | null }>) {
      if (!isRunActivityType(r.activity_type)) continue;   // a ride is not km on the running board (#82)
      const d = Number(r.distance) || 0;
      acc.runs += 1;
      acc.meters += d;
      if (d > acc.longest) acc.longest = d;
    }
    if (page.length < 1000) break;
  }
  return acc;
}
