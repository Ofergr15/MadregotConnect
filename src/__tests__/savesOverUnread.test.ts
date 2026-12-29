// S23: a save built on a read that failed writes nothing and sends nothing. Before, "could not read"
// counted as "empty", and the save replaced what was there. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let mem = createMemoryDb({ schema: {} });
/** table → which of its reads fail (1 = the first). One bad moment: every other read and write works. */
let failAt: Record<string, number[]> = {};
let reads: Record<string, number> = {};
/** Which changes of a row time out: nothing stored. */
let failWrite: ((row: { value?: string }) => boolean) | null = null;
const failed = () => {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: TIMEOUT }).then(ok) };
  for (const m of ['eq', 'select', 'in', 'is', 'order', 'limit', 'gte']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error: TIMEOUT });
  return q;
};
const client = {
  from: (t: string) => new Proxy(mem.client.from(t), {
    get: (o, k) => {
      const v = (o as Record<PropertyKey, unknown>)[k];
      if (k === 'update' && failWrite) {
        return (row: { value?: string }, ...rest: unknown[]) => (failWrite!(row) ? failed() : (v as (...x: unknown[]) => unknown).call(o, row, ...rest));
      }
      if (k !== 'select') return typeof v === 'function' ? v.bind(o) : v;
      return (...a: unknown[]) => {
        reads[t] = (reads[t] ?? 0) + 1;
        return failAt[t]?.includes(reads[t]) ? failed() : (v as (...x: unknown[]) => unknown).apply(o, a);
      };
    },
  }),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-10-20' }));
const caller = { athleteId: 'coach', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'c@x' };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), mayCoach: async () => true, requireTraineeAccess: async () => ({ denied: null, caller }) }));
let user: Record<string, unknown> = {};
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
const notified = vi.fn(async () => ({}));
vi.mock('@/lib/push', () => ({ notifyAthlete: (...a: unknown[]) => notified(...(a as [])) }));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyMissedWeek: (...a: unknown[]) => notified(...(a as [])) }));
const pushed = vi.fn(async () => ({ status: 'success' }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: (...a: unknown[]) => pushed(...(a as [])) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/manage-server', async (orig) => ({ ...(await orig<object>()), runBulk: async () => Response.json({ results: [{ ok: true }] }) }));

const { COACH_ID } = await import('@/lib/constants');
const missedWeek = await import('@/app/api/academy/missed-week/route');
const setup = await import('@/app/api/academy/trainee-setup/route');
const access = await import('@/app/api/admin/access/route');
const { appendLog } = await import('@/lib/access/grants');
const { publishGate } = await import('@/lib/access/publish-gate');
const { inviteImported } = await import('@/lib/academy/sheet-import-server');
const { COACHING_TYPES } = await import('@/lib/academy/trainee-setup');

const run = (day: number, name: string) => ({ dayOfWeek: day, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }] });
const week = (id: string, start: string, athlete: string | null, ...days: ReturnType<typeof run>[]) =>
  ({ id, coach_id: COACH_ID, week_start_date: start, athlete_id: athlete, parsed_workouts: { workouts: days }, status: 'published', created_at: start });
const setting = (key: string, value: unknown) => mem.tables.app_settings.push({ key, value: JSON.stringify(value), updated_at: 'then' });
const stored = (key: string) => { const r = mem.tables.app_settings.find((x) => x.key === key); return r ? JSON.parse(r.value) : undefined; };
const body = (path: string, method: string, b: unknown) => new Request(`https://x.test${path}`, { method, body: JSON.stringify(b) });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  notified.mockClear(); pushed.mockClear();
  failAt = {}; reads = {}; failWrite = null;
  user = { athleteId: 'pub', email: 'p@x', canApprove: false, isSuperUser: false, isStaff: false };
  mem = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'coach_id', 'email', 'is_academy', 'status', 'academy_band_id', 'academy_intake', 'garmin_auth', 'group_id', 'is_super_user'],
      groups: ['id', 'name', 'coach_id', 'pace_profile'], academy_bands: ['id', 'band_number', 'pace_profile', 'active'],
      weekly_plans: ['id', 'coach_id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      academy_coach_decisions: ['athlete_id', 'coach_id', 'kind', 'action', 'basis_test_date', 'week_start', 'changes', 'evidence', 'reason', 'created_at'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'athlete_id', 'invited_at', 'accepted_at', 'updated_at', 'intake'],
      app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { app_settings: [['key']] },
  });
  mem.tables.groups.push({ id: 'g2', name: 'דבוקה 2', coach_id: COACH_ID, pace_profile: null });
  mem.tables.academy_bands.push({ id: 'b1', band_number: 1, pace_profile: { thresholdPaceSec: 250 }, active: true });
  mem.tables.athletes.push({ id: 't1', name: 'T', coach_id: COACH_ID, email: 't@x', is_academy: true, status: 'active', academy_band_id: 'b1', academy_intake: { medicalHistory: 'asthma', focus: 'x' }, garmin_auth: null, group_id: 'g2' });
  mem.tables.academy_tests.push({ id: 'test', athlete_id: 't1', test_date: '2026-10-01', protocol: '30min', duration_sec: 1800, distance_m: 7000, excluded_reason: null, status: 'approved' });
});

