// Race Pace scores: what a submitted run must look like, and how the club board is built.
// Pure; the reads and writes live in ./server.ts.

export const RACE_PACE_COURSES = ['yarkon', 'valencia'] as const;
export type RacePaceCourse = (typeof RACE_PACE_COURSES)[number];

export const isRacePaceCourse = (v: unknown): v is RacePaceCourse =>
  typeof v === 'string' && (RACE_PACE_COURSES as readonly string[]).includes(v);

/** The game tops out a little under 25 m/s (engine.ts, `update`); anything faster than this did not come from it. */
export const MAX_GAME_SPEED = 26;
export const MAX_METERS = 100_000;
export const MAX_DURATION_MS = 6 * 60 * 60 * 1000;
/** Slack for the first metres, which count before the clock settles. */
const START_SLACK_M = 40;

export interface SubmittedRun {
  course: RacePaceCourse;
  meters: number;
  durationMs: number;
  gelsUsed: number;
}

export type RunCheck = { ok: true; run: SubmittedRun } | { ok: false; error: string };

const wholeIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** A run as the game reports it at the end. Scores are a game's, not a verified result, so the check is only
 *  that the numbers could have come from the game: a whole number of metres at a pace the game can run. */
export function checkRun(body: unknown): RunCheck {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body' };
  const b = body as Record<string, unknown>;
  if (!isRacePaceCourse(b.course)) return { ok: false, error: 'course' };
  if (!wholeIn(b.meters, 0, MAX_METERS)) return { ok: false, error: 'meters' };
  if (!wholeIn(b.durationMs, 0, MAX_DURATION_MS)) return { ok: false, error: 'durationMs' };
  const gels = b.gelsUsed ?? 0;
  if (!wholeIn(gels, 0, 50)) return { ok: false, error: 'gelsUsed' };
  if (b.meters > (b.durationMs / 1000) * MAX_GAME_SPEED + START_SLACK_M) return { ok: false, error: 'pace' };
  return { ok: true, run: { course: b.course, meters: b.meters, durationMs: b.durationMs, gelsUsed: gels } };
}

export interface RunRow { athlete_id: string; meters: number; created_at: string }
export interface BoardRow { athleteId: string; name: string; avatarUrl: string | null; meters: number; me: boolean }

/** Each runner's best, best first; an earlier run wins a tie. `sees` drops whoever this caller may not see. */
export function buildBoard(
  rows: RunRow[],
  people: Map<string, { name: string; avatarUrl: string | null }>,
  sees: (id: string) => boolean,
  me: string | null,
  limit = 10,
): BoardRow[] {
  const best = new Map<string, RunRow>();
  for (const r of rows) {
    const cur = best.get(r.athlete_id);
    if (!cur || r.meters > cur.meters || (r.meters === cur.meters && r.created_at < cur.created_at)) best.set(r.athlete_id, r);
  }
  return [...best.values()]
    .filter((r) => people.has(r.athlete_id) && sees(r.athlete_id))
    .sort((a, b) => b.meters - a.meters || a.created_at.localeCompare(b.created_at))
    .slice(0, limit)
    .map((r) => {
      const p = people.get(r.athlete_id)!;
      return { athleteId: r.athlete_id, name: p.name, avatarUrl: p.avatarUrl, meters: r.meters, me: r.athlete_id === me };
    });
}
