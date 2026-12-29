import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { BASELINE_PROTOCOL, thresholdFromRace } from '@/lib/academy/coach-baseline';
import { sessionGlance, fromLibrarySteps } from '@/lib/academy/book-steps';
import type { LibraryStep } from '@/lib/academy/library';

/**
 * The routes of the coach's baseline build (Ofer, 2026-10-20): the baseline in טופס התאמה,
 * the manual zones, the band's "מה זה אומר", and the whole group week for one trainee.
 */

const TRAINEE = uid();
const COACH = uid();
const MANAGER = uid();
const BAND = uid();

let db: ReturnType<typeof createMemoryDb>;
/** Reads and writes of the tests table that answer a timeout and change nothing. */
let failWrites: string[] = [];
let decisionsDown = false;
const timedOut = () => {
  const q: Record<string, unknown> = { select: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) };
  q.eq = q.neq = q.lt = q.in = q.order = () => q;
  return q;
};
const client = {
  from: (t: string) => new Proxy(db.client.from(t), {
    get: (o, k) => {
      if (t === 'academy_tests' && failWrites.includes(String(k))) return timedOut;
      const v = (o as unknown as Record<PropertyKey, unknown>)[k];
      return typeof v === 'function' ? v.bind(o) : v;
    },
  }),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));

let caller: Record<string, unknown> = { athleteId: COACH, isStaff: true, isSuperUser: false, role: 'academy_coach' };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/pairing-server')>()),
  mayCoach: async (c: { athleteId: string }, id: string) => id === TRAINEE && c.athleteId !== TRAINEE,
  requireTraineeAccess: async (_r: Request, id: string) => (id === TRAINEE && caller.athleteId !== TRAINEE
    ? { denied: null, caller, pair: null }
    : { denied: new Response('no', { status: 403 }), caller, pair: null }),
  requireAcademyManager: async () => (caller.athleteId === MANAGER
    ? { denied: null, caller }
    : { denied: new Response('no', { status: 403 }), caller }),
}));
// The decisions read embeds the coach's name, which the in-memory db does not draw: read the rows straight.
vi.mock('@/lib/academy/coach-tools-server', async (orig) => {
  const real = await orig<typeof import('@/lib/academy/coach-tools-server')>();
  return {
    ...real,
    loadDecisions: async (_s: unknown, ids: string[], opts?: { orThrow?: boolean }) => (decisionsDown ? real.loadDecisions({ from: timedOut } as never, ids, opts) : {
      stored: true,
      rows: db.tables.academy_coach_decisions.filter((r) => ids.includes(r.athlete_id as string)).map((r) => ({
        athleteId: r.athlete_id, kind: r.kind, action: r.action, basisTestDate: r.basis_test_date, weekStart: r.week_start,
        changes: r.changes, createdAt: r.created_at, reason: null,
      })),
    }),
  };
});

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'name', 'academy_intake', 'academy_band_id', 'coach_id', 'is_academy', 'status', 'garmin_auth'],
  academy_bands: ['id', 'name', 'band_number', 'active', 'pace_profile', 'goal', 'updated_at'],
  academy_candidates: ['id', 'athlete_id', 'created_at'],
  academy_characterizations: ['candidate_id', 'goal_type', 'available_days'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status', 'notes', 'author_id', 'approved_by', 'approved_at', 'updated_at'],
  academy_coach_decisions: ['id', 'athlete_id', 'coach_id', 'kind', 'action', 'basis_test_date', 'week_start', 'changes', 'evidence', 'created_at'],
};

const { COACH_ID } = await import('@/lib/constants');
const { loadThresholdSources } = await import('@/lib/academy/book-server');
const setup = await import('@/app/api/academy/trainee-setup/route');
const zones = await import('@/app/api/academy/zones/route');
const bands = await import('@/app/api/academy/bands/route');

