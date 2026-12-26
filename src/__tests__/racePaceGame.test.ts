import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { buildBoard, checkRun, gameTargetSpeed, isNewPersonalBest, maxGelsFor, MAX_RUNS_PER_HOUR, minSecondsFor } from '@/lib/games/race-pace/scores';
import { COURSES, zoneAt } from '@/lib/games/race-pace/courses';
import { checkRunToken, RUN_TOKEN_MAX_AGE_MS, signRunToken } from '@/lib/games/race-pace/run-token';
import { CHARACTERS, CLUB_KIT, kitFor, paceFor } from '@/lib/games/race-pace/engine';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

/**
 * Race Pace (flag `race_pace_game`, migration 467): what a saved run must look like, how the club board is built,
 * and who may read or write through GET/POST /api/games/race-pace.
 */

process.env.ENCRYPTION_KEY = 'race-pace-test-key-0123456789abcdef0123456789';
const ME = uid();
const MATE = uid();
const HIDDEN = uid();
const GONE = uid();

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: () => caller() }));
const flagOn = vi.fn(async (_f: string, _who: string | null | undefined) => true);
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (f: string, who: string | null | undefined) => flagOn(f, who) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: null, hidden: new Set([HIDDEN]), sees: (id: string) => id !== HIDDEN }),
}));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET, POST } = await import('@/app/api/games/race-pace/route');

const member = (over: Record<string, unknown> = {}) => ({
  denied: null,
  caller: { email: 'me@x', athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner', canApprove: false, isCoreRunner: false, ...over },
});

function freshDb(withTable = true) {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'avatar_url', 'status'],
      ...(withTable ? { race_pace_runs: ['id', 'athlete_id', 'course', 'meters', 'duration_ms', 'gels_used', 'created_at'] } : {}),
    },
    defaults: { race_pace_runs: () => ({ id: uid(), created_at: new Date().toISOString() }) },
  });
  db.tables.athletes.push(
    { id: ME, name: 'Me Runner', avatar_url: null, status: 'active' },
    { id: MATE, name: 'Noa', avatar_url: null, status: 'active' },
    { id: HIDDEN, name: 'Hidden', avatar_url: null, status: 'active' },
    { id: GONE, name: 'Gone', avatar_url: null, status: 'removed' },
  );
  if (withTable) {
    const run = (athlete_id: string, course: string, meters: number, at: string) =>
      db.tables.race_pace_runs.push({ id: uid(), athlete_id, course, meters, duration_ms: meters * 100, gels_used: 0, created_at: at });
    run(MATE, 'yarkon', 4100, '2026-12-20T10:00:00Z');
    run(MATE, 'yarkon', 3000, '2026-12-21T10:00:00Z');
    run(HIDDEN, 'yarkon', 9000, '2026-12-20T10:00:00Z');
    run(GONE, 'yarkon', 8000, '2026-12-20T10:00:00Z');
    run(ME, 'yarkon', 1200, '2026-12-19T10:00:00Z');
    run(MATE, 'valencia', 5000, '2026-12-19T10:00:00Z');
  }
}

const get = (course = 'yarkon') => GET(new Request(`http://x/api/games/race-pace?course=${course}`) as never);
// A mark handed out an hour ago, so every run below fits in the time since.
const hourAgo = () => signRunToken(ME, Date.now() - 60 * 60 * 1000);
const post = (body: Record<string, unknown>, runToken: string | null = hourAgo()) =>
  POST(new Request('http://x/api/games/race-pace', { method: 'POST', body: JSON.stringify({ runToken, ...body }) }) as never);

beforeEach(() => {
  freshDb();
  caller.mockReset();
  caller.mockResolvedValue(member());
  flagOn.mockReset();
  flagOn.mockResolvedValue(true);
});

