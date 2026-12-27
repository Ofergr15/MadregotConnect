import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shiftDate } from '@/lib/academy/load';
import { weekStartOf, type LoadRow } from '@/lib/academy/pmc';
import { buildReadinessInputs } from '@/lib/academy/readiness-board';
import type { ReadinessRead } from '@/lib/academy/readiness-server';

/**
 * GET /api/academy/readiness — C1 (every trainee) and C2 (one trainee).
 *
 * What only the route can get wrong: C1 is staff-only and scoped like the coach tools (a
 * coach sees their own trainees, nobody else's), C2 is on the 1:1 line (`mayCoach`) and
 * not the trainee's own view, the projection prices THIS week's rest and NEXT week, and
 * the pace suggestion comes from the coach tools with the readiness already read.
 */

const israelDay = (offset = 0) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};
const TODAY = israelDay();

const resolveVerifiedCaller = vi.fn();
const requireCallerForAthlete = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  requireCallerForAthlete: (r: Request, id: string) => requireCallerForAthlete(r, id),
}));
// Coach C1 has Yoav and Shahar; coach C2 has Michal. The manager sees everyone.
const PAIRS: Record<string, string[]> = { c1: ['yoav', 'shahar'], c2: ['michal'] };
vi.mock('@/lib/academy/pairing-server', () => ({
  visibleTraineeIds: async (c: { athleteId: string; isManager?: boolean }, req: Request) =>
    (c.isManager && new URL(req.url).searchParams.get('scope') !== 'coach' ? null : new Set(PAIRS[c.athleteId] ?? [])),
  mayCoach: async (c: { athleteId: string; isManager?: boolean }, id: string) => c.athleteId === id || !!c.isManager || (PAIRS[c.athleteId] ?? []).includes(id),
}));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => ['yoav', 'shahar', 'michal'] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
let seesPain = true;
vi.mock('@/lib/feedback/pain-server', () => ({ callerMaySeePain: async () => (seesPain ? 'staff' : null) }));

const steady = (load: number, days = 120): LoadRow[] =>
  Array.from({ length: days }, (_, i) => ({ date: shiftDate(TODAY, -days + i), load, source: 'pace' as const }));
const highRhr = Array.from({ length: 31 }, (_, i) => ({ date: shiftDate(TODAY, i - 30), resting_hr: i >= 28 ? 60 : 46 + (i % 5) }));
function read(name: string, rows: LoadRow[], extra: Partial<Parameters<typeof buildReadinessInputs>[0]> = {}): ReadinessRead {
  const { inputs, series } = buildReadinessInputs({ rows, nights: [], feedback: [], today: TODAY, ...extra });
  return { inputs, series, rows: rows.map(r => ({ ...r, athleteId: name, activityId: `${name}${r.date}` })), name, gender: 'male', isAcademy: true, active: true };
}
const READS: Record<string, ReadinessRead> = {
  // A huge last week on a modest base, and three high mornings: very tired + RHR.
  yoav: read('Yoav Cohen', [...steady(40, 113), ...Array.from({ length: 7 }, (_, i) => ({ date: shiftDate(TODAY, -7 + i), load: 260, source: 'pace' as const }))], { nights: highRhr }),
  shahar: read('Shahar Glazner', steady(50)),
  michal: read('Michal Raz', steady(45)),
};
const loadReadinessInputs = vi.fn(async (_db: unknown, ids: string[], _today: string, _o?: { write?: boolean }) =>
  Object.fromEntries(ids.filter(id => READS[id]).map(id => [id, READS[id]])));
vi.mock('@/lib/academy/readiness-server', () => ({
  loadReadinessInputs: (...a: Parameters<typeof loadReadinessInputs>) => loadReadinessInputs(...a),
  loadWeekCounts: async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { done: 3, planned: 5 }])),
}));
let testsFail = false;
const plannedLoads = vi.fn();
vi.mock('@/lib/academy/load-server', () => ({
  loadTestsFor: async (_: unknown, ids: string[], onUnread?: () => void) => { if (testsFail) { onUnread?.(); return {}; } return Object.fromEntries(ids.map(id => [id, [{ date: '2026-01-01', thresholdSec: 252 }]])); },
  plannedLoads: (...a: unknown[]) => plannedLoads(...a),
}));
const buildCoachTools = vi.fn();
vi.mock('@/lib/academy/coach-tools-build', () => ({ buildCoachTools: (...a: unknown[]) => buildCoachTools(...a) }));

const { GET } = await import('@/app/api/academy/readiness/route');
const get = (q = '') => GET(new Request(`http://x/api/academy/readiness${q}`));

