import { readFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import {
  DEFAULT_PACE_BAND_SEC, isTraineeBandManager, mayWriteClubBand, mayWritePackBand, mayWriteTraineeBand, parseBandBody, resolvePaceBand,
} from '@/lib/pace-band/resolve';
import { replayPaceBand, type ReplayInput } from '@/lib/pace-band/replay';
import { summariesFromRows } from '@/lib/plan-execution/resolve';

/**
 * Pace band as a setting (owner 13.12, flag `pace_band_setting`, migration 416):
 * trainee > pack > club > default 2; flag off = every scorer grades exactly as today (±10);
 * GET/PUT /api/pace-band* gates; the replay on fixtures.
 */

const PACK = uid(), OTHER_PACK = uid();
const RUNNER = uid(), LEADER = uid(), OTHER_LEADER = uid(), COACH = uid(), OTHER_COACH = uid(), ADMIN = uid(), HEAD_COACH = uid();

type Caller = {
  athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role?: string; roles?: string[]; viewingAsBy?: string;
};
const caller: { current: Caller } = { current: { athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'runner' } };
vi.mock('@/lib/auth/self-or-staff', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/auth/self-or-staff')>();
  return {
    ...real,
    resolveVerifiedCaller: async (r: Request) => {
      if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: {} };
      return { denied: null, caller: { email: 'x', canApprove: false, isCoreRunner: false, role: 'runner', ...caller.current } };
    },
  };
});
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
const enablementReads = { n: 0 };
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => {
    enablementReads.n++;
    return flagOn.current ? [{ feature: 'pace_band_setting', scope_type: 'club', scope_id: '*', enabled: true }] : [];
  },
}));

const { GET } = await import('@/app/api/pace-band/route');
const club = await import('@/app/api/pace-band/club/route');
const pack = await import('@/app/api/pace-band/pack/[id]/route');
const trainee = await import('@/app/api/pace-band/trainee/[id]/route');
const { paceBandTolerancesFor } = await import('@/lib/pace-band/server');

const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const as = (c: Partial<Caller> & { athleteId: string | null }) => {
  caller.current = { isStaff: false, isSuperUser: false, role: 'runner', ...c };
};
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const get = async (q = '', headers: Record<string, string> = H) => json(await GET(new Request(`http://x/api/pace-band${q}`, { headers })));
const putReq = (path: string, body: unknown, headers: Record<string, string> = H) =>
  new Request(`http://x/api/pace-band/${path}`, { method: 'PUT', headers, body: JSON.stringify(body) });
const putClub = async (body: unknown, headers?: Record<string, string>) => json(await club.PUT(putReq('club', body, headers)));
const putPack = async (id: string, body: unknown) => json(await pack.PUT(putReq(`pack/${id}`, body), { params: Promise.resolve({ id }) }));
const getPack = async (id: string) => json(await pack.GET(new Request(`http://x/api/pace-band/pack/${id}`, { headers: H }), { params: Promise.resolve({ id }) }));
const putTrainee = async (id: string, body: unknown) => json(await trainee.PUT(putReq(`trainee/${id}`, body), { params: Promise.resolve({ id }) }));

const SCHEMA = {
  groups: ['id', 'name'],
  athletes: ['id', 'name', 'group_id', 'coach_id', 'academy_coach_id', 'role'],
  pack_leaders: ['pack_id', 'athlete_id'],
  pace_band_settings: ['scope', 'scope_key', 'sec_per_km', 'updated_by', 'updated_at'],
};
const { pace_band_settings: _omit, ...SCHEMA_PRE_416 } = SCHEMA;
void _omit;
function seed(schema: Record<string, string[]> = SCHEMA) {
  db = createMemoryDb({ schema, unique: { pace_band_settings: [['scope', 'scope_key']] } });
  db.tables.groups.push({ id: PACK, name: 'Group 2' }, { id: OTHER_PACK, name: 'Group 3' });
  db.tables.athletes.push(
    { id: RUNNER, name: 'רץ', group_id: PACK, coach_id: COACH_ID, academy_coach_id: COACH, role: 'runner' },
    { id: LEADER, name: 'מובילה', group_id: PACK, coach_id: COACH_ID, academy_coach_id: null, role: 'runner' },
    { id: OTHER_LEADER, name: 'מוביל אחר', group_id: OTHER_PACK, coach_id: COACH_ID, academy_coach_id: null, role: 'runner' },
    { id: COACH, name: 'מאמנת', group_id: null, coach_id: COACH_ID, academy_coach_id: null, role: 'academy_coach' },
    { id: OTHER_COACH, name: 'מאמן אחר', group_id: null, coach_id: COACH_ID, academy_coach_id: null, role: 'academy_coach' },
  );
  if (db.tables.pack_leaders) db.tables.pack_leaders.push({ pack_id: PACK, athlete_id: LEADER }, { pack_id: OTHER_PACK, athlete_id: OTHER_LEADER });
}

