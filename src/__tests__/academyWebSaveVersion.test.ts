import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * A screen that was open while somebody else changed the same trainee's week (S42b). Its save writes the whole week, so
 * it took the other person's day away. With the `weekVersion` it was given, a changed day stops the save, for everybody
 * in it, and says whom and which days. A client that sends no version gets what it always got. Real routes, one database.
 */

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-11T06:00:00+03:00'));
afterAll(() => { vi.useRealTimers(); });
const WEEK = '2026-10-18';

const h = vi.hoisted(() => ({ notYours: [] as string[], beforeSave: null as null | (() => Promise<void>) }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => ({ status: 'success' }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'me' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ academyTraineesNotYours: async (_u: unknown, ids: string[]) => ids.filter((id) => h.notYours.includes(id)) }));
let db: ReturnType<typeof createMemoryDb>;
/** The leases of cron_locks (migration 355), as the two functions keep them. */
let leases: Map<string, string>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const plans = await import('@/app/api/plans/route');
const { writeIndividualWeek } = await import('@/lib/plan-builder/server');

const A = uid(), B = uid();
const run = (dayOfWeek: number, name: string, m = 8000): ParsedWorkout => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }],
} as ParsedWorkout);
const row = (id = A, w = WEEK) => db.tables.weekly_plans.filter((r) => r.athlete_id === id && r.week_start_date === w);
const names = (id = A) => ((row(id)[0]?.parsed_workouts.workouts ?? []) as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`).sort();
/** Another coach's save, through the academy's writer: their days in place of the same days. */
const theirs = async (id: string, off: number[], ...workouts: ParsedWorkout[]) => {
  const gone = new Set([...off, ...workouts.map((w) => w.dayOfWeek)]);
  const now = (row(id)[0]?.parsed_workouts.workouts ?? []) as ParsedWorkout[];
  const r = await writeIndividualWeek(db.client as never, { athleteId: id, weekStart: WEEK, parsed: { workouts: [...now.filter((w) => !gone.has(w.dayOfWeek)), ...workouts] } as never, status: 'pushed' });
  expect(r.error).toBeNull();
};
interface Body { error: string; code?: string; days?: number[]; weekVersion?: string; trainees?: Array<{ athleteId: string; name?: string; days: number[]; weekVersion: string }>; plan?: { id: string; weekVersion?: string }; plans: Array<{ id: string; weekVersion?: string; athlete_id: string; plan: { id: string; weekVersion: string } | null; parsed_workouts: { workouts: ParsedWorkout[] } }> }
const call = async (method: 'GET' | 'POST' | 'PUT', arg: object) => {
  const url = method === 'GET' ? `?${new URLSearchParams(arg as Record<string, string>)}` : '';
  const r = await plans[method](new Request(`http://x/api/plans${url}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify(arg) }) }) as never);
  return { status: r.status, body: await r.json() as Body };
};
const open = async (id: string) => {
  const { body } = await call('GET', { coach_id: COACH_ID, athlete_id: id, week_start_date: WEEK });
  return { planId: body.plans[0]?.id, workouts: body.plans[0]?.parsed_workouts.workouts ?? [], version: body.plans[0]?.weekVersion ?? '' };
};
type Screen = Awaited<ReturnType<typeof open>>;
const base = { coach_id: COACH_ID, week_start_date: WEEK, status: 'draft' };
const version = (v?: string) => (v === undefined ? {} : { weekVersion: v });
const doors: Record<string, (s: Screen, workouts: ParsedWorkout[], v?: string) => ReturnType<typeof call>> = {
  'POST /api/plans': (_s, workouts, v) => call('POST', { ...base, athlete_id: A, parsed_workouts: { workouts }, ...version(v) }),
  'PUT /api/plans with workouts': (s, workouts, v) => call('PUT', { plan_id: s.planId, parsed_workouts: { workouts }, ...version(v) }),
};
const many = (...list: Array<[string, ParsedWorkout[], string?]>) => call('POST', { ...base, trainees: list.map(([id, workouts, v]) => ({ athlete_id: id, parsed_workouts: { workouts }, ...version(v) })) });