describe('POST /api/academy/missed-week', () => {
  const post = (option: string) => missedWeek.POST(body('/api/academy/missed-week', 'POST', { athleteId: 't1', weekStart: '2026-10-18', option }));
  const own = () => mem.tables.weekly_plans.push(week('missed', '2026-10-18', 't1', run(1, 'old')), week('next', '2026-10-25', 't1', run(2, 'A'), run(4, 'B'), run(5, 'C')));
  const club = () => mem.tables.weekly_plans.push(week('missed', '2026-10-18', 't1', run(1, 'old')), week('club', '2026-10-25', null, run(2, 'A'), run(4, 'B')));
  const nothingHappened = async (res: Response, before: string) => {
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to update the week', code: 'save-failed' });
    expect(JSON.stringify(mem.tables)).toBe(before);
    expect(notified).not.toHaveBeenCalled();
    expect(pushed).not.toHaveBeenCalled();
  };

  it.each([
    ['next week', { weekly_plans: [1] }],
    ['the missed week', { weekly_plans: [2] }],
    ['the test the paces come from', { academy_tests: [1] }],
    ['the coach\'s pace update', { academy_coach_decisions: [1] }],
    ['the trainee', { athletes: [1] }],
    ['the band', { academy_bands: [1] }],
  ])('%s cannot be read: the week is left as it is', async (_what, fail) => {
    own();
    const before = JSON.stringify(mem.tables);
    failAt = fail as Record<string, number[]>;
    await nothingHappened(await post('light'), before);
  });

  it('on the club\'s week, which cannot be read: no week of their own is made', async () => {
    club();
    const before = JSON.stringify(mem.tables);
    failAt = { weekly_plans: [3] };
    await nothingHappened(await post('light'), before);
  });

  it('a failure after the week was written is not called "not saved"', async () => {
    own();
    notified.mockRejectedValueOnce(new Error('x'));
    const res = await post('light');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to update the week' });
  });

  it('read, it is lightened as before; and what writes no week does not stop for a read', async () => {
    own();
    expect((await post('light')).status).toBe(200);
    const next = mem.tables.weekly_plans.find((p) => p.id === 'next')!;
    expect(next.parsed_workouts.workouts.map((w: { dayOfWeek: number }) => w.dayOfWeek)).toEqual([2, 4, 5]);
    reads = {}; failAt = { weekly_plans: [1] };
    expect((await post('talk')).status).toBe(200);
  });
});