const staff = (athleteId: string, extra: Record<string, unknown> = {}) => ({
  denied: null, caller: { athleteId, isStaff: true, isSuperUser: false, role: 'academy_coach', ...extra },
});

beforeEach(() => {
  seesPain = true;
  testsFail = false;
  loadReadinessInputs.mockClear();
  plannedLoads.mockReset();
  buildCoachTools.mockReset();
  plannedLoads.mockResolvedValue({ byWeek: {}, byDate: {} });
  buildCoachTools.mockResolvedValue({ pace: [], paused: [] });
});

describe('C1: the list', () => {
  it('is staff only', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'shahar', isStaff: false, isSuperUser: false, role: 'runner' } });
    expect((await get()).status).toBe(403);
    expect(loadReadinessInputs).not.toHaveBeenCalled();
  });

  it('passes the auth denial straight through', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('{}', { status: 401 }), caller: {} });
    expect((await get()).status).toBe(401);
  });

  it('a coach sees only their own trainees', async () => {
    resolveVerifiedCaller.mockResolvedValue(staff('c2'));
    const body = await (await get()).json();
    expect(body.rows.map((r: { athleteId: string }) => r.athleteId)).toEqual(['michal']);
    expect(loadReadinessInputs.mock.calls[0][1]).toEqual(['michal']);
    expect(body.alert).toBeNull();
  });

  it('the manager sees everyone, most tired first, with the one alert', async () => {
    resolveVerifiedCaller.mockResolvedValue(staff('admin', { isManager: true }));
    const body = await (await get()).json();
    expect(body.rows.map((r: { athleteId: string }) => r.athleteId)[0]).toBe('yoav');
    expect(body.alert).toMatchObject({ athleteId: 'yoav', name: 'Yoav Cohen', reasons: ['veryTired', 'rhr'] });
    expect(body.rows[0]).toMatchObject({ initials: 'YC', bandKey: 'veryTired', weekDone: 3, weekPlanned: 5, paused: true });
    expect(body.rows[0].spark.length).toBeGreaterThan(1);
  });

  it('?scope=coach narrows a manager to their own', async () => {
    resolveVerifiedCaller.mockResolvedValue(staff('c1', { isManager: true }));
    const body = await (await get('?scope=coach')).json();
    expect(body.rows.map((r: { athleteId: string }) => r.athleteId).sort()).toEqual(['shahar', 'yoav']);
  });

  it('prices nothing it would store under view-as', async () => {
    resolveVerifiedCaller.mockResolvedValue(staff('c1', { viewingAsBy: 'admin@club' }));
    await get();
    expect(loadReadinessInputs.mock.calls[0][3]).toEqual({ write: false });
  });
});

describe('C2: one trainee', () => {
  it('is the trainee\'s coach\'s, not another coach\'s, and not the trainee\'s own', async () => {
    requireCallerForAthlete.mockResolvedValue(staff('c2'));
    expect((await get('?athleteId=shahar')).status).toBe(403);
    requireCallerForAthlete.mockResolvedValue({ denied: null, caller: { athleteId: 'shahar', isStaff: false, isSuperUser: false, role: 'runner' } });
    expect((await get('?athleteId=shahar')).status).toBe(403);
    expect(loadReadinessInputs).not.toHaveBeenCalled();
  });

  it('projects this week\'s rest and next week from the plan, to next Saturday', async () => {
    requireCallerForAthlete.mockResolvedValue(staff('c1'));
    const thisWeek = weekStartOf(TODAY);
    const nextWeek = shiftDate(thisWeek, 7);
    const byDate: Record<string, number> = {};
    for (let i = 0; i < 7; i += 1) byDate[shiftDate(nextWeek, i)] = i % 2 ? 0 : 80; // 320 next week
    plannedLoads.mockResolvedValue({ byWeek: { [nextWeek]: 320 }, byDate });
    const res = await get('?athleteId=shahar');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(plannedLoads.mock.calls[0][1]).toBe('shahar');
    expect(plannedLoads.mock.calls[0][2]).toEqual([thisWeek, nextWeek]);
    expect(plannedLoads.mock.calls[0][3]).toBe(252);
    expect(body.projection).toMatchObject({ nextWeekLoad: 320, verdict: expect.any(String), projectedForm: expect.any(Number) });
    expect(body.projection.series[body.projection.series.length - 1].date).toBe(shiftDate(nextWeek, 6));
    expect(body.series).toHaveLength(9);
    expect(body.numbers).toMatchObject({ bandKey: expect.any(String) });
    expect(body.feel).toMatchObject({ weekDone: 3, weekPlanned: 5, pain: false });
  });

  it('the pace suggestion is the coach tools\', gated with the readiness the route read', async () => {
    requireCallerForAthlete.mockResolvedValue(staff('c1'));
    buildCoachTools.mockResolvedValue({ pace: [], paused: [{ athleteId: 'yoav', name: 'Yoav Cohen', reasons: ['veryTired', 'rhr'] }] });
    const body = await (await get('?athleteId=yoav')).json();
    expect(body.pace).toEqual({ suggestion: null, held: ['veryTired', 'rhr'], gate: { paused: true, reasons: ['veryTired', 'rhr'] } });
    const [, ids, opts] = buildCoachTools.mock.calls[0];
    expect(ids).toEqual(['yoav']);
    expect(opts.readiness.yoav).toBe(READS.yoav);
    expect(opts).toMatchObject({ withMissedKm: false, write: true });
  });
});