beforeEach(() => {
  seed();
  flagOn.current = true;
  enablementReads.n = 0;
  as({ athleteId: RUNNER });
});

describe('resolvePaceBand — the most specific layer wins', () => {
  it('trainee > pack > club > default', () => {
    expect(resolvePaceBand(4, 6, 8)).toEqual({ secPerKm: 4, source: 'trainee' });
    expect(resolvePaceBand(null, 6, 8)).toEqual({ secPerKm: 6, source: 'pack' });
    expect(resolvePaceBand(undefined, undefined, 8)).toEqual({ secPerKm: 8, source: 'club' });
    expect(resolvePaceBand(null, null, null)).toEqual({ secPerKm: 2, source: 'default' });
  });
  it('the default is ±2 s/km, and today (flag off) is still ±10', () => {
    expect(DEFAULT_PACE_BAND_SEC).toBe(2);
    expect(DEFAULT_TOLERANCES.paceSec).toBe(10);
  });
  it('0 is a setting, not "unset"; garbage is unset', () => {
    expect(resolvePaceBand(0, 6, 8)).toEqual({ secPerKm: 0, source: 'trainee' });
    expect(resolvePaceBand(NaN, -1, 8)).toEqual({ secPerKm: 8, source: 'club' });
  });
  it('parseBandBody: whole 0..30 or null', () => {
    expect(parseBandBody({ secPerKm: 3 })).toEqual({ secPerKm: 3 });
    expect(parseBandBody({ secPerKm: null })).toEqual({ secPerKm: null });
    for (const bad of [{ secPerKm: 2.5 }, { secPerKm: -1 }, { secPerKm: 31 }, { secPerKm: '3' }, {}, null]) expect(parseBandBody(bad)).toBeUndefined();
  });
});

describe('who may write which layer (pure)', () => {
  const c = (x: Partial<Caller>) => ({ athleteId: uid(), isStaff: false, isSuperUser: false, ...x });
  it('club: admin or owner only — a coach is staff but not admin', () => {
    expect(mayWriteClubBand(c({ isSuperUser: true }))).toBe(true);
    expect(mayWriteClubBand(c({ isStaff: true, role: 'admin' }))).toBe(true);
    expect(mayWriteClubBand(c({ isStaff: true, role: 'coach' }))).toBe(false);
    expect(mayWriteClubBand(c({ role: 'runner' }))).toBe(false);
  });
  it('pack: that pack\'s leader or staff', () => {
    expect(mayWritePackBand(c({ athleteId: LEADER }), [LEADER])).toBe(true);
    expect(mayWritePackBand(c({ athleteId: OTHER_LEADER }), [LEADER])).toBe(false);
    expect(mayWritePackBand(c({ isStaff: true, role: 'academy_coach' }), [])).toBe(true);
  });
  it('trainee: their academy coach or the manager line; another academy coach no, a club coach no (ROLE-AUDIT S4)', () => {
    expect(mayWriteTraineeBand(c({ athleteId: COACH, isStaff: true, role: 'academy_coach' }), [COACH])).toBe(true);
    expect(mayWriteTraineeBand(c({ athleteId: OTHER_COACH, isStaff: true, role: 'academy_coach' }), [COACH])).toBe(false);
    // 22.12: a club coach is staff but the academy is not theirs (was true until ROLE-AUDIT S4).
    expect(mayWriteTraineeBand(c({ isStaff: true, role: 'coach' }), [])).toBe(false);
    expect(mayWriteTraineeBand(c({ roles: ['runner', 'academy_manager'] }), [])).toBe(true);
    expect(mayWriteTraineeBand(c({ athleteId: LEADER }), [])).toBe(false);
  });
  it('trainee (ROLE-AUDIT S4): allowed and denied roles', () => {
    // allowed
    expect(mayWriteTraineeBand(c({ isSuperUser: true }), [])).toBe(true);
    expect(mayWriteTraineeBand(c({ isStaff: true, role: 'admin' }), [])).toBe(true);
    expect(mayWriteTraineeBand(c({ isStaff: true, role: 'coach', roles: ['coach', 'admin'] }), [])).toBe(true);
    expect(mayWriteTraineeBand(c({ isStaff: true, role: 'coach', roles: ['coach', 'academy_coach'], athleteId: COACH }), [COACH])).toBe(true);
    // denied: a club coach even when paired (the pairing alone is not the academy role), even with every other id
    expect(mayWriteTraineeBand(c({ athleteId: HEAD_COACH, isStaff: true, role: 'coach' }), [HEAD_COACH])).toBe(false);
    expect(mayWriteTraineeBand(c({ athleteId: HEAD_COACH, isStaff: true, role: 'coach', roles: ['coach'] }), [COACH, HEAD_COACH])).toBe(false);
    // denied: an academy coach with no athlete row, and a self-pair (bad data) never lets the trainee write their own
    expect(mayWriteTraineeBand(c({ athleteId: null, isStaff: true, role: 'academy_coach' }), [COACH])).toBe(false);
    expect(mayWriteTraineeBand(c({ athleteId: RUNNER, isStaff: true, role: 'academy_coach' }), [RUNNER], RUNNER)).toBe(false);
    expect(isTraineeBandManager(c({ isStaff: true, role: 'coach' }))).toBe(false);
    expect(isTraineeBandManager(c({ roles: ['academy_manager'] }))).toBe(true);
  });
});

