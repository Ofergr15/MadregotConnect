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
/** Metres the runner can still slide after a crash, while the clock is stopped: one crash ends the run, and one more
 *  comes before each gel. */
const CRASH_SLACK_M = 15;
/** Room for timing jitter between frames. */
const TIME_TOLERANCE = 0.97;
/** Saved runs an hour per runner, plenty for anyone playing. */
export const MAX_RUNS_PER_HOUR = 120;

// The game's speed starts at 11 m/s and climbs towards 24 (gameTargetSpeed, used by engine.ts `update`).
const SPEED_FROM = 11;
const SPEED_TOP = 24;
const SPEED_RAMP_M = 2600;

/** The speed the game aims for at a distance, in m/s. The engine runs on it, so the check below stays true to it. */
export function gameTargetSpeed(dist: number): number {
  return SPEED_FROM + (SPEED_TOP - SPEED_FROM) * (1 - Math.exp(-dist / SPEED_RAMP_M));
}

/** The least time, in seconds, the game needs to cover `meters`: running at its target speed from the first metre,
 *  never slower. The runner only ever reaches the target from below, so no real run is faster than this. */
export function minSecondsFor(meters: number): number {
  if (meters <= 0) return 0;
  const climb = SPEED_TOP - SPEED_FROM;
  return meters / SPEED_TOP + (SPEED_RAMP_M / SPEED_TOP) * Math.log((SPEED_TOP - climb * Math.exp(-meters / SPEED_RAMP_M)) / SPEED_FROM);
}

/** The most gels a run of `meters` can have picked up: the first comes after a couple of hundred metres, then about
 *  every half kilometre, never closer. */
export function maxGelsFor(meters: number): number {
  return meters < 140 ? 0 : 1 + Math.floor((meters - 140) / 450);
}

export interface SubmittedRun {
  course: RacePaceCourse;
  meters: number;
  durationMs: number;
  gelsUsed: number;
}

export type RunCheck = { ok: true; run: SubmittedRun } | { ok: false; error: string };

const wholeIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** A run as the game reports it at the end. Scores are a game's, not a verified result, so the check is that the
 *  numbers could have come from the game: whole numbers, no more metres than its speed allows in the time played,
 *  and no more gels than the distance hands out. */
export function checkRun(body: unknown): RunCheck {
  if (!body || typeof body !== 'object') return { ok: false, error: 'body' };
  const b = body as Record<string, unknown>;
  if (!isRacePaceCourse(b.course)) return { ok: false, error: 'course' };
  if (!wholeIn(b.meters, 0, MAX_METERS)) return { ok: false, error: 'meters' };
  if (!wholeIn(b.durationMs, 0, MAX_DURATION_MS)) return { ok: false, error: 'durationMs' };
  const gels = b.gelsUsed ?? 0;
  if (!wholeIn(gels, 0, 50)) return { ok: false, error: 'gelsUsed' };
  if (b.meters > (b.durationMs / 1000) * MAX_GAME_SPEED + START_SLACK_M) return { ok: false, error: 'pace' };
  const slack = START_SLACK_M + CRASH_SLACK_M * (gels + 1);
  if (b.durationMs / 1000 < minSecondsFor(b.meters - slack) * TIME_TOLERANCE) return { ok: false, error: 'pace' };
  if (gels > maxGelsFor(b.meters)) return { ok: false, error: 'gelsUsed' };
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

/** Whether a finished run is a new personal best. `saved` is the best the server holds: undefined while it is not
 *  known (not loaded, offline), null when the server has no run yet. `session` is the best of this visit. While the
 *  saved best is unknown, a run is a best only against an earlier run of this visit, so nothing is called a best
 *  that the server may not agree with. */
export function isNewPersonalBest(meters: number, saved: number | null | undefined, session: number | undefined): boolean {
  if (meters <= 0) return false;
  if (saved === undefined) return session !== undefined && meters > session;
  return meters > Math.max(saved ?? 0, session ?? 0);
}
