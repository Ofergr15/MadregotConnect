import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * CONTRACT for the native Today screen (plan H1): GET /api/dashboard/weekly. The real route
 * handler (and the real week math in lib/plans) runs against a fake Supabase client; only
 * auth and the DB are faked. If one of these breaks, the native decoder breaks with it —
 * change the app's models in the same change.
 */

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

let caller: { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string } | null = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => (caller
    ? { denied: null, caller }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: null }),
}));

const weekly = await import('@/app/api/dashboard/weekly/route');

const ME = '11111111-1111-4111-8111-111111111111';
const req = () => new Request('http://x/api/dashboard/weekly', { headers: { authorization: 'Bearer t' } });
const run = (dayOfWeek: number, m: number, name = 'ריצה') => ({
  dayOfWeek, name, type: 'easy', steps: [{ type: 'run', durationType: 'distance', durationValue: m }],
});
const plan = (week: string, workouts: unknown[], extra: Record<string, unknown> = {}) => ({
  id: `p-${week}`, week_start_date: week, parsed_workouts: { workouts }, status: 'pushed',
  created_at: `${week}T06:00:00Z`, athlete_id: null, ...extra,
});
let plans: unknown[] = [];
const dbFor = (q: Q) => {
  // The route asks newest-first (and reverses); answer the way Postgres would.
  if (q.table === 'weekly_plans') return { data: [...plans].sort((a: any, b: any) => b.week_start_date.localeCompare(a.week_start_date)), error: null };
  if (q.table === 'athletes') return { data: { is_academy: false, group_id: 'g1' }, error: null };
  if (q.table === 'day_sessions') return { data: [], error: null };
  return { data: null, error: null };
};
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  log.length = 0; caller = { athleteId: ME, isStaff: false, isSuperUser: false }; plans = []; answer = dbFor;
});
afterEach(() => { vi.useRealTimers(); });

describe('GET /api/dashboard/weekly — auth', () => {
  it('no session → 401 (Bearer required)', async () => {
    caller = null;
    expect((await weekly.GET(req())).status).toBe(401);
  });
  it('reads the club plan plus ONLY the caller\'s own personal rows', async () => {
    at('2026-11-20T09:00:00Z');
    await weekly.GET(req());
    const q = log.find((x) => x.table === 'weekly_plans')!;
    expect(q.ops).toContainEqual(['or', `athlete_id.is.null,athlete_id.eq.${ME}`]);
    expect(q.ops).toContainEqual(['limit', 20]);
  });
});