describe('the nights or new runs were not read', () => {
  const plan = () => {
    const nextWeek = shiftDate(weekStartOf(TODAY), 7);
    plannedLoads.mockResolvedValue({ byWeek: { [nextWeek]: 100 }, byDate: { [nextWeek]: 100 } });
  };
  const detail = async (extra: object) => {
    loadReadinessInputs.mockResolvedValueOnce({ shahar: { ...READS.shahar, ...extra } });
    return (await get('?athleteId=shahar')).json();
  };

  it('C2 stands with the mark, and never says there is room to add', async () => {
    requireCallerForAthlete.mockResolvedValue(staff('c1'));
    plan();
    const read = await detail({});
    expect(read.projection.verdict).toBe('room');
    expect(read).not.toHaveProperty('gateUnread');
    expect((await detail({ planUnread: true })).gateUnread).toBe(true);
    const unread = await detail({ gateUnread: true });
    expect(unread.projection.verdict).toBe('hold');
    expect(unread.gateUnread).toBe(true);
    expect(unread.numbers).toEqual(read.numbers);
  });

  it('C2 when the tests or the plan were not read: no projection, so nobody is told that next week has no plan', async () => {
    requireCallerForAthlete.mockResolvedValue(staff('c1'));
    expect((await detail({})).projection.nextWeekLoad).toBeNull(); // read, and there is none
    testsFail = true;
    expect(await detail({})).toMatchObject({ projection: null, gateUnread: true });
    testsFail = false;
    plannedLoads.mockImplementationOnce(async (_d, _i, _w, _t, onUnread: () => void) => { onUnread(); return { byWeek: {}, byDate: {} }; });
    const body = await detail({});
    expect(body).toMatchObject({ projection: null, gateUnread: true });
    expect(body.numbers).not.toBeNull();
  });

  it('C2 with no suggestion because what it stands on was not read: said, and the plan is still projected', async () => {
    requireCallerForAthlete.mockResolvedValue(staff('c1'));
    plan();
    buildCoachTools.mockResolvedValue({ pace: [], paused: [], missing: ['weeks'] });
    const body = await detail({});
    expect(body).toMatchObject({ gateUnread: true, pace: { suggestion: null } });
    expect(body.projection.nextWeekLoad).toBe(100);
    // Another part, or a suggestion that is there: nothing to say.
    buildCoachTools.mockResolvedValue({ pace: [], paused: [], missing: ['notes'] });
    expect(await detail({})).not.toHaveProperty('gateUnread');
    buildCoachTools.mockResolvedValue({ pace: [{ athleteId: 'shahar' }], paused: [], missing: ['weeks'] });
    expect(await detail({})).not.toHaveProperty('gateUnread');
    // Who may not see the pain is never offered one, so there is nothing missing either.
    seesPain = false;
    buildCoachTools.mockResolvedValue({ pace: [], paused: [], missing: ['weeks'] });
    expect(await detail({})).not.toHaveProperty('gateUnread');
  });

  it('C1 stands, and says so', async () => {
    resolveVerifiedCaller.mockResolvedValue(staff('admin', { isManager: true }));
    const ids = Object.keys(READS);
    const list = async (extra: object) => {
      loadReadinessInputs.mockResolvedValueOnce(Object.fromEntries(ids.map(id => [id, { ...READS[id], ...(id === 'michal' ? extra : {}) }])));
      return (await get()).json();
    };
    expect(await list({})).not.toHaveProperty('gateUnread');
    expect((await list({ planUnread: true })).gateUnread).toBe(true);
    const body = await list({ gateUnread: true });
    expect(body.gateUnread).toBe(true);
    expect(body.rows).toHaveLength(ids.length);
  });
});