describe('checkRun', () => {
  const ok = { course: 'yarkon', meters: 1500, durationMs: 130_000, gelsUsed: 1 };
  it('takes a run the game could have run', () => {
    expect(checkRun(ok)).toEqual({ ok: true, run: ok });
    expect(checkRun({ ...ok, gelsUsed: undefined })).toMatchObject({ ok: true, run: { gelsUsed: 0 } });
  });
  it('refuses an unknown course, fractions, negatives and a pace faster than the game', () => {
    expect(checkRun({ ...ok, course: 'boston' })).toEqual({ ok: false, error: 'course' });
    expect(checkRun({ ...ok, meters: 10.5 })).toEqual({ ok: false, error: 'meters' });
    expect(checkRun({ ...ok, meters: -1 })).toEqual({ ok: false, error: 'meters' });
    expect(checkRun({ ...ok, meters: 3000, durationMs: 10_000 })).toEqual({ ok: false, error: 'pace' });
    expect(checkRun(null)).toEqual({ ok: false, error: 'body' });
  });

  // The engine's own movement: speed eases towards the target each frame, distance follows (engine.ts, `update`).
  function flawless(seconds: number, dt: number) {
    let dist = 0, speed = 8, t = 0;
    while (t < seconds) {
      t += dt;
      speed += (gameTargetSpeed(dist) - speed) * Math.min(1, dt * 1.5);
      dist += speed * dt;
    }
    return { meters: Math.floor(dist), durationMs: Math.round(t * 1000) };
  }
  it('takes a flawless run of any length, at any frame rate the game runs at', () => {
    for (const dt of [1 / 120, 1 / 60, 1 / 30, 0.05]) {
      for (const seconds of [5, 30, 120, 600, 1800, 3600]) {
        const run = flawless(seconds, dt);
        expect(checkRun({ course: 'yarkon', ...run, gelsUsed: 0 }), `${seconds}s at ${dt}`).toMatchObject({ ok: true });
      }
    }
  });
  it('refuses more metres than the game covers in the time played', () => {
    for (const meters of [2000, 10_000, 40_000]) {
      const tooQuick = { course: 'yarkon', meters, durationMs: Math.round(minSecondsFor(meters) * 900), gelsUsed: 0 };
      expect(checkRun(tooQuick), `${meters} m`).toEqual({ ok: false, error: 'pace' });
    }
    expect(minSecondsFor(0)).toBe(0);
    expect(minSecondsFor(10_000)).toBeGreaterThan(10_000 / 24);
  });
  it('refuses more gels than the distance hands out', () => {
    expect(maxGelsFor(100)).toBe(0);
    expect(maxGelsFor(1500)).toBe(4);
    const run = flawless(120, 1 / 60);
    expect(checkRun({ course: 'yarkon', ...run, gelsUsed: maxGelsFor(run.meters) })).toMatchObject({ ok: true });
    expect(checkRun({ course: 'yarkon', ...run, gelsUsed: maxGelsFor(run.meters) + 1 })).toEqual({ ok: false, error: 'gelsUsed' });
  });
});

describe('isNewPersonalBest', () => {
  it('beats the saved best and this visit\'s best when the saved best is known', () => {
    expect(isNewPersonalBest(1300, 1200, undefined)).toBe(true);
    expect(isNewPersonalBest(1100, 1200, undefined)).toBe(false);
    expect(isNewPersonalBest(1300, 1200, 1500)).toBe(false);
    expect(isNewPersonalBest(500, null, undefined)).toBe(true);
    expect(isNewPersonalBest(0, null, undefined)).toBe(false);
  });
  it('calls nothing a best against a saved best that has not loaded, except a better run of this visit', () => {
    expect(isNewPersonalBest(5000, undefined, undefined)).toBe(false);
    expect(isNewPersonalBest(5000, undefined, 4000)).toBe(true);
    expect(isNewPersonalBest(3000, undefined, 4000)).toBe(false);
  });
});

