import { readFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { replayPaceBand, type ReplayInput } from '@/lib/pace-band/replay';

/**
 * G11 — read-only staff views over the pace band layers (flag `pace_band_setting`, no migration):
 *   GET /api/pace-band/overrides, GET /api/pace-band/pack/:id/members,
 *   GET /api/pace-band/trainee/:id/last-runs (old ±10 rule → current band, via the replay's grader).
 * Data: the replay fixture (pack Group 3 = 5, trainee …007 = 4, the rest default 2).
 */

const FX = JSON.parse(readFileSync('scripts/fixtures/pace-band-replay.fixture.json', 'utf8')) as ReplayInput;
const id = (n: string) => `00000000-0000-4000-8000-000000000${n}`;
const G1 = id('901'), G2 = id('902'), G3 = id('903');

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role?: string; roles?: string[]; viewingAsBy?: string };
const caller: { current: Caller } = { current: { athleteId: id('001'), isStaff: true, isSuperUser: false, role: 'coach' } };
vi.mock('@/lib/auth/self-or-staff', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/auth/self-or-staff')>();
  return {
    ...real,
    resolveVerifiedCaller: async (r: Request) => {
      if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: {} };
      return { denied: null, caller: { email: 'x', canApprove: false, isCoreRunner: false, ...caller.current } };
    },
  };
});
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => (flagOn.current ? [{ feature: 'pace_band_setting', scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));

const overrides = await import('@/app/api/pace-band/overrides/route');
const members = await import('@/app/api/pace-band/pack/[id]/members/route');
const lastRuns = await import('@/app/api/pace-band/trainee/[id]/last-runs/route');

const H = { authorization: 'Bearer t' };
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const getOverrides = async (headers = H) => json(await overrides.GET(new Request('http://x/api/pace-band/overrides', { headers })));
const getMembers = async (pack: string) =>
  json(await members.GET(new Request(`http://x/api/pace-band/pack/${pack}/members`, { headers: H }), { params: Promise.resolve({ id: pack }) }));
const getLastRuns = async (a: string) =>
  json(await lastRuns.GET(new Request(`http://x/api/pace-band/trainee/${a}/last-runs`, { headers: H }), { params: Promise.resolve({ id: a }) }));

const ACT_COLS = Object.keys(FX.activities[0]);
const SCHEMA = {
  groups: ['id', 'name'],
  athletes: ['id', 'name', 'group_id', 'coach_id', 'academy_coach_id'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  athlete_activities: ACT_COLS,
  activity_plan_matches: ['activity_id', 'weekly_plan_id', 'workout_key', 'group_number'],
  weekly_plans: ['id', 'parsed_workouts'],
  pace_band_settings: ['scope', 'scope_key', 'sec_per_km', 'updated_by', 'updated_at'],
};

function seed(schema: Record<string, string[]> = SCHEMA) {
  db = createMemoryDb({ schema });
  db.tables.groups.push(...FX.groups);
  db.tables.athletes.push(...FX.athletes.map((a) => ({ ...a, coach_id: COACH_ID })));
  // Not in the club: never listed, even with a stored layer.
  db.tables.athletes.push({ id: id('999'), name: 'אחר', group_id: G1, coach_id: 'other-club' });
  db.tables.athlete_activities.push(...FX.activities);
  db.tables.activity_plan_matches.push(...FX.matches);
  db.tables.weekly_plans.push(...FX.plans);
  if (db.tables.pace_band_settings) {
    db.tables.pace_band_settings.push(
      ...FX.bandRows,
      { scope: 'club', scope_key: 'club', sec_per_km: 3 },
      { scope: 'trainee', scope_key: id('999'), sec_per_km: 9 },
      { scope: 'pack', scope_key: id('9ff'), sec_per_km: 7 }, // a deleted pack
    );
  }
}

beforeEach(() => {
  seed();
  flagOn.current = true;
  caller.current = { athleteId: id('001'), isStaff: true, isSuperUser: false, role: 'coach' };
});

describe('gates (all three)', () => {
  const all = () => Promise.all([getOverrides(), getMembers(G3), getLastRuns(id('007'))]);

  it('flag off → 404 feature_off', async () => {
    flagOn.current = false;
    for (const r of await all()) expect(r).toMatchObject({ status: 404, body: { code: 'feature_off' } });
  });

  it('a runner — a pack leader included — is refused', async () => {
    caller.current = { athleteId: id('002'), isStaff: false, isSuperUser: false, role: 'runner' };
    for (const r of await all()) expect(r).toMatchObject({ status: 403, body: { code: 'staff_required' } });
  });

  it('no session → 401', async () => {
    expect((await getOverrides({} as typeof H)).status).toBe(401);
  });

  it('bad ids → 400, unknown → 404', async () => {
    expect((await getMembers('nope')).body.code).toBe('invalid_pack');
    expect((await getLastRuns('nope')).body.code).toBe('invalid_athlete');
    expect((await getMembers(id('9ff'))).status).toBe(404);
    expect((await getLastRuns(id('999'))).status).toBe(404);
  });

  it('reads only: nothing is written', async () => {
    await all();
    expect(db.log.filter((q) => q.op !== 'select')).toEqual([]);
  });
});

describe('GET /api/pace-band/overrides', () => {
  it('lists the club value, the packs and the trainees that override it (club members, live packs only)', async () => {
    const { status, body } = await getOverrides();
    expect(status).toBe(200);
    expect(body).toEqual({
      club: { secPerKm: 3 },
      packs: [{ packId: G3, name: 'Group 3', secPerKm: 5, members: 4 }],
      trainees: [{ athleteId: id('007'), name: FX.athletes.find((a) => a.id === id('007'))!.name, packId: G2, packName: 'Group 2', secPerKm: 4 }],
      available: true,
      defaultSecPerKm: 2,
      maxSecPerKm: 30,
    });
  });

  it('before migration 416: empty and available false', async () => {
    const { pace_band_settings: _t, ...pre } = SCHEMA;
    void _t;
    seed(pre);
    expect((await getOverrides()).body).toMatchObject({ club: { secPerKm: null }, packs: [], trainees: [], available: false });
  });
});

describe('GET /api/pace-band/pack/:id/members', () => {
  it('each member\'s effective band and where it came from', async () => {
    const g2 = (await getMembers(G2)).body;
    expect(g2).toMatchObject({ packId: G2, name: 'Group 2', packSecPerKm: null, clubSecPerKm: 3, available: true });
    const src = Object.fromEntries(g2.members.map((m: { athleteId: string; secPerKm: number; source: string }) => [m.athleteId.slice(-3), `${m.source}:${m.secPerKm}`]));
    expect(src).toEqual({ '005': 'club:3', '006': 'club:3', '007': 'trainee:4', '008': 'club:3', '009': 'club:3' });
    const g3 = (await getMembers(G3)).body;
    expect(g3.packSecPerKm).toBe(5);
    expect(new Set(g3.members.map((m: { source: string; secPerKm: number }) => `${m.source}:${m.secPerKm}`))).toEqual(new Set(['pack:5']));
  });

  it('no stored layers → the default 2 for everyone', async () => {
    db.tables.pace_band_settings.length = 0;
    const body = (await getMembers(G1)).body;
    expect(body.members.every((m: { source: string; secPerKm: number }) => m.source === 'default' && m.secPerKm === 2)).toBe(true);
    expect(body.members.map((m: { athleteId: string }) => m.athleteId)).not.toContain(id('999'));
  });
});

describe('GET /api/pace-band/trainee/:id/last-runs', () => {
  // ROLE-AUDIT S4 (22.12): a club coach no longer reads a trainee's graded runs; the scoring is read as an admin.
  beforeEach(() => { caller.current = { athleteId: id('001'), isStaff: true, isSuperUser: false, role: 'admin' }; });
  const replay = (athleteId: string, bandRows = db.tables.pace_band_settings) =>
    replayPaceBand({ ...FX, bandRows: bandRows as ReplayInput['bandRows'] }).runners.find((r) => r.athleteId === athleteId)!;

  it('scores each run with the old ±10 rule and the current band, the same as the replay', async () => {
    const { status, body } = await getLastRuns(id('007'));
    expect(status).toBe(200);
    expect(body).toMatchObject({ athleteId: id('007'), packId: G2, band: { secPerKm: 4, source: 'trainee' }, oldSecPerKm: 10, available: true });
    expect(body.runs).toEqual(replay(id('007')).detail);
  });

  it('the newest 3 PLANNED runs, newest first; an unplanned run is skipped', async () => {
    const a = id('002');
    const own = FX.activities.filter((x) => x.athlete_id === a);
    // An older planned run (4th) and a newer unplanned one.
    const older = { ...own[0], id: id('a01'), start_time: '2026-12-01T06:00:00' };
    db.tables.athlete_activities.push(older, { ...own[0], id: id('a02'), start_time: '2026-12-13T06:00:00' });
    db.tables.activity_plan_matches.push({ ...FX.matches.find((m) => m.activity_id === own[0].id)!, activity_id: older.id });
    const body = (await getLastRuns(a)).body;
    expect(body.band).toEqual({ secPerKm: 3, source: 'club' });
    expect(body.runs).toHaveLength(3);
    expect(body.runs.map((r: { activityId: string }) => r.activityId)).not.toContain(older.id);
    expect(body.runs.map((r: { activityId: string }) => r.activityId)).not.toContain(id('a02'));
    const dates = body.runs.map((r: { date: string }) => r.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect([...body.runs].reverse()).toEqual(replay(a).detail);
  });

  it('a tighter band never raises a score', async () => {
    for (const n of ['001', '005', '010', '013']) {
      for (const r of (await getLastRuns(id(n))).body.runs) expect(r.after.score ?? 0).toBeLessThanOrEqual(r.before.score ?? 0);
    }
  });

  it('no runs → an empty list, not an error', async () => {
    db.tables.athlete_activities.length = 0;
    expect((await getLastRuns(id('007'))).body).toMatchObject({ runs: [], band: { secPerKm: 4, source: 'trainee' } });
  });
});

// ROLE-AUDIT S4: an academy trainee's graded runs are their coaches' and the manager's only.
describe('GET /api/pace-band/trainee/:id/last-runs — academy trainee scope (S4)', () => {
  const T = id('007'), OWN = id('050');
  beforeEach(() => {
    seed({ ...SCHEMA, athletes: [...SCHEMA.athletes, 'is_academy', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec'] });
    const t = db.tables.athletes.find((a) => a.id === T)!;
    Object.assign(t, { is_academy: true, academy_coach_id: OWN });
  });

  it('a club coach (not paired with the trainee) is refused', async () => {
    expect(await getLastRuns(T)).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
  });

  it('the trainee’s own coach and the academy manager read it', async () => {
    caller.current = { athleteId: OWN, isStaff: true, isSuperUser: false, role: 'academy_coach' };
    expect((await getLastRuns(T)).status).toBe(200);
    caller.current = { athleteId: id('051'), isStaff: true, isSuperUser: false, role: 'academy_manager' };
    expect((await getLastRuns(T)).status).toBe(200);
  });

  // #1354 (the later, stricter line) covers every athlete here, not only academy trainees.
  it('a club coach is refused for a club athlete too', async () => {
    expect((await getLastRuns(id('002'))).status).toBe(403);
  });
});

// ROLE-AUDIT S4 / role sweep M9 (22.12): the last-runs view follows the trainee-band line (lib/pace-band/resolve.ts
// mayWriteTraineeBand). The other two views keep their staff gate (iOS shows them to a club coach via כל הדבוקות).
describe('GET /api/pace-band/trainee/:id/last-runs — who (ROLE-AUDIT S4)', () => {
  const TRAINEE = id('007');
  const AC = id('a0c'), OTHER_AC = id('a0d'), CLUB_COACH = id('c0c');
  const pair = (coach: string) => db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: coach, since: '2026-12-01', created_at: '2026-12-01T00:00:00Z' });
  const as = (c: Partial<Caller>) => { caller.current = { athleteId: id('001'), isStaff: true, isSuperUser: false, ...c }; };

  it.each([
    ['the owner', { isSuperUser: true, isStaff: false, role: 'runner' }],
    ['an admin', { role: 'admin' }],
    ['an extra-role admin', { role: 'coach', roles: ['coach', 'admin'] }],
    ['the academy manager', { role: 'runner', roles: ['runner', 'academy_manager'] }],
  ])('allowed: %s', async (_n, c) => {
    as(c as Partial<Caller>);
    expect((await getLastRuns(TRAINEE)).status).toBe(200);
  });

  it('allowed: the trainee\'s own academy coach', async () => {
    pair(AC);
    as({ athleteId: AC, role: 'academy_coach' });
    expect((await getLastRuns(TRAINEE)).status).toBe(200);
  });

  it('denied: a club coach — unpaired, and even paired without the academy_coach role', async () => {
    as({ athleteId: CLUB_COACH, role: 'coach' });
    expect(await getLastRuns(TRAINEE)).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
    pair(CLUB_COACH);
    expect(await getLastRuns(TRAINEE)).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
  });

  it('denied: another trainee\'s academy coach; nothing about the runs leaks in the 403', async () => {
    pair(AC);
    as({ athleteId: OTHER_AC, role: 'academy_coach' });
    const r = await getLastRuns(TRAINEE);
    expect(r).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
    expect(r.body).not.toHaveProperty('runs');
    expect(db.log.some((q) => q.table === 'athlete_activities')).toBe(false);
  });

  it('unchanged: a club coach still reads the overrides list and a pack\'s members (staff gate)', async () => {
    as({ athleteId: CLUB_COACH, role: 'coach' });
    expect((await getOverrides()).status).toBe(200);
    expect((await getMembers(G3)).status).toBe(200);
  });
});