describe('"view as" a trainee who is staff too', () => {
  const own = () => read('Yoav Cohen', READS.yoav.rows, {
    nights: highRhr.map((n) => ({ ...n, sleep_seconds: 27000 })),
    feedback: [{ pain: true, feel: 3, difficulty: 5, created_at: new Date(Date.now() - 86_400_000).toISOString() }] as never,
  });
  const NO_BODY = {
    rhr: { today: null, isToday: false, date: null, missing: null, judged: false, range: null, aboveRun: 0, flag: false },
    sleep: { last: null, range: null, date: null, missing: null, judged: false },
  };
  beforeEach(() => {
    buildCoachTools.mockImplementation(async (_d: unknown, _i: unknown, o: { readiness: Record<string, ReadinessRead> }) => (
      { pace: [{ athleteId: 'yoav' }], paused: [{ athleteId: 'yoav', reasons: o.readiness.yoav.inputs.gate.reasons }] }));
  });
  const open = async (who: ReturnType<typeof staff>) => {
    loadReadinessInputs.mockResolvedValueOnce({ yoav: own() });
    requireCallerForAthlete.mockResolvedValue(who);
    return (await get('?athleteId=yoav')).json();
  };

  it('their own page: no nights, no pain, nothing of them in the gate', async () => {
    const seen = await open(staff('yoav', { viewingAsBy: 'admin@club' }));
    expect(seen.body).toEqual(NO_BODY);
    expect(seen.feel).toMatchObject({ pain: null, painHidden: true });
    expect(seen.pace).toEqual({ suggestion: null, held: ['veryTired'], gate: { paused: true, reasons: ['veryTired'] } });
  });

  it('as themself, and "view as" their coach: as before', async () => {
    for (const who of [staff('yoav'), staff('c1', { viewingAsBy: 'admin@club' })]) {
      const seen = await open(who);
      expect(seen.body.rhr).toMatchObject({ today: 60, flag: true });
      expect(seen.body.sleep.last).toBe(27000);
      expect(seen.pace.gate.reasons).toEqual(expect.arrayContaining(['veryTired', 'rhr', 'pain']));
    }
  });

  it('their own row on the staff list says neither, the others are as before', async () => {
    const list = async (extra: Record<string, unknown>) => {
      loadReadinessInputs.mockResolvedValueOnce({ ...READS, yoav: own() });
      resolveVerifiedCaller.mockResolvedValue(staff('yoav', { isManager: true, ...extra }));
      return (await get()).json();
    };
    const row = (b: { rows: Array<{ athleteId: string; highlight: { kind: string } }> }, id: string) => b.rows.find((r) => r.athleteId === id);
    const was = await list({});
    const now = await list({ viewingAsBy: 'admin@club' });
    expect(row(was, 'yoav')!.highlight.kind).toBe('pain');
    expect(was.alert.reasons).toEqual(['veryTired', 'rhr']);
    expect(['pain', 'veryTiredRhr']).not.toContain(row(now, 'yoav')!.highlight.kind);
    expect(now.alert).toMatchObject({ athleteId: 'yoav', reasons: ['veryTired'], aboveRun: 0 });
    expect(row(now, 'michal')).toEqual(row(was, 'michal'));
  });
});

describe('C2 for a caller who may not see this runner\'s pain', () => {
  const pained = () => read('Shahar Glazner', steady(50), { feedback: [{ pain: true, feel: 3, difficulty: 5, created_at: new Date(Date.now() - 86_400_000).toISOString() }] as never });
  const open = async (r: ReadinessRead) => {
    loadReadinessInputs.mockResolvedValueOnce({ shahar: r });
    buildCoachTools.mockImplementation(async (_d: unknown, _i: unknown, o: { readiness: Record<string, ReadinessRead> }) => (
      o.readiness.shahar.inputs.gate.paused
        ? { pace: [], paused: [{ athleteId: 'shahar', reasons: o.readiness.shahar.inputs.gate.reasons }] }
        : { pace: [{ athleteId: 'shahar' }], paused: [] }));
    requireCallerForAthlete.mockResolvedValue(staff('c1'));
    return (await get('?athleteId=shahar')).json();
  };

  it('a pain and no pain give the same answer: null, never "no pain", and nothing of it in the gate', async () => {
    const seen = await open(pained());
    expect(seen.feel.pain).toBe(true);
    expect(seen.pace.gate.reasons).toContain('pain');
    seesPain = false;
    const hidden = await open(pained());
    expect(hidden.feel).toMatchObject({ pain: null, painHidden: true });
    expect(hidden.pace).toEqual({ suggestion: null, held: null, gate: { paused: false, reasons: [] } });
    const clean = pained();
    const without = await open({ ...clean, inputs: { ...clean.inputs, pain7: false, painDaysAgo: null, gate: { paused: false, reasons: [] } } });
    expect(without).toEqual(hidden);
  });
});