describe('buildBoard', () => {
  it("keeps each runner's best, best first, earlier run winning a tie, and drops whom the caller can't see", () => {
    const people = new Map([[ME, { name: 'Me', avatarUrl: null }], [MATE, { name: 'Noa', avatarUrl: null }], [HIDDEN, { name: 'H', avatarUrl: null }]]);
    const rows = [
      { athlete_id: MATE, meters: 300, created_at: '2026-12-02' },
      { athlete_id: ME, meters: 300, created_at: '2026-12-01' },
      { athlete_id: MATE, meters: 200, created_at: '2026-12-01' },
      { athlete_id: HIDDEN, meters: 900, created_at: '2026-12-01' },
    ];
    const board = buildBoard(rows, people, (id) => id !== HIDDEN, ME);
    expect(board.map((r) => [r.name, r.meters, r.me])).toEqual([['Me', 300, true], ['Noa', 300, false]]);
  });
});

describe('courses', () => {
  it('Park Hayarkon follows the real route: beach, port, river, park, Givat HaMofaim, then repeats', () => {
    const c = COURSES.yarkon;
    expect([0, 1000, 2000, 3000, 3500].map((m) => zoneAt(c, m).id)).toEqual(['beach', 'port', 'river', 'park', 'hill']);
    // the start legs line up with the zones, and both loops come in at their real length at half scale
    const r = c.route!;
    let from = 0;
    for (const id of r.start) { expect(zoneAt(c, from + 1).id).toBe(r.legs[id].zone); from += r.legs[id].length; }
    expect([r.legs.small.length, r.legs.big.length]).toEqual([1315, 1975]);
    expect(zoneAt(c, c.length + 10).id).toBe('beach');
    expect(zoneAt(c, 3500).label).toBe('GIVAT HAMOFAIM');
    for (const course of Object.values(COURSES)) for (const z of course.zones) expect(z.label).toMatch(/^[A-Z .]+$/);
    // the fork after the park: small loop left, big loop in the middle, home on the right
    const ways = c.route!.fork;
    expect(ways.map((w) => [w.lane, w.sign, w.loop])).toEqual([[-1, 'SMALL LOOP', true], [0, 'BIG LOOP', true], [1, 'HOME', false]]);
    const home = ways[2].legs.map((id) => c.route!.legs[id]);
    expect(home.every((l) => l.reverse)).toBe(true);
    expect(home.at(-1)!.path.at(-1)).toEqual(c.route!.legs.beach.path[0]); // home ends at Gordon beach
    for (const w of ways.filter((x) => x.loop)) {
      const p = c.route!.legs[w.legs[0]].path;
      expect(p[0]).toEqual(p.at(-1)); // a loop ends where it began
    }
  });

  it('the runner to pick: the club runner by default, Josel with his sunglasses, Shalev', () => {
    expect(CHARACTERS.map((c) => c.id)).toEqual(['club', 'josel', 'shalev']);
    expect(kitFor(undefined)).toBe(CLUB_KIT);
    expect(kitFor('josel').glasses).toBeTruthy();
    expect(kitFor('shalev').glasses).toBeUndefined();
  });

  it('a pack changes the pace you see, never the game: 3:30, 3:40 and 3:45 at top speed', () => {
    expect([1, 2, 3].map((p) => paceFor(24, p as 1 | 2 | 3))).toEqual([210, 220, 225]);
    expect([1, 2, 3].map((p) => paceFor(11, p as 1 | 2 | 3))).toEqual([300, 300, 300]);
    expect(paceFor(40, 1)).toBe(210); // never quicker than the pack's pace
  });
  it('Valencia goes old town, Turia, City of Arts', () => {
    expect([0, 1000, 2000, 3500, 4500, 5000, 6000, 7000, 8000, 8400].map((m) => zoneAt(COURSES.valencia, m).id))
      .toEqual(['start', 'cabanyal', 'benimaclet', 'blasco', 'avport', 'turia', 'oldtown', 'bioparc', 'reverter', 'arts']);
    // the marathon at one fifth of its length, every leg in order
    const r = COURSES.valencia.route!;
    expect(r.start.reduce((a, id) => a + r.legs[id].length, 0)).toBe(Math.round(42195 / 5) + 1);
    let from = 0;
    for (const id of r.start) { expect(zoneAt(COURSES.valencia, from + 1).id).toBe(r.legs[id].zone); from += r.legs[id].length; }
  });
});