describe('GET /api/dashboard/weekly — shape', () => {
  it('→ the full Today payload for a week with a plan (Sunday-anchored)', async () => {
    at('2026-11-18T09:00:00Z'); // Wednesday 11:00 Israel → plan week starts Sunday 2026-11-15
    plans = [plan('2026-11-08', [run(2, 10000)]), plan('2026-11-15', [run(0, 12000, 'ארוכה'), run(2, 8000)])];
    const res = await weekly.GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('dashboard.weekly', body);
    expect(Object.keys(body).sort()).toEqual([
      'currentWeekStart', 'dailyDistances', 'hasClubPlan', 'hasPlan', 'longRunProgression', 'ownPlan', 'planCoach', 'prevWeekTotal',
      'publishedAt', 'sessions', 'trainingDays', 'typeDistribution', 'weekDelta', 'weekTarget', 'weekTotalMax', 'weekTotalMin', 'weeklyVolumes',
    ]);
    expect(body).toMatchObject({
      currentWeekStart: '2026-11-15', hasPlan: true, hasClubPlan: true, publishedAt: '2026-11-15T06:00:00Z',
      weekTotalMin: 20, weekTotalMax: 20, prevWeekTotal: 10, weekDelta: 100, trainingDays: 2,
      weeklyVolumes: [{ week: '2026-11-08', volume: 10, weekNum: 1 }, { week: '2026-11-15', volume: 20, weekNum: 2 }],
      longRunProgression: [{ week: '2026-11-08', distance: 10 }, { week: '2026-11-15', distance: 12 }],
    });
    // Always 7 entries, Sunday (0) first; a day carries only dayOfWeek — combine with currentWeekStart.
    expect(body.dailyDistances.map((d: any) => d.dayOfWeek)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(Object.keys(body.dailyDistances[0]).sort()).toEqual(['day', 'dayOfWeek', 'max', 'min', 'requiredMax', 'requiredMin', 'sessions', 'type']);
    expect(body.dailyDistances[0]).toMatchObject({ min: 12, max: 12 });
    expect(body.dailyDistances[1]).toMatchObject({ min: 0, max: 0, sessions: [] });
    expect(body.sessions.map((s: any) => [s.dayOfWeek, s.name, s.kmMin])).toEqual([[0, 'ארוכה', 12], [2, 'ריצה', 8]]);
    for (const k of ['key', 'dayOfWeek', 'name', 'type', 'kind', 'partIndex', 'partCount', 'optional', 'kmMin', 'kmMax', 'kmFrom', 'durationSec', 'steps']) {
      expect(body.sessions[0]).toHaveProperty(k);
    }
  });

  it('a week with no plan → hasPlan:false, everything zeroed — NEVER another week\'s plan', async () => {
    at('2026-11-18T09:00:00Z');
    plans = [plan('2026-11-01', [run(2, 10000)])]; // newest plan is two weeks back
    const body = await (await weekly.GET(req())).json();
    expect(body).toMatchObject({
      currentWeekStart: '2026-11-15', hasPlan: false, hasClubPlan: false, publishedAt: null,
      weekTotalMin: 0, weekTotalMax: 0, weekDelta: 0, prevWeekTotal: 0, trainingDays: 0, sessions: [],
    });
    expect(body.dailyDistances).toHaveLength(7);
    expect(body.dailyDistances.every((d: any) => d.min === 0 && d.max === 0)).toBe(true);
    // History still lists the older week.
    expect(body.weeklyVolumes).toEqual([{ week: '2026-11-01', volume: 10, weekNum: 1 }]);
  });

  it('no plan this week but one LAST week → weekDelta 0 (no comparison), not -100', async () => {
    at('2026-11-18T09:00:00Z');
    plans = [plan('2026-11-08', [run(2, 10000)])];
    expect(await (await weekly.GET(req())).json()).toMatchObject({ hasPlan: false, prevWeekTotal: 10, weekDelta: 0 });
  });

  it('FX-2: 20+ plans AFTER the displayed week never push it off the page (bounded at currentWeekStart)', async () => {
    at('2026-12-22T09:00:00Z'); // Tuesday 11:00 Israel → plan week starts Sunday 2026-12-20
    const future = Array.from({ length: 25 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 11, 27 + 7 * i));
      return plan(d.toISOString().slice(0, 10), [run(1, 6000)]);
    });
    plans = [plan('2026-12-13', [run(2, 10000)]), plan('2026-12-20', [run(0, 14000, 'ארוכה')]), ...future];
    // Answer the way Postgres would: honour .lte(week_start_date) and .limit(n) on the newest-first read.
    answer = (q) => {
      if (q.table !== 'weekly_plans') return dbFor(q);
      const lte = q.ops.find((o) => o[0] === 'lte' && o[1] === 'week_start_date')?.[2] as string | undefined;
      const limit = q.ops.find((o) => o[0] === 'limit')?.[1] as number | undefined;
      const rows = (plans as any[]).filter((p) => !lte || p.week_start_date <= lte)
        .sort((a, b) => b.week_start_date.localeCompare(a.week_start_date));
      return { data: limit ? rows.slice(0, limit) : rows, error: null };
    };
    const body = await (await weekly.GET(req())).json();
    expect(body).toMatchObject({ currentWeekStart: '2026-12-20', hasPlan: true, hasClubPlan: true, prevWeekTotal: 10 });
    expect(body.sessions.map((s: any) => [s.dayOfWeek, s.name])).toEqual([[0, 'ארוכה']]);
    // History stops at the displayed week.
    expect(body.weeklyVolumes.map((w: any) => w.week)).toEqual(['2026-12-13', '2026-12-20']);
    const q = log.find((x) => x.table === 'weekly_plans')!;
    expect(q.ops).toContainEqual(['lte', 'week_start_date', '2026-12-20']);
  });

  it('a draft plan is not shown to a runner (hasPlan:false)', async () => {
    at('2026-11-18T09:00:00Z');
    plans = [plan('2026-11-15', [run(1, 5000)], { status: 'draft' })];
    expect(await (await weekly.GET(req())).json()).toMatchObject({ hasPlan: false });
  });

  it('DB/handler failure → 500 { error: "Failed to fetch weekly data", code: "internal" }', async () => {
    at('2026-11-18T09:00:00Z');
    answer = () => { throw new Error('boom'); };
    const res = await weekly.GET(req());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to fetch weekly data', code: 'internal' });
  });
});