describe('scoring — flag off is exactly today', () => {
  it('flag off: the club tolerances for everyone, and the band table is never read', async () => {
    flagOn.current = false;
    db.tables.pace_band_settings.push({ scope: 'trainee', scope_key: RUNNER, sec_per_km: 3 });
    const before = db.log.length;
    const forAthlete = await paceBandTolerancesFor(db.client, DEFAULT_TOLERANCES, [RUNNER, LEADER]);
    expect(forAthlete(RUNNER)).toBe(DEFAULT_TOLERANCES);
    expect(forAthlete(LEADER).paceSec).toBe(10);
    expect(db.log.slice(before).filter((q) => q.table === 'pace_band_settings')).toHaveLength(0);
  });

  it('flag on: each runner gets their resolved band; distance / duration / HR untouched', async () => {
    db.tables.pace_band_settings.push(
      { scope: 'club', scope_key: 'club', sec_per_km: 6 },
      { scope: 'pack', scope_key: PACK, sec_per_km: 4 },
      { scope: 'trainee', scope_key: RUNNER, sec_per_km: 3 },
    );
    const forAthlete = await paceBandTolerancesFor(db.client, DEFAULT_TOLERANCES, [RUNNER, LEADER, OTHER_LEADER, COACH]);
    expect(forAthlete(RUNNER)).toEqual({ ...DEFAULT_TOLERANCES, paceSec: 3 });
    expect(forAthlete(LEADER).paceSec).toBe(4);
    expect(forAthlete(OTHER_LEADER).paceSec).toBe(6);
    expect(forAthlete(COACH).paceSec).toBe(6);
  });

  it('flag on before 416 is pasted: the default 2 for everyone', async () => {
    seed(SCHEMA_PRE_416);
    const forAthlete = await paceBandTolerancesFor(db.client, DEFAULT_TOLERANCES, [RUNNER]);
    expect(forAthlete(RUNNER).paceSec).toBe(2);
  });

  it('the same run grades identically with the flag-off tolerances and with ±10 — and differently at ±2', async () => {
    const fx = JSON.parse(readFileSync('scripts/fixtures/pace-band-replay.fixture.json', 'utf8')) as ReplayInput;
    const plans = new Map(fx.plans.map((p) => [p.id, p.parsed_workouts]));
    flagOn.current = false;
    const off = await paceBandTolerancesFor(db.client, DEFAULT_TOLERANCES, fx.athletes.map((a) => a.id));
    const viaFlagOff = summariesFromRows(fx.activities, fx.matches, plans, off);
    const today = summariesFromRows(fx.activities, fx.matches, plans, DEFAULT_TOLERANCES);
    expect(viaFlagOff).toEqual(today);
    const tight = summariesFromRows(fx.activities, fx.matches, plans, { ...DEFAULT_TOLERANCES, paceSec: 2 });
    expect(tight).not.toEqual(today);
  });
});