describe('GET /api/games/race-pace', () => {
  it('is 404 while the flag is off for the caller, before anything is read', async () => {
    flagOn.mockResolvedValue(false);
    const res = await get();
    expect(res.status).toBe(404);
    expect(db.log.filter((q) => q.table === 'race_pace_runs')).toHaveLength(0);
  });
  it('passes the gate through when the caller is not verified', async () => {
    caller.mockResolvedValue({ denied: new Response(null, { status: 401 }), caller: {} });
    expect((await get()).status).toBe(401);
  });
  it('answers my best and the club board without hidden or removed members', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.personalBest).toBe(1200);
    expect(body.clubBest).toEqual({ name: 'Noa', meters: 4100 });
    expect(body.board.map((r: { name: string }) => r.name)).toEqual(['Noa', 'Me Runner']);
    expect(JSON.stringify(body)).not.toContain('Hidden');
    expect(JSON.stringify(body)).not.toContain('Gone');
  });
  it('keeps everyone on the board when one player holds more of the best runs than a single read', async () => {
    for (let i = 0; i < 1200; i++) {
      db.tables.race_pace_runs.push({ id: uid(), athlete_id: MATE, course: 'yarkon', meters: 5000 + i, duration_ms: 600_000, gels_used: 0, created_at: '2026-12-22T10:00:00Z' });
    }
    const body = await (await get()).json();
    expect(body.board.map((r: { name: string; meters: number }) => [r.name, r.meters])).toEqual([['Noa', 6199], ['Me Runner', 1200]]);
  });
  it('keeps the courses apart and refuses an unknown one', async () => {
    expect((await (await get('valencia')).json()).clubBest).toEqual({ name: 'Noa', meters: 5000 });
    expect((await get('boston')).status).toBe(400);
  });
  it('answers 503 not_set_up while migration 467 is unapplied', async () => {
    freshDb(false);
    const res = await get();
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('not_set_up');
  });
});

