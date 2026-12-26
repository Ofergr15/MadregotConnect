// Race Pace: the reads and the one write behind /api/games/race-pace.
import type { SupabaseClient } from '@supabase/supabase-js';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { buildBoard, type BoardRow, type RacePaceCourse, type RunRow, type SubmittedRun } from './scores';

export const RUNS_TABLE = 'race_pace_runs';
/** Runs are read best first in pages of this size, until the board is full or the course has no more. */
const BOARD_PAGE = 500;
const BOARD_SIZE = 10;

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
  const [mine, vis] = await Promise.all([
    caller.athleteId
      ? db.from(RUNS_TABLE).select('meters').eq('course', course).eq('athlete_id', caller.athleteId).order('meters', { ascending: false }).limit(1)
      : Promise.resolve({ data: [] as { meters: number }[], error: null }),
    callerVisibility(db, caller),
  ]);
  if (tableMissing(mine.error)) return 'missing';
  if (mine.error) throw new Error(mine.error.message);

  // One player can hold any number of the best runs, so a single capped read would push others off the board.
  // Pages come best first: once the board is full, no later run can change it.
  const rows: RunRow[] = [];
  const looked = new Set<string>();
  const people = new Map<string, { name: string; avatarUrl: string | null }>();
  let board: BoardRow[] = [];
  for (let from = 0; ; from += BOARD_PAGE) {
    const runs = await db.from(RUNS_TABLE).select('athlete_id, meters, created_at').eq('course', course)
      .order('meters', { ascending: false }).order('created_at', { ascending: true }).order('id', { ascending: true })
      .range(from, from + BOARD_PAGE - 1);
    if (tableMissing(runs.error)) return 'missing';
    if (runs.error) throw new Error(runs.error.message);
    const page = (runs.data ?? []) as RunRow[];
    rows.push(...page);
    const ids = [...new Set(page.map((r) => r.athlete_id))].filter((id) => !looked.has(id));
    if (ids.length) {
      const { data, error } = await db.from('athletes').select('id, name, avatar_url, status').in('id', ids);
      if (error) throw new Error(error.message);
      for (const id of ids) looked.add(id);
      for (const a of (data ?? []) as { id: string; name: string | null; avatar_url: string | null; status: string | null }[]) {
        // Only active members are named; a removed or deleted account leaves the board.
        if (a.status === 'active' && a.name) people.set(a.id, { name: a.name, avatarUrl: a.avatar_url });
      }
    }
    board = buildBoard(rows, people, (id) => vis.sees(id), caller.athleteId, BOARD_SIZE);
    if (board.length >= BOARD_SIZE || page.length < BOARD_PAGE) break;
  }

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

/** This runner's best saved run on a course, or null for none. */
export async function personalBestOf(db: SupabaseClient, athleteId: string, course: RacePaceCourse): Promise<number | null> {
  const { data, error } = await db.from(RUNS_TABLE).select('meters').eq('course', course).eq('athlete_id', athleteId).order('meters', { ascending: false }).limit(1);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return ((data ?? [])[0] as { meters: number } | undefined)?.meters ?? null;
}

/** How many runs this runner saved in the last hour. */
export async function runsInLastHour(db: SupabaseClient, athleteId: string): Promise<number> {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count, error } = await db.from(RUNS_TABLE).select('id', { count: 'exact', head: true }).eq('athlete_id', athleteId).gte('created_at', since);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return count ?? 0;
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