beforeEach(async () => {
  h.notYours = []; h.beforeSave = null; leases = new Map();
  db = createMemoryDb({ schema: SCHEMA, unique: { weekly_plan_versions: [['week_start', 'athlete_id', 'version']] }, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    const once = h.beforeSave; h.beforeSave = null; await once?.();
    return { data: true, error: null };
  };
  for (const [id, name] of [[A, 'Ann'], [B, 'Ben']]) db.tables.athletes.push({ id, coach_id: COACH_ID, name, group_id: null, status: 'active', approved: true, is_academy: true, garmin_auth: { t: 1 } });
  await theirs(A, [], run(0, 'sun'), run(2, 'tue'));
});

for (const [door, save] of Object.entries(doors)) {
  describe(door, () => {
    it('nobody else touched the week: saved, and the answer gives the version for the next save', async () => {
      const s = await open(A);
      const r = await save(s, [run(0, 'sun'), run(2, 'mine')], s.version);
      expect(r.status).toBeLessThan(300);
      expect(names()).toEqual(['0 sun', '2 mine']);
      expect(r.body.plan?.weekVersion).toBe((await open(A)).version);
      expect((await save(s, [run(0, 'again')], r.body.plan?.weekVersion)).status).toBeLessThan(300);
    });

    it.each([
      ['changed', [], [run(2, 'theirs')], [2], ['0 sun', '2 theirs']],
      ['added, that the screen never showed', [], [run(4, 'theirs')], [4], ['0 sun', '2 tue', '4 theirs']],
      ['removed', [2], [], [2], ['0 sun']],
    ])('a day somebody else %s: 409 that names it and nothing saved; saved again once told, it goes', async (_n, off, add, days, stands) => {
      const s = await open(A);
      await theirs(A, off as number[], ...add as ParsedWorkout[]);
      const mine = [run(0, 'sun'), run(2, 'mine')];
      const r = await save(s, mine, s.version);
      expect(r).toMatchObject({ status: 409, body: { code: 'week_changed', days, trainees: [{ athleteId: A, name: 'Ann', days }] } });
      expect(r.body.error).toContain('Ann: יום');
      expect(names()).toEqual(stands);
      expect((await save(s, mine, r.body.weekVersion)).status).toBeLessThan(300);
      expect(names()).toEqual(['0 sun', '2 mine']);
    });

    it('told about one day, a second change after that stops it again', async () => {
      const s = await open(A);
      await theirs(A, [], run(2, 'theirs'));
      const told = await save(s, [run(2, 'mine')], s.version);
      await theirs(A, [], run(5, 'later'));
      expect(await save(s, [run(2, 'mine')], told.body.weekVersion)).toMatchObject({ status: 409, body: { days: [5] } });
    });

    it('the same save sent twice is not a change by somebody else', async () => {
      const s = await open(A);
      const mine = [run(0, 'sun'), run(2, 'mine')];
      await save(s, mine, s.version);
      expect((await save(s, mine, s.version)).status).toBeLessThan(300);
    });

    it('a client that sends no version: the week is replaced whole, as it always was', async () => {
      const s = await open(A);
      await theirs(A, [], run(4, 'theirs'));
      const r = await save(s, [run(2, 'mine')]);
      expect(r.status).toBeLessThan(300);
      expect(names()).toEqual(['2 mine']);
      expect(r.body.plan).not.toHaveProperty('weekVersion');
    });

    it('the check and the write are one step: a save that comes between them waits, and is not lost', async () => {
      const s = await open(A);
      let other: Promise<void> = Promise.resolve();
      // It starts when this save already holds the week.
      h.beforeSave = async () => { other = writeIndividualWeek(db.client as never, { athleteId: A, weekStart: WEEK, parsed: { workouts: [run(4, 'theirs')] } as never, status: 'pushed' }).then(() => {}); };
      const order: string[] = [];
      other.then(() => {});
      const r = await save(s, [run(2, 'mine')], s.version);
      order.push(names().join());
      await other;
      order.push(names().join());
      expect(r.status).toBeLessThan(300);
      expect(order).toEqual(['2 mine', '4 theirs']);
      expect(leases.size).toBe(0);
    });

    it('a week that is being saved elsewhere all the while: 409 week_busy, nothing saved', async () => {
      const s = await open(A);
      leases.set(`watch-send:${A}:week-${WEEK}`, 'other');
      const now = vi.spyOn(Date, 'now'); let t = Date.parse('2026-10-11T03:00:00Z'); now.mockImplementation(() => (t += 3000));
      try { expect(await save(s, [run(2, 'mine')], s.version)).toMatchObject({ status: 409, body: { code: 'week_busy' } }); } finally { now.mockRestore(); }
      expect(names()).toEqual(['0 sun', '2 tue']);
    });

    it('a version that is not a text is refused, never ignored', async () => {
      const s = await open(A);
      expect((await save(s, [run(2, 'mine')], 7 as never)).status).toBe(400);
      expect(names()).toEqual(['0 sun', '2 tue']);
    });
  });
}

describe('one save for several trainees', () => {
  it('each gets their own copy, a first week too', async () => {
    const a = await open(A), b = await open(B);
    expect(b.version).toBe('');
    const r = await many([A, [run(2, 'for a')], a.version], [B, [run(2, 'for b')], b.version]);
    expect(r.status).toBe(201);
    expect(r.body.plans.map((p) => [p.athlete_id, p.plan?.id])).toEqual([[A, row(A)[0].id], [B, row(B)[0].id]]);
    expect([names(A), names(B)]).toEqual([['2 for a'], ['2 for b']]);
    expect(leases.size).toBe(0);
  });

  it('a changed day of one of them stops it for everybody, and only that one is named', async () => {
    const a = await open(A), b = await open(B);
    await theirs(B, [], run(1, 'theirs'), run(3, 'theirs'));
    const r = await many([A, [run(2, 'for a')], a.version], [B, [run(2, 'for b')], b.version]);
    expect(r).toMatchObject({ status: 409, body: { code: 'week_changed', trainees: [{ athleteId: B, name: 'Ben', days: [1, 3] }] } });
    expect(r.body.error).toContain('Ben: ימים ב׳, ד׳');
    expect([names(A), names(B)]).toEqual([['0 sun', '2 tue'], ['1 theirs', '3 theirs']]);
    expect((await many([A, [run(2, 'for a')], a.version], [B, [run(2, 'for b')], r.body.trainees![0].weekVersion])).status).toBe(201);
    expect(names(B)).toEqual(['2 for b']);
  });

  it('one without a version is not checked, and the others are', async () => {
    const a = await open(A);
    await theirs(B, [], run(1, 'theirs'));
    expect((await many([A, [run(2, 'x')], a.version], [B, [run(2, 'x')]])).status).toBe(201);
    expect(names(B)).toEqual(['2 x']);
  });

  it("somebody else's trainee among them: 403, nothing saved", async () => {
    h.notYours = [B];
    expect((await many([A, [run(2, 'x')]], [B, [run(2, 'x')]])).status).toBe(403);
    expect([names(A), names(B)]).toEqual([['0 sun', '2 tue'], []]);
  });

  it.each([['nobody', []], ['twice the same', [A, A]]])('%s: 400', async (_n, ids) => {
    expect((await many(...ids.map((id): [string, ParsedWorkout[]] => [id, [run(2, 'x')]]))).status).toBe(400);
  });
});

it("a POST of the club's week that sends a version is refused, not ignored; a PUT is checked against it (clubWeekVersion.test.ts)", async () => {
  await call('POST', { ...base, parsed_workouts: { workouts: [run(1, 'club')] } });
  const { body } = await call('GET', { coach_id: COACH_ID, week_start_date: WEEK });
  expect((await call('POST', { ...base, parsed_workouts: { workouts: [run(1, 'x')] }, weekVersion: '' })).status).toBe(400);
  expect((await call('PUT', { plan_id: body.plans[0].id, parsed_workouts: { workouts: [run(1, 'x')] }, weekVersion: '' })).status).toBe(409);
});

it('a PUT without a version that waited for another coach\'s save: their day stays, and it is said whose', async () => {
  const { body } = await call('POST', { coach_id: COACH_ID, week_start_date: WEEK, status: 'draft', athlete_id: A, parsed_workouts: { workouts: [run(1, 'mon'), run(3, 'wed')] } });
  const lease = `watch-send:${A}:week-${WEEK}`;
  leases.set(lease, 'other');
  const client = db.client as unknown as { rpc: (fn: string, a: { p_name: string; p_holder: string }) => Promise<unknown> };
  const rpc = client.rpc;
  client.rpc = async (fn, a) => {
    const got = await rpc(fn, a);
    if (leases.get(lease) === 'other') { leases.delete(lease); row()[0].parsed_workouts = { workouts: [run(1, 'mon'), run(3, 'theirs')] }; }
    return got;
  };
  const r = await call('PUT', { plan_id: row()[0].id, parsed_workouts: { workouts: [run(1, 'mine'), run(3, 'wed')] } });
  expect(body.error).toBeUndefined();
  expect([r.status, r.body.code, r.body.days, r.body.trainees?.map((t) => t.athleteId)]).toEqual([409, 'week_changed', [3], [A]]);
  expect(names()).toEqual(['1 mon', '3 theirs']);
});