const req = (url: string, method = 'GET', body?: unknown) =>
  new Request(`http://x${url}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });

beforeEach(() => {
  failWrites = [];
  decisionsDown = false;
  db = createMemoryDb({ schema: SCHEMA, unique: { academy_tests: [['athlete_id', 'test_date', 'protocol']] }, defaults: { academy_coach_decisions: () => ({ id: uid(), created_at: new Date().toISOString() }) } } as never);
  caller = { athleteId: COACH, isStaff: true, isSuperUser: false, role: 'academy_coach' };
  db.tables.athletes.push({
    id: TRAINEE, name: 'Roni Gur', coach_id: COACH_ID, is_academy: true, status: 'active', garmin_auth: null, academy_band_id: BAND,
    academy_intake: { focus: 'רק תכנית אימון און ליין ומעקב', sheet_results: { '5k': 1200, '10k': 2520, hm: 5520, m: 12600 } },
  });
  db.tables.academy_bands.push({ id: BAND, name: 'דבוקה 4', band_number: 4, active: true, goal: 'מרתון חזק עם רצון לסאב 3', pace_profile: { marathonGoal: 'SUB 3:00' } });
});

describe('טופס התאמה — the baseline', () => {
  it('is listed as missing until set, and prefilled from the file', async () => {
    const res = await setup.GET(req(`/api/academy/trainee-setup?athleteId=${TRAINEE}`));
    const body = await res.json();
    expect(body.missing).toContain('baseline');
    expect(body.suggestion).toMatchObject({ pick: '10k', sec: 2520 });
    expect(body.bands[0].description).toBeNull();
  });

  it('saves one row, protocol coach_baseline, as its 30-minute equivalent; a second save replaces it', async () => {
    let res = await setup.PUT(req('/api/academy/trainee-setup', 'PUT', { athleteId: TRAINEE, baseline: { distance: '10k', sec: 2520, origin: 'sheet' } }));
    expect(res.status).toBe(200);
    res = await setup.PUT(req('/api/academy/trainee-setup', 'PUT', { athleteId: TRAINEE, baseline: { distance: '5k', sec: 1200, origin: 'race' } }));
    expect(res.status).toBe(200);
    const rows = db.tables.academy_tests.filter((r) => r.athlete_id === TRAINEE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ protocol: BASELINE_PROTOCOL, duration_sec: 1800, status: 'approved', author_id: COACH });
    expect(Math.round(1800 / ((rows[0].distance_m as number) / 1000))).toBe(thresholdFromRace(5, 1200));
    const body = await (await setup.GET(req(`/api/academy/trainee-setup?athleteId=${TRAINEE}`))).json();
    expect(body.missing).not.toContain('baseline');
    expect(body.baseline.source).toMatchObject({ distance: '5k', sec: 1200, origin: 'race' });
  });

  it('refuses an impossible result, and the trainee themself', async () => {
    expect((await setup.PUT(req('/api/academy/trainee-setup', 'PUT', { athleteId: TRAINEE, baseline: { distance: '10k', sec: 600 } }))).status).toBe(400);
    caller = { athleteId: TRAINEE, isStaff: false, isSuperUser: false, role: 'runner' };
    expect((await setup.PUT(req('/api/academy/trainee-setup', 'PUT', { athleteId: TRAINEE, baseline: { distance: '10k', sec: 2520 } }))).status).toBe(403);
  });

  describe('replacing one that is there', () => {
    const OLD = { id: 'old', athlete_id: TRAINEE, test_date: '2026-09-01', protocol: BASELINE_PROTOCOL, duration_sec: 1800, distance_m: 7000, excluded_reason: null, status: 'approved', notes: null };
    const save = (baseline: unknown) => setup.PUT(req('/api/academy/trainee-setup', 'PUT', { athleteId: TRAINEE, baseline }));
    const rows = () => db.tables.academy_tests.filter((r) => r.athlete_id === TRAINEE);
    const inForce = async () => (await loadThresholdSources(client as never, [TRAINEE]))[TRAINEE]?.sec;
    beforeEach(() => { db.tables.academy_tests.push({ ...OLD }); vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it('a value that is refused leaves it', async () => {
      expect((await save({ distance: '10k', sec: 600 })).status).toBe(400);
      expect(rows()).toEqual([OLD]);
    });

    it('a save that fails leaves it, and says so', async () => {
      failWrites = ['insert', 'upsert'];
      expect((await save({ distance: '5k', sec: 1200, origin: 'race' })).status).toBe(500);
      expect(rows()).toEqual([OLD]);
    });

    it('the new one is in force even while the old one is still there', async () => {
      failWrites = ['delete'];
      expect((await save({ distance: '5k', sec: 1200, origin: 'race' })).status).toBe(200);
      expect(rows()).toHaveLength(2);
      expect(await inForce()).toBe(thresholdFromRace(5, 1200));
      const read = await (await setup.GET(req(`/api/academy/trainee-setup?athleteId=${TRAINEE}`))).json();
      expect(read.baseline.source).toMatchObject({ distance: '5k', sec: 1200 });
      // The next save clears what was left.
      failWrites = [];
      expect((await save({ distance: '10k', sec: 2520, origin: 'race' })).status).toBe(200);
      expect(rows()).toHaveLength(1);
    });

    it('clearing it removes it; a clear that fails says so', async () => {
      failWrites = ['delete'];
      expect((await save(null)).status).toBe(500);
      expect(rows()).toEqual([OLD]);
      failWrites = [];
      expect((await save(null)).status).toBe(200);
      expect(rows()).toEqual([]);
    });
  });

  it('is not needed once there is an approved 30-minute test', async () => {
    db.tables.academy_tests.push({ id: uid(), athlete_id: TRAINEE, test_date: '2026-09-19', protocol: '30min', duration_sec: 1800, distance_m: 6500, excluded_reason: null, status: 'approved' });
    const body = await (await setup.GET(req(`/api/academy/trainee-setup?athleteId=${TRAINEE}`))).json();
    expect(body.tested).toBe(true);
    expect(body.missing).not.toContain('baseline');
  });
});

describe('/api/academy/zones', () => {
  beforeEach(() => {
    db.tables.academy_tests.push({ id: uid(), athlete_id: TRAINEE, test_date: '2026-10-20', protocol: BASELINE_PROTOCOL, duration_sec: 1800, distance_m: 7287, excluded_reason: null, status: 'approved' });
  });

  it('suggests every zone from the baseline, then keeps a manual one, then resets it', async () => {
    let body = await (await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).json();
    expect(body.basis).toBe('coach');
    expect(body.zones.map((z: { zone: string }) => z.zone)).toEqual(['easy', 'marathon_pace', 'tempo', 'threshold', 'interval', 'sprint']);
    expect(body.zones.every((z: { suggested: number; set: null }) => z.suggested > 0 && z.set === null)).toBe(true);

    expect((await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: { tempo: 257 } }))).status).toBe(200);
    body = await (await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).json();
    expect(body.zones.find((z: { zone: string }) => z.zone === 'tempo').set).toBe(257);

    await new Promise((r) => setTimeout(r, 5));
    expect((await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: {} }))).status).toBe(200);
    body = await (await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).json();
    expect(body.zones.find((z: { zone: string }) => z.zone === 'tempo').set).toBeNull();
  });

  it('a new approved test clears them and says so', async () => {
    await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: { tempo: 257 } }));
    db.tables.academy_tests.push({ id: uid(), athlete_id: TRAINEE, test_date: '2026-10-25', protocol: '30min', duration_sec: 1800, distance_m: 7400, excluded_reason: null, status: 'approved' });
    const body = await (await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).json();
    expect(body.basis).toBe('test');
    expect(body.zones.find((z: { zone: string }) => z.zone === 'tempo').set).toBeNull();
    expect(body.lapsed).toMatchObject({ since: '2026-10-25', zones: { tempo: 257 } });
  });

  it('the tests or the paces set by hand not read: an error, never "none", and nothing is saved over them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: { tempo: 257 } }));
    for (const down of [() => { decisionsDown = true; }, () => { decisionsDown = false; failWrites = ['select']; }]) {
      down();
      expect((await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).status).toBe(500);
      expect((await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: { easy: 330 } }))).status).toBe(500);
    }
    expect(db.tables.academy_coach_decisions.map((r) => r.changes)).toEqual([{ zones: { tempo: 257 } }]);
    vi.mocked(console.error).mockRestore();
  });

  describe('with a pace update in force', () => {
    type Row = { zone: string; suggested: number; set: number | null };
    const get = async () => (await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).json() as Promise<{ zones: Row[]; update?: { changes: object; fromWeek: string; zones: Record<string, number> } }>;
    const put = async (set: Record<string, number>) => { const res = await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: set })); expect(res.status).toBe(200); return (await res.json()).zones; };
    const suggested = async (zone: string) => (await get()).zones.find((z) => z.zone === zone)!.suggested;
    const rows = () => db.tables.academy_coach_decisions.filter((r) => r.action === 'zones').length;
    const update = (changes: object, week = '2026-10-25') => db.tables.academy_coach_decisions.push({ id: uid(), athlete_id: TRAINEE, coach_id: COACH, kind: 'pace', action: 'apply', basis_test_date: '2026-10-20', week_start: week, changes, evidence: {}, created_at: '2026-10-24T09:00:00Z' });

    it('a zone that was opened and saved at the pace GET gave is not set by hand: nothing is written, and the update stays on the runs', async () => {
      update({ reps: -10 });
      const before = await get(), interval = await suggested('interval');
      expect(await put({ interval })).toEqual({});
      expect(rows()).toBe(0);
      expect(await get()).toEqual(before);
      const { applyPaceAdjust, adjustInWeek } = await import('@/lib/academy/coach-tools'), { loadDecisions } = await import('@/lib/academy/coach-tools-server');
      const run = { dayOfWeek: 2, name: 'x', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetZone: 'interval', targetPaceMinPerKm: interval - 6, targetPaceMaxPerKm: interval + 6 }] };
      const { rows: decided } = await loadDecisions(client as never, [TRAINEE]);
      expect(applyPaceAdjust(run as never, 247, adjustInWeek(decided, '2026-10-20', '2026-10-25')).steps[0].targetPaceMinPerKm).toBe(interval - 16);
    });

    it('beside a zone that was edited it is left out, and the edited one is kept; saved again, no other row', async () => {
      update({ reps: -10 });
      const interval = await suggested('interval');
      expect(await put({ interval, tempo: 257 })).toEqual({ tempo: 257 });
      expect(rows()).toBe(1);
      expect(await put({ tempo: 257 })).toEqual({ tempo: 257 });
      expect(await put({ tempo: 257, interval })).toEqual({ tempo: 257 });
      expect(rows()).toBe(1);
      // One that is set by hand can be put at the suggested pace, and taken off.
      const tempo = await suggested('tempo');
      expect(await put({ tempo })).toEqual({ tempo });
      await new Promise((r) => setTimeout(r, 5));
      expect(await put({})).toEqual({});
      expect(rows()).toBe(3);
    });

    it('PUT names the zones it left on the update, and the way to hold one works', async () => {
      update({ reps: -10 });
      const send = async (set: Record<string, number>) => (await zones.PUT(req('/api/academy/zones', 'PUT', { athleteId: TRAINEE, zones: set }))).json();
      const interval = await suggested('interval'), easy = await suggested('easy');
      expect(await send({ interval, easy })).toEqual({ ok: true, zones: {}, followsUpdate: ['interval'] });
      expect(await send({ interval: 225 })).toEqual({ ok: true, zones: { interval: 225 } });
      await new Promise((r) => setTimeout(r, 5));
      expect(await send({ interval })).toEqual({ ok: true, zones: { interval } });
    });

    it('one update in force and one from a later week: the paces of this week are given beside the later ones', async () => {
      const interval = await suggested('interval');
      update({ reps: -5 }, '2020-01-05');
      expect((await get()).update).not.toHaveProperty('thisWeek');
      update({ reps: -5 }, '2999-01-06');
      const said = (await get()).update as unknown as { fromWeek: string; zones: Record<string, number>; thisWeek: Record<string, number> };
      expect([said.fromWeek, said.zones.interval, said.thisWeek.interval]).toEqual(['2999-01-06', interval - 10, interval - 5]);
      update({ reps: 10 }, '2999-01-06');
      expect((await get()).update).toMatchObject({ changes: {}, zones: {}, thisWeek: { interval: interval - 5 } });
    });

    it('GET says it in a field of its own; the fields the apps know are as they were', async () => {
      const without = await get();
      expect(Object.keys(without)).toEqual(['basis', 'basisDate', 'thresholdSec', 'stored', 'zones', 'lapsed']);
      update({ reps: -10 });
      const { update: said, ...rest } = await get();
      expect(rest).toEqual(without);
      const now = Object.fromEntries(without.zones.filter((z) => ['interval', 'sprint'].includes(z.zone)).map((z) => [z.zone, z.suggested - 10]));
      expect(said).toEqual({ changes: { reps: -10 }, fromWeek: '2026-10-25', zones: now });
      // Set by hand, the zone is at that pace and at no other.
      await put({ interval: 225 });
      expect((await get()).update?.zones).toEqual({ sprint: now.sprint });
    });
  });

  it('is closed to the trainee and to strangers', async () => {
    caller = { athleteId: TRAINEE, isStaff: false, isSuperUser: false, role: 'runner' };
    expect((await zones.GET(req(`/api/academy/zones?athleteId=${TRAINEE}`))).status).toBe(403);
    caller = { athleteId: COACH, isStaff: true, isSuperUser: false, role: 'academy_coach' };
    expect((await zones.GET(req(`/api/academy/zones?athleteId=${uid()}`))).status).toBe(403);
  });
});

describe('PATCH /api/academy/bands — "מה זה אומר"', () => {
  it('the manager sets it, merged into pace_profile; clearing removes the key only', async () => {
    caller = { athleteId: MANAGER, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_manager'] };
    let res = await bands.PATCH(req('/api/academy/bands', 'PATCH', { bandId: BAND, description: '  מרתון חזק עם רצון לסאב 3  ' }));
    expect(res.status).toBe(200);
    expect(db.tables.academy_bands[0].pace_profile).toEqual({ marathonGoal: 'SUB 3:00', description: 'מרתון חזק עם רצון לסאב 3' });
    res = await bands.PATCH(req('/api/academy/bands', 'PATCH', { bandId: BAND, description: null }));
    expect(res.status).toBe(200);
    expect(db.tables.academy_bands[0].pace_profile).toEqual({ marathonGoal: 'SUB 3:00' });
  });
  it('a coach cannot', async () => {
    expect((await bands.PATCH(req('/api/academy/bands', 'PATCH', { bandId: BAND, description: 'x' }))).status).toBe(403);
  });
});

describe('the book entry at a glance', () => {
  const STEPS: LibraryStep[] = [
    { type: 'warmup', durationType: 'time', durationValue: 900, intensity: { fastPct: 80, slowPct: 72 } },
    {
      type: 'interval', repeatCount: 5, durationType: 'distance', durationValue: 0,
      repeatSteps: [
        { type: 'interval', durationType: 'distance', durationValue: 1000, intensity: { fastPct: 102, slowPct: 98 } },
        { type: 'rest', durationType: 'time', durationValue: 120 },
      ],
    },
    { type: 'cooldown', durationType: 'time', durationValue: 600, intensity: { fastPct: 80, slowPct: 72 } },
  ] as never;

  it('totals, warm-up, the main set at the trainee\'s pace, recoveries, cool-down', () => {
    const model = fromLibrarySteps(STEPS)!;
    expect(model).not.toBeNull();
    const g = sessionGlance(model, 247);
    expect(g.warmup?.durationSec).toBe(900);
    expect(g.cooldown?.durationSec).toBe(600);
    expect(g.main).toMatchObject({ count: 5, work: { measure: 'distance', value: 1000 }, paceSec: 247 });
    expect(g.recovery).toMatchObject({ length: { measure: 'time', value: 120 }, count: 4 });
    expect(g.total.durationSec).toBeGreaterThan(900 + 600 + 5 * 247);
    expect(g.total.distanceM).toBeGreaterThan(5000);
  });

  it('a manual zone moves the main set\'s pace; editing the draft never touches the library row', () => {
    const row = JSON.parse(JSON.stringify(STEPS));
    const model = fromLibrarySteps(row)!;
    const edited = model.map((s) => (s.kind === 'reps' ? { ...s, count: 6 } : s));
    expect(sessionGlance(edited, 247, { zones: { threshold: 240 } }).main).toMatchObject({ count: 6, paceSec: 240 });
    expect(row).toEqual(STEPS);
  });
});
