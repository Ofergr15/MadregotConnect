import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Task 18: GET /api/dashboard/weekly as the native Week screen reads it (HTTPWeekPlanClient.parse:
 * `hasPlan` true → `currentWeekStart` yyyy-MM-dd + `sessions[]` with an integer `dayOfWeek` 0…6,
 * else "no plan"). weeklyDashboardContract.test.ts pins the payload and the Saturday-20:00 rollover;
 * this file runs the REAL resolveVerifiedCaller (only the session resolver, maintenance and the DB
 * are faked) and adds the token, scope, failure and calendar-boundary edges.
 */

vi.mock('@/lib/maintenance', async (orig) => ({
  ...(await orig<typeof import('@/lib/maintenance')>()),
  readMaintenance: async () => ({ on: false, allow: [] }),
}));
type Session = { ok: true; user: Record<string, unknown> } | { ok: false; status: number; error: string };
let session: Session = { ok: false, status: 401, error: 'Missing bearer token' };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => session,
}));

type Op = [string, ...unknown[]];
type Q = { table: string; ops: Op[] };
const log: Q[] = [];
let answer: (q: Q) => { data: unknown; error: unknown } = () => ({ data: null, error: null });
function builder(table: string) {
  const q: Q = { table, ops: [] };
  log.push(q);
  const b: any = new Proxy({}, {
    get(_t, m: string) {
      if (m === 'then') return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer(q)).then(res, rej);
      if (m === 'maybeSingle' || m === 'single') return async () => answer(q);
      return (...args: unknown[]) => { q.ops.push([m, ...args]); return b; };
    },
  });
  return b;
}
const db = { from: (t: string) => builder(t) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

const weekly = await import('@/app/api/dashboard/weekly/route');

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const user = (over: Record<string, unknown> = {}): Session => ({
  ok: true,
  user: { email: 'r@x.test', athleteId: ME, name: 'Runner', role: 'runner', athleteStatus: 'active', isStaff: false, isSuperUser: false, canApprove: false, ...over },
});
const req = () => new Request('http://x/api/dashboard/weekly', { headers: { authorization: 'Bearer t' } });
const run = (dayOfWeek: number, m: number, name = 'ריצה') => ({ dayOfWeek, name, type: 'easy', steps: [{ type: 'run', durationType: 'distance', durationValue: m }] });
const plan = (week: string, workouts: unknown[], extra: Record<string, unknown> = {}) => ({
  id: `p-${week}`, week_start_date: week, parsed_workouts: { workouts }, status: 'pushed', created_at: `${week}T06:00:00Z`, athlete_id: null, ...extra,
});
let plans: unknown[] = [];
const dbFor = (q: Q) => {
  if (q.table === 'weekly_plans') return { data: [...plans].sort((a: any, b: any) => b.week_start_date.localeCompare(a.week_start_date)), error: null };
  if (q.table === 'athletes') return { data: { is_academy: false, group_id: 'g1' }, error: null };
  return { data: [], error: null };
};
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const body = async () => (await weekly.GET(req())).json();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  log.length = 0; session = user(); plans = []; answer = dbFor;
});
afterEach(() => { vi.useRealTimers(); });

describe('GET /api/dashboard/weekly — auth through the real resolveVerifiedCaller', () => {
  it('no token → 401 { error, code } and no plan read', async () => {
    session = { ok: false, status: 401, error: 'Missing bearer token' };
    const res = await weekly.GET(new Request('http://x/api/dashboard/weekly'));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'Missing bearer token', code: expect.any(String) });
    expect(log.some((q) => q.table === 'weekly_plans')).toBe(false);
  });
  it('a bad / expired token → 401 and no plan read', async () => {
    session = { ok: false, status: 401, error: 'Invalid token' };
    const res = await weekly.GET(req());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Invalid token');
    expect(log.some((q) => q.table === 'weekly_plans')).toBe(false);
  });
  it('a pending account → the gate\'s 403, not a plan', async () => {
    session = { ok: false, status: 403, error: 'Account pending approval' };
    expect((await weekly.GET(req())).status).toBe(403);
  });
});