describe('GET /api/pace-band', () => {
  it('your own band and where it came from', async () => {
    db.tables.pace_band_settings.push({ scope: 'pack', scope_key: PACK, sec_per_km: 4 });
    const r = await get();
    expect(r).toMatchObject({ status: 200, body: { athleteId: RUNNER, secPerKm: 4, source: 'pack', packId: PACK, layers: { trainee: null, pack: 4, club: null }, defaultSecPerKm: 2 } });
  });
  it('nothing set → default 2', async () => {
    expect((await get()).body).toMatchObject({ secPerKm: 2, source: 'default' });
  });
  it('someone else\'s: staff yes, a runner 403; no session 401; flag off 404; bad id 400', async () => {
    expect((await get(`?athleteId=${LEADER}`)).status).toBe(403);
    expect((await get('', {})).status).toBe(401);
    as({ athleteId: COACH, isStaff: true, role: 'academy_coach' });
    expect((await get(`?athleteId=${RUNNER}`)).status).toBe(200);
    expect((await get('?athleteId=nope')).status).toBe(400);
    expect((await get(`?athleteId=${uid()}`)).status).toBe(404);
    flagOn.current = false;
    expect(await get()).toMatchObject({ status: 404, body: { code: 'feature_off' } });
  });
});

describe('PUT /api/pace-band/club — admin only', () => {
  it('an admin sets and clears it', async () => {
    as({ athleteId: ADMIN, isStaff: true, role: 'admin' });
    expect(await putClub({ secPerKm: 3 })).toMatchObject({ status: 200, body: { scope: 'club', secPerKm: 3 } });
    expect(db.tables.pace_band_settings).toEqual([expect.objectContaining({ scope: 'club', scope_key: 'club', sec_per_km: 3, updated_by: ADMIN })]);
    await putClub({ secPerKm: null });
    expect(db.tables.pace_band_settings).toHaveLength(0);
  });
  it('a coach 403, a runner 403, no session 401, bad body 400, view-as 403, flag off 404', async () => {
    as({ athleteId: HEAD_COACH, isStaff: true, role: 'coach' });
    expect((await putClub({ secPerKm: 3 })).body.code).toBe('admin_required');
    as({ athleteId: RUNNER });
    expect((await putClub({ secPerKm: 3 })).status).toBe(403);
    expect((await putClub({ secPerKm: 3 }, {})).status).toBe(401);
    as({ athleteId: ADMIN, isStaff: true, role: 'admin' });
    expect(await putClub({ secPerKm: 2.5 })).toMatchObject({ status: 400, body: { code: 'invalid_band' } });
    as({ athleteId: ADMIN, isStaff: true, role: 'admin', viewingAsBy: ADMIN });
    expect(await putClub({ secPerKm: 3 })).toMatchObject({ status: 403, body: { code: 'view_as' } });
    as({ athleteId: ADMIN, isStaff: true, role: 'admin' });
    flagOn.current = false;
    expect((await putClub({ secPerKm: 3 })).status).toBe(404);
    expect(db.tables.pace_band_settings).toHaveLength(0);
  });
  it('before 416: 503 unavailable', async () => {
    seed(SCHEMA_PRE_416);
    as({ athleteId: ADMIN, isStaff: true, role: 'admin' });
    expect(await putClub({ secPerKm: 3 })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('PUT /api/pace-band/pack/:id — that pack\'s leader or staff', () => {
  it('the pack\'s own leader sets it; GET shows it beside the club value', async () => {
    as({ athleteId: LEADER });
    expect((await putPack(PACK, { secPerKm: 5 })).status).toBe(200);
    expect(await getPack(PACK)).toMatchObject({ status: 200, body: { secPerKm: 5, clubSecPerKm: null, name: 'Group 2' } });
  });
  it('another pack\'s leader 403, a runner 403, staff yes, unknown pack 404, view-as 403', async () => {
    as({ athleteId: OTHER_LEADER });
    expect((await putPack(PACK, { secPerKm: 5 })).status).toBe(403);
    as({ athleteId: RUNNER });
    expect((await putPack(PACK, { secPerKm: 5 })).status).toBe(403);
    as({ athleteId: COACH, isStaff: true, role: 'academy_coach' });
    expect((await putPack(PACK, { secPerKm: 5 })).status).toBe(200);
    expect((await putPack(uid(), { secPerKm: 5 })).status).toBe(404);
    as({ athleteId: LEADER, viewingAsBy: ADMIN });
    expect((await putPack(PACK, { secPerKm: 1 })).body.code).toBe('view_as');
    expect(db.tables.pace_band_settings.map((r) => r.sec_per_km)).toEqual([5]);
  });
});

describe('PUT /api/pace-band/trainee/:id — their coach or staff', () => {
  it('the trainee\'s own coach sets it, and it wins over the pack', async () => {
    db.tables.pace_band_settings.push({ scope: 'pack', scope_key: PACK, sec_per_km: 5 });
    as({ athleteId: COACH, isStaff: true, role: 'academy_coach' });
    expect((await putTrainee(RUNNER, { secPerKm: 1 })).status).toBe(200);
    as({ athleteId: RUNNER });
    expect((await get()).body).toMatchObject({ secPerKm: 1, source: 'trainee', layers: { trainee: 1, pack: 5 } });
  });
  it('another academy coach 403, a pack leader 403, the trainee themself 403, a club coach 403 (ROLE-AUDIT S4)', async () => {
    as({ athleteId: OTHER_COACH, isStaff: true, role: 'academy_coach' });
    expect((await putTrainee(RUNNER, { secPerKm: 1 })).body.code).toBe('not_your_trainee');
    as({ athleteId: LEADER });
    expect((await putTrainee(RUNNER, { secPerKm: 1 })).status).toBe(403);
    as({ athleteId: RUNNER });
    expect((await putTrainee(RUNNER, { secPerKm: 1 })).status).toBe(403);
    as({ athleteId: HEAD_COACH, isStaff: true, role: 'coach' });
    expect((await putTrainee(RUNNER, { secPerKm: 1 })).body.code).toBe('not_your_trainee');
    expect(db.tables.pace_band_settings).toHaveLength(0);
    as({ athleteId: ADMIN, isStaff: true, role: 'admin' });
    expect((await putTrainee(RUNNER, { secPerKm: 1 })).status).toBe(200);
    expect((await putTrainee(RUNNER, { secPerKm: 99 })).status).toBe(400);
    expect((await putTrainee(uid(), { secPerKm: 1 })).status).toBe(404);
  });
});

describe('replay (fixtures, no DB)', () => {
  it('grades every planned run twice and counts what changed', () => {
    const fx = JSON.parse(readFileSync('scripts/fixtures/pace-band-replay.fixture.json', 'utf8')) as ReplayInput;
    const r = replayPaceBand(fx);
    expect(r.todaySecPerKm).toBe(10);
    expect(r.totals.runs).toBe(fx.matches.length);
    expect(r.totals.verdictChanged).toBe(r.runners.reduce((n, x) => n + x.verdictChanged, 0));
    expect(r.packs.reduce((n, p) => n + p.runs, 0)).toBe(r.totals.runs);
    // A tighter band never puts MORE runs on target, and never raises a score.
    expect(r.totals.afterOnTarget).toBeLessThanOrEqual(r.totals.beforeOnTarget);
    for (const run of r.runners.flatMap((x) => x.detail)) expect(run.after.score ?? 0).toBeLessThanOrEqual(run.before.score ?? 0);
    // The fixture's layers: pack Group 3 = 5, one trainee = 4, the rest default 2.
    const sources = new Set(r.runners.map((x) => `${x.band.source}:${x.band.secPerKm}`));
    expect(sources).toEqual(new Set(['default:2', 'pack:5', 'trainee:4']));
    // --club 10 with no pack/trainee rows = today's grading exactly.
    const same = replayPaceBand({ ...fx, bandRows: [], clubOverride: 10 });
    expect(same.totals.verdictChanged).toBe(0);
    expect(same.totals.afterAvg).toBe(same.totals.beforeAvg);
  });
});
