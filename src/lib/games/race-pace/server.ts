// Race Pace: the reads and the one write behind /api/games/race-pace.
import type { SupabaseClient } from '@supabase/supabase-js';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { buildBoard, type BoardRow, type RacePaceCourse, type RunRow, type SubmittedRun } from './scores';

export const RUNS_TABLE = 'race_pace_runs';
/** How many of the best runs are read to build the board: plenty for a club of this size. */
const BOARD_READ = 500;

export interface RacePaceBests {
  course: RacePaceCourse;
  personalBest: number | null;
  clubBest: { name: string; meters: number } | null;
  board: BoardRow[];
}

type Caller = { athleteId: string | null; isStaff: boolean };

/** Missing table (467 not pasted yet): Postgres 42P01, PostgREST PGRST205. */
export const tableMissing = (e: { code?: string } | null | undefined) => e?.code === '42P01' || e?.code === 'PGRST205';

export async function readBests(db: SupabaseClient, course: RacePaceCourse, caller: Caller): Promise<RacePaceBests | 'missing'> {
  const [runs, mine, vis] = await Promise.all([
    db.from(RUNS_TABLE).select('athlete_id, meters, created_at').eq('course', course).order('meters', { ascending: false }).limit(BOARD_READ),
    caller.athleteId
      ? db.from(RUNS_TABLE).select('meters').eq('course', course).eq('athlete_id', caller.athleteId).order('meters', { ascending: false }).limit(1)
      : Promise.resolve({ data: [] as { meters: number }[], error: null }),
    callerVisibility(db, caller),
  ]);
  if (tableMissing(runs.error) || tableMissing(mine.error)) return 'missing';
  if (runs.error) throw new Error(runs.error.message);
  if (mine.error) throw new Error(mine.error.message);
  const rows = (runs.data ?? []) as RunRow[];
  const ids = [...new Set(rows.map((r) => r.athlete_id))];
  const people = new Map<string, { name: string; avatarUrl: string | null }>();
  if (ids.length) {
    const { data, error } = await db.from('athletes').select('id, name, avatar_url, status').in('id', ids);
    if (error) throw new Error(error.message);
    for (const a of (data ?? []) as { id: string; name: string | null; avatar_url: string | null; status: string | null }[]) {
      // Only active members are named; a removed or deleted account leaves the board.
      if (a.status === 'active' && a.name) people.set(a.id, { name: a.name, avatarUrl: a.avatar_url });
    }
  }
  const board = buildBoard(rows, people, (id) => vis.sees(id), caller.athleteId);
  const top = board[0];
  return {
    course,
    personalBest: ((mine.data ?? [])[0] as { meters: number } | undefined)?.meters ?? null,
    clubBest: top ? { name: top.name, meters: top.meters } : null,
    board,
  };
}

/** Seconds since this runner's last saved run, or null for none. One run a few seconds apart is a double send. */
export async function secondsSinceLastRun(db: SupabaseClient, athleteId: string): Promise<number | null> {
  const { data, error } = await db.from(RUNS_TABLE).select('created_at').eq('athlete_id', athleteId).order('created_at', { ascending: false }).limit(1);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  const last = (data ?? [])[0] as { created_at: string } | undefined;
  return last ? (Date.now() - new Date(last.created_at).getTime()) / 1000 : null;
}

export async function saveRun(db: SupabaseClient, athleteId: string, run: SubmittedRun): Promise<void> {
  const { error } = await db.from(RUNS_TABLE).insert({
    athlete_id: athleteId,
    course: run.course,
    meters: run.meters,
    duration_ms: run.durationMs,
    gels_used: run.gelsUsed,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}