describe("GET /api/dashboard/weekly — another member's personal week is never shown", () => {
  it('the plan read is scoped in the QUERY to the club rows plus my own, for staff too (no widening)', async () => {
    at('2026-12-16T09:00:00Z');
    for (const over of [{}, { role: 'coach', isStaff: true }, { role: 'admin', isStaff: true, isSuperUser: true }]) {
      log.length = 0;
      session = user(over);
      await body();
      const q = log.find((x) => x.table === 'weekly_plans')!;
      expect(q.ops, JSON.stringify(over)).toContainEqual(['or', `athlete_id.is.null,athlete_id.eq.${ME}`]);
    }
  });
  it('a caller with no athlete row reads the club rows only', async () => {
    at('2026-12-16T09:00:00Z');
    session = user({ athleteId: null, role: 'admin', isStaff: true });
    await body();
    const q = log.find((x) => x.table === 'weekly_plans')!;
    const or = q.ops.find(([m]) => m === 'or')?.[1] as string;
    expect(or).not.toMatch(/athlete_id\.eq\./);
  });
  it('my own personal row (academy trainee with a club group) wins over the club plan for me', async () => {
    at('2026-12-16T09:00:00Z');
    answer = (q) => (q.table === 'athletes' ? { data: { is_academy: true, group_id: 'g1' }, error: null } : dbFor(q));
    plans = [plan('2026-12-13', [run(1, 5000, 'club')]), plan('2026-12-13', [run(2, 8000, 'mine')], { id: 'p-mine', athlete_id: ME })];
    expect((await body()).sessions.map((s: any) => s.name)).toEqual(['mine']);
  });
  it('a draft is a plan for staff (publishedAt null) and no plan for a member', async () => {
    at('2026-12-16T09:00:00Z');
    plans = [plan('2026-12-13', [run(1, 5000)], { status: 'draft' })];
    expect(await body()).toMatchObject({ hasPlan: false, publishedAt: null });
    session = user({ role: 'coach', isStaff: true });
    expect(await body()).toMatchObject({ hasPlan: true, publishedAt: null });
  });
});

describe('GET /api/dashboard/weekly — what HTTPWeekPlanClient.parse needs', () => {
  it('hasPlan:true → currentWeekStart is a yyyy-MM-dd Sunday and every session dayOfWeek is an integer 0…6', async () => {
    at('2026-12-16T09:00:00Z');
    plans = [plan('2026-12-13', [run(0, 12000), run(3, 8000), run(6, 5000)])];
    const b = await body();
    expectIosContract('dashboard.weekly', b);
    expect(b.currentWeekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(`${b.currentWeekStart}T12:00:00Z`).getUTCDay()).toBe(0);
    expect(b.sessions.length).toBe(3);
    for (const s of b.sessions) expect(Number.isInteger(s.dayOfWeek) && s.dayOfWeek >= 0 && s.dayOfWeek <= 6, JSON.stringify(s)).toBe(true);
  });
  it('no plan → hasPlan false with the nullable keys PRESENT as null (not absent) and sessions []', async () => {
    at('2026-12-16T09:00:00Z');
    const b = await body();
    expectIosContract('dashboard.weekly', b);
    expect(b.hasPlan).toBe(false);
    expect(b.sessions).toEqual([]);
    for (const k of ['weekTarget', 'planCoach', 'publishedAt']) expect(b, k).toHaveProperty(k, null);
  });
  it('a failed plan read → 500, never a "no plan this week" the app would cache as the offline answer', async () => {
    at('2026-12-16T09:00:00Z');
    plans = [plan('2026-12-13', [run(1, 5000)])];
    answer = (q) => (q.table === 'weekly_plans' ? { data: null, error: { message: 'canceling statement due to statement timeout' } } : dbFor(q));
    const res = await weekly.GET(req());
    expect(res.status).toBe(500);
    const b = await res.json();
    expect(b).toEqual({ error: 'Failed to fetch weekly data' });
    expect(JSON.stringify(b)).not.toMatch(/statement timeout/);
  });
});

describe('GET /api/dashboard/weekly — calendar boundaries in Israel time', () => {
  const weekAt = async (iso: string) => { at(iso); return (await body()).currentWeekStart; };
  it('month and year boundaries: the Sunday is in the previous month / year when it should be', async () => {
    expect(await weekAt('2026-12-31T10:00:00Z')).toBe('2026-12-27'); // Thu 31 Dec
    expect(await weekAt('2027-01-01T10:00:00Z')).toBe('2026-12-27'); // Fri 1 Jan → still the Dec 27 week
    expect(await weekAt('2027-01-02T17:59:00Z')).toBe('2026-12-27'); // Sat 19:59 Israel
    expect(await weekAt('2027-01-02T18:00:00Z')).toBe('2027-01-03'); // Sat 20:00 Israel → next year's first Sunday
  });
  it('Israel midnight exactly: Sun 00:00 (Sat 22:00 UTC) and Sat 23:59:59 are the same displayed week', async () => {
    expect(await weekAt('2026-12-19T21:59:59Z')).toBe('2026-12-20');
    expect(await weekAt('2026-12-19T22:00:00Z')).toBe('2026-12-20');
    expect(await weekAt('2026-12-20T21:59:59Z')).toBe('2026-12-20'); // Sun 23:59:59 Israel
  });
  it('the Saturday the clocks go back (IDT→IST, 2026-10-25): 20:00 is still Israel wall-clock', async () => {
    expect(await weekAt('2026-10-24T16:59:00Z')).toBe('2026-10-18'); // Sat 19:59 IDT
    expect(await weekAt('2026-10-24T17:00:00Z')).toBe('2026-10-25'); // Sat 20:00 IDT
  });
  it('Monday is never a week start (the activity week is Mon-anchored; this one is not)', async () => {
    expect(await weekAt('2026-12-21T00:30:00Z')).toBe('2026-12-20'); // Mon 02:30 Israel
  });
});