describe('POST /api/games/race-pace', () => {
  it('saves my run for me alone, whatever the body names', async () => {
    const res = await post({ course: 'yarkon', meters: 5000, durationMs: 300_000, gelsUsed: 2, athleteId: MATE });
    expect(res.status).toBe(200);
    const saved = db.tables.race_pace_runs.filter((r) => r.meters === 5000 && r.course === 'yarkon');
    expect(saved).toEqual([expect.objectContaining({ athlete_id: ME, course: 'yarkon', duration_ms: 300_000, gels_used: 2 })]);
    const body = await res.json();
    expect(body.personalBest).toBe(5000);
    expect(body.clubBest).toEqual({ name: 'Me Runner', meters: 5000 });
  });
  it('refuses a run the game could not have run', async () => {
    const res = await post({ course: 'yarkon', meters: 50_000, durationMs: 1000 });
    expect(res.status).toBe(400);
    expect(db.tables.race_pace_runs.some((r) => r.meters === 50_000)).toBe(false);
  });
  it('refuses a write in view-as and with the flag off', async () => {
    caller.mockResolvedValue(member({ viewingAsBy: 'admin@x' }));
    expect((await post({ course: 'yarkon', meters: 100, durationMs: 60_000 })).status).toBe(403);
    caller.mockResolvedValue(member());
    flagOn.mockResolvedValue(false);
    expect((await post({ course: 'yarkon', meters: 100, durationMs: 60_000 })).status).toBe(404);
    expect(db.tables.race_pace_runs.some((r) => r.meters === 100)).toBe(false);
  });
  it('treats a second run within 3 seconds as a double send', async () => {
    expect((await post({ course: 'yarkon', meters: 100, durationMs: 60_000 })).status).toBe(200);
    expect((await post({ course: 'yarkon', meters: 120, durationMs: 60_000 })).status).toBe(429);
  });
  it('says whether the run beat my saved best', async () => {
    expect((await (await post({ course: 'yarkon', meters: 1000, durationMs: 80_000 })).json()).newPersonalBest).toBe(false);
    db.tables.race_pace_runs.forEach((r) => { r.created_at = '2026-12-19T10:00:00Z'; });
    expect((await (await post({ course: 'yarkon', meters: 1500, durationMs: 130_000 })).json()).newPersonalBest).toBe(true);
  });
  it('caps the runs one runner saves in an hour', async () => {
    const recent = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    for (let i = 0; i < MAX_RUNS_PER_HOUR; i++) {
      db.tables.race_pace_runs.push({ id: uid(), athlete_id: ME, course: 'yarkon', meters: 10, duration_ms: 5000, gels_used: 0, created_at: recent });
    }
    const res = await post({ course: 'yarkon', meters: 100, durationMs: 60_000 });
    expect(res.status).toBe(429);
    expect(db.tables.race_pace_runs.some((r) => r.meters === 100)).toBe(false);
    caller.mockResolvedValue(member({ athleteId: MATE }));
    expect((await post({ course: 'yarkon', meters: 100, durationMs: 60_000 }, signRunToken(MATE, Date.now() - 3_600_000))).status).toBe(200);
  });
  it('hands out a fresh run mark with every answer', async () => {
    const read = await (await get()).json();
    expect(checkRunToken(read.runToken, ME, 0)).toEqual({ ok: true });
    const saved = await (await post({ course: 'yarkon', meters: 100, durationMs: 60_000 })).json();
    expect(checkRunToken(saved.runToken, ME, 0)).toEqual({ ok: true });
  });
  it('refuses a save without a mark, with another runner\'s, or claiming more play time than has passed', async () => {
    const attempt = { course: 'yarkon', meters: 100, durationMs: 60_000 };
    expect((await post(attempt, null)).status).toBe(400);
    expect((await post(attempt, signRunToken(MATE, Date.now() - 3_600_000))).status).toBe(400);
    expect((await post(attempt, 'r1.x.1.y')).status).toBe(400);
    const tenSecondsAgo = signRunToken(ME, Date.now() - 10_000);
    const res = await post(attempt, tenSecondsAgo);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('invalid_run_token');
    expect(db.tables.race_pace_runs.some((r) => r.meters === 100)).toBe(false);
  });
  it('takes a late save after a long pause: the time since the mark only grows', () => {
    const issued = Date.now() - 3 * 60 * 60 * 1000;
    expect(checkRunToken(signRunToken(ME, issued), ME, 20 * 60 * 1000)).toEqual({ ok: true });
  });
  it('refuses a mark older than a day, or one with no usable key', () => {
    expect(checkRunToken(signRunToken(ME, Date.now() - RUN_TOKEN_MAX_AGE_MS - 1000), ME, 1000)).toEqual({ ok: false, error: 'run_token' });
    const t = signRunToken(ME, Date.now() - 60_000);
    const key = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = '';
    try {
      expect(signRunToken(ME)).toBeNull();
      expect(checkRunToken(t, ME, 1000)).toEqual({ ok: false, error: 'run_token' });
    } finally { process.env.ENCRYPTION_KEY = key; }
  });
  it('answers 503 and saves nothing while migration 467 is unapplied', async () => {
    freshDb(false);
    expect((await post({ course: 'yarkon', meters: 100, durationMs: 60_000 })).status).toBe(503);
  });
});

describe('messages', () => {
  it('the game has the same keys in both languages', () => {
    expect(Object.keys(he.racePace).sort()).toEqual(Object.keys(en.racePace).sort());
  });
});