describe('the trainee\'s own answers', () => {
  it('the coaching type is not saved over answers that cannot be read, nor anything sent with it', async () => {
    const before = JSON.stringify(mem.tables);
    failAt = { athletes: [1] };
    const res = await setup.PUT(body('/api/academy/trainee-setup', 'PUT', { athleteId: 't1', coachingType: COACHING_TYPES[0], bandId: 'b1', baseline: null }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(mem.tables)).toBe(before);
  });

  it('the academy file\'s results are not copied over them either', async () => {
    mem.tables.academy_candidates.push({ id: 'c1', name: 'T', email: 't@x', phone: '', source: 'import', athlete_id: 't1', invited_at: null, intake: { _import: { marked: true, coachIds: [] }, sheet_results: { '10k': 2400 } } });
    failAt = { athletes: [1] };
    const out = await inviteImported(client as never, { athleteId: 'm', email: 'm@x' } as never, ['c1']);
    expect(out).toEqual([{ cardId: 'c1', ok: true, moved: true }]);
    expect(mem.tables.athletes[0].academy_intake).toEqual({ medicalHistory: 'asthma', focus: 'x' });
  });
});

describe('access grants, their log, and drafts', () => {
  const OTHERS = { other: { content: { share: 3 }, podium: { forOthers: true } } };
  const LOG = [{ at: 'then', by: null, athleteId: 'other', what: 'w' }];
  const put = async (b: object) => (await access.PUT(body('/api/admin/access', 'PUT', { athleteId: 't1', ...b })))!;
  beforeEach(() => { setting('access_grants', OTHERS); setting('access_log', LOG); });

  it.each([
    ['a content level', { kind: 'cheers', level: 3 }, [1]],
    ['the podium flag', { podiumForOthers: true }, [1]],
    ['a level whose log cannot be read', { kind: 'cheers', level: 3 }, [2]],
  ])('%s: everybody else\'s grants and the log stay', async (_what, b, at) => {
    failAt = { app_settings: at };
    expect((await put(b)).status).toBe(500);
    expect(stored('access_grants')).toEqual(OTHERS);
    expect(stored('access_log')).toEqual(LOG);
  });

  it('the log line that cannot be written takes the grant with it, and the grant its log line', async () => {
    const isLog = (row: { value?: string }) => !!row.value?.startsWith('[');
    for (const refuse of [(row: { value?: string }) => !isLog(row), isLog]) {
      failWrite = refuse;
      expect((await put({ kind: 'cheers', level: 3 })).status).toBe(500);
      expect(stored('access_grants')).toEqual(OTHERS);
      expect(stored('access_log')).toEqual(LOG);
    }
    await expect(appendLog(client as never, { by: null, athleteId: 't1', what: 'x' })).rejects.toMatchObject({ code: '57014' });
  });

  it('one failed read of the grants is not "no grants" for the next minute', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.resetModules();
    const { readGrants } = await import('@/lib/access/grants');
    failAt = { app_settings: [1] };
    expect(await readGrants(client as never)).toEqual({});
    expect(await readGrants(client as never)).toEqual(OTHERS);
    // Read, it is kept: no third read.
    expect(await readGrants(client as never)).toEqual(OTHERS);
    expect(reads.app_settings).toBe(2);
  });

  it('a value that is not a list of grants is not replaced', async () => {
    mem.tables.app_settings[0].value = '{broken';
    expect((await put({ kind: 'cheers', level: 3 })).status).toBe(500);
    expect(mem.tables.app_settings[0].value).toBe('{broken');
  });

  it('the log of a role change is not started over', async () => {
    failAt = { app_settings: [1] };
    await expect(appendLog(client as never, { by: null, athleteId: 't1', what: 'x' })).rejects.toMatchObject({ code: '57014' });
    expect(stored('access_log')).toEqual(LOG);
  });

  it('read, a grant is added beside the others; the first one ever too', async () => {
    expect((await put({ kind: 'cheers', level: 2 })).status).toBe(200);
    expect(stored('access_grants')).toEqual({ ...OTHERS, t1: { content: { cheers: 2 } } });
    expect(stored('access_log')).toHaveLength(2);
    mem.tables.app_settings.length = 0;
    expect((await put({ podiumForOthers: true })).status).toBe(200);
    expect(stored('access_grants')).toEqual({ t1: { podium: { forOthers: true } } });
  });

  it('a new draft does not replace the ones waiting, and nobody is told of one that was not kept', async () => {
    const waiting = [{ id: 'd0', kind: 'cheers', path: '/api/admin/cheers', body: {}, byId: 'x', byName: 'X', at: 'then', title: 't' }];
    setting('content_drafts', waiting);
    vi.resetModules();
    mem.tables.app_settings[0].value = JSON.stringify({ pub: { content: { cheers: 2 } } });
    const gate = (await import('@/lib/access/publish-gate')).publishGate as typeof publishGate;
    const send = () => gate(body('/api/admin/cheers', 'POST', { text: 'go' }), 'cheers', '/api/admin/cheers', () => false);
    // 1 = the grants, 2 = the drafts.
    failAt = { app_settings: [2] };
    expect((await send()).denied?.status).toBe(500);
    expect(stored('content_drafts')).toEqual(waiting);
    expect(notified).not.toHaveBeenCalled();
    failAt = {};
    expect((await send()).denied?.status).toBe(202);
    expect(stored('content_drafts')).toHaveLength(2);
  });
});