describe('GET /api/dashboard/weekly — plan week anchor and Saturday 20:00 Israel rollover', () => {
  const weekAt = async (iso: string) => { at(iso); return (await (await weekly.GET(req())).json()).currentWeekStart; };

  it('the plan week starts on SUNDAY (not the Monday activity week)', async () => {
    expect(await weekAt('2026-11-15T10:00:00Z')).toBe('2026-11-15'); // Sunday
    expect(await weekAt('2026-11-16T10:00:00Z')).toBe('2026-11-15'); // Monday
    expect(await weekAt('2026-11-20T10:00:00Z')).toBe('2026-11-15'); // Friday
  });
  it('Saturday before 20:00 Israel → still this week', async () => {
    expect(await weekAt('2026-11-21T17:59:00Z')).toBe('2026-11-15'); // 19:59 Israel (UTC+2)
  });
  it('Saturday from 20:00 Israel → NEXT week (preview), so dayOfWeek 0 is tomorrow, not "today"', async () => {
    expect(await weekAt('2026-11-21T18:00:00Z')).toBe('2026-11-22'); // 20:00 Israel
    expect(await weekAt('2026-11-21T21:59:00Z')).toBe('2026-11-22'); // 23:59 Israel, still Saturday
  });
  it('the cutoff is Israel wall-clock, so it moves with DST (UTC+3 in summer)', async () => {
    expect(await weekAt('2026-06-13T16:59:00Z')).toBe('2026-06-07'); // Sat 19:59 IDT
    expect(await weekAt('2026-06-13T17:00:00Z')).toBe('2026-06-14'); // Sat 20:00 IDT
  });
  it('Saturday evening UTC that is already Sunday in Israel → the new week', async () => {
    expect(await weekAt('2026-11-21T22:30:00Z')).toBe('2026-11-22'); // Sun 00:30 Israel
  });
  it('after the rollover, weekDelta/prevWeekTotal compare against the week BEFORE the displayed one', async () => {
    plans = [plan('2026-11-15', [run(2, 10000)]), plan('2026-11-22', [run(0, 15000)])];
    at('2026-11-21T19:00:00Z');
    const body = await (await weekly.GET(req())).json();
    expect(body).toMatchObject({ currentWeekStart: '2026-11-22', hasPlan: true, prevWeekTotal: 10, weekDelta: 50 });
  });
});

describe('GET /api/dashboard/weekly — planCoach (X4)', () => {
  const COACH = '22222222-2222-4222-8222-222222222222';
  const RUNNER = '33333333-3333-4333-8333-333333333333';
  const people: Record<string, Record<string, unknown>> = {
    [COACH]: { id: COACH, name: 'קובי', role: 'coach', extra_roles: [] },
    [RUNNER]: { id: RUNNER, name: 'דנה', role: 'runner', extra_roles: [] },
  };
  let versions: unknown[] | 'missing' = [];
  const withVersions = (q: Q) => {
    if (q.table === 'weekly_plan_versions') {
      return versions === 'missing'
        ? { data: null, error: { code: '42P01', message: 'relation "weekly_plan_versions" does not exist' } }
        : { data: versions, error: null };
    }
    if (q.table === 'athletes') {
      const eqId = q.ops.find((o) => o[0] === 'eq' && o[1] === 'id');
      if (eqId) return { data: people[String(eqId[2])] ?? null, error: null };
    }
    return dbFor(q);
  };
  const body = async () => (await weekly.GET(req())).json();
  beforeEach(() => {
    at('2026-11-18T09:00:00Z');
    plans = [plan('2026-11-15', [run(0, 12000)])];
    versions = [];
    answer = withVersions;
  });

  it('names the staff member who published the displayed week\'s plan', async () => {
    versions = [{ published_by: COACH, created_by: RUNNER, published_at: '2026-11-15T06:00:00Z' }];
    const b = await body();
    expect(b.planCoach).toEqual({ id: COACH, name: 'קובי' });
    expectIosContract('dashboard.weekly', b);
    const q = log.find((x) => x.table === 'weekly_plan_versions')!;
    expect(q.ops).toContainEqual(['eq', 'plan_id', 'p-2026-11-15']);
    expect(q.ops).toContainEqual(['eq', 'state', 'published']);
  });

  it('falls back to created_by when published_by is empty', async () => {
    versions = [{ published_by: null, created_by: COACH, published_at: '2026-11-15T06:00:00Z' }];
    expect((await body()).planCoach).toEqual({ id: COACH, name: 'קובי' });
  });

  it('null when the author is not staff, unknown, or there is no version row', async () => {
    versions = [{ published_by: RUNNER, created_by: null, published_at: 'x' }];
    expect((await body()).planCoach).toBeNull();
    versions = [{ published_by: '44444444-4444-4444-8444-444444444444', created_by: null, published_at: 'x' }];
    expect((await body()).planCoach).toBeNull();
    versions = [];
    const b = await body();
    expect(b.planCoach).toBeNull();
    expectIosContract('dashboard.weekly', b);
  });

  it('null before migration 187 (no versions table): the dashboard still answers 200', async () => {
    versions = 'missing';
    const res = await weekly.GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).planCoach).toBeNull();
  });

  it('no plan this week → null, and no versions read', async () => {
    plans = [];
    expect((await body()).planCoach).toBeNull();
    expect(log.some((x) => x.table === 'weekly_plan_versions')).toBe(false);
  });
});

describe('GET /api/dashboard/weekly — ownPlan (the club\'s start place)', () => {
  const WEEK = '2026-11-15';
  const own = (extra: Record<string, unknown> = {}) => plan(WEEK, [run(0, 9000)], { id: 'own', athlete_id: ME, ...extra });
  const club = () => plan(WEEK, [run(0, 12000)]);
  const as = (me: Record<string, unknown>) => { answer = (q) => (q.table === 'athletes' ? { data: me, error: null } : dbFor(q)); };
  const body = async () => (await weekly.GET(req())).json();
  beforeEach(() => at('2026-11-18T09:00:00Z'));

  it('false on the club\'s week, and in a week with no plan', async () => {
    plans = [club()];
    const b = await body();
    expect(b.ownPlan).toBe(false);
    expectIosContract('dashboard.weekly', b);
    plans = [];
    expect((await body()).ownPlan).toBe(false);
  });
  it('true when this week was written for the reader', async () => {
    as({ is_academy: true, group_id: 'g1' });
    plans = [club(), own()];
    const b = await body();
    expect(b.ownPlan).toBe(true);
    expectIosContract('dashboard.weekly', b);
  });
  it('false when only another week was their own', async () => {
    as({ is_academy: true, group_id: 'g1' });
    plans = [own({ week_start_date: '2026-11-08' }), club()];
    expect((await body()).ownPlan).toBe(false);
  });
  it('false for somebody who left the academy and reads the club\'s week again', async () => {
    plans = [club(), own()];
    expect((await body()).ownPlan).toBe(false);
  });
  it('left out when whether their own week counts could not be read, and nothing else changes', async () => {
    plans = [club(), own()];
    answer = (q) => (q.table === 'athletes' ? { data: null, error: { code: '57014', message: 'timeout' } } : dbFor(q));
    const res = await weekly.GET(req());
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).not.toHaveProperty('ownPlan');
    expect(b.hasPlan).toBe(true);
  });
  it('left out for an account with no athlete row, and while somebody else is viewed', async () => {
    plans = [club()];
    caller = { athleteId: null, isStaff: true, isSuperUser: false };
    expect(await body()).not.toHaveProperty('ownPlan');
    caller = { athleteId: ME, isStaff: false, isSuperUser: false, viewingAsBy: 'admin@example.com' };
    expect(await body()).not.toHaveProperty('ownPlan');
  });
});
