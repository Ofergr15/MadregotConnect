import { beforeEach, describe, expect, it, vi } from 'vitest';
import { israelToday } from '@/lib/utils';

// GET /api/athletes/[id]/stats — Sentry MADREGOT-WEB-6 (N+1 API calls). Counts every Supabase
// request the route sends: the number must follow the pages that exist, never the runs.
const ME = '11111111-1111-1111-1111-111111111111';
const MATE = '22222222-2222-2222-2222-222222222222';
const CAP = 1000; // PostgREST's db-max-rows
let caller = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner' };

type Run = { id: string; athlete_id: string; start_time: string; distance: number; duration: number; laps: unknown[] };
let runs: Run[] = [];
let feed: Array<{ activity_id: string; payload: { hiddenFields: string[] } }> = [];
type Op = [method: string, ...args: unknown[]];
let calls: Array<{ table: string; ops: Op[] }> = [];

const makeRuns = (n: number): Run[] => {
  const t0 = Date.parse(`${israelToday()}T06:00:00Z`);
  return Array.from({ length: n }, (_, i) => ({
    id: `r${i}`, athlete_id: ME, start_time: new Date(t0 - i * 86_400_000 / 2).toISOString(),
    distance: 10_000, duration: 3_000, laps: [{ distance: 1000, duration: 300 }],
  }));
};

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  mayActFor: (c: typeof caller, t: string) => c.isStaff || c.athleteId === t,
}));
vi.mock('@/lib/supabase/server', () => {
  const from = (table: string) => {
    const ops: Op[] = [];
    const arg = (m: string) => ops.find((o) => o[0] === m);
    const run = () => {
      calls.push({ table, ops });
      if (table === 'athlete_activities') {
        const [, lo, hi] = (arg('range') ?? ['range', 0, CAP - 1]) as [string, number, number];
        const counted = !!(arg('select')?.[2] as { count?: string } | undefined)?.count;
        return { data: runs.slice(lo, Math.min(hi + 1, lo + CAP)), error: null, count: counted ? runs.length : null };
      }
      if (table === 'feed_items') return { data: feed.slice(0, CAP), error: null };
      if (arg('maybeSingle')) return { data: table === 'athletes' ? { default_hidden_fields: [] } : null, error: null };
      return { data: [], error: null };
    };
    const chain: object = new Proxy({}, {
      get: (_t, k: string) => (k === 'then'
        ? (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(run).then(res, rej)
        : (...a: unknown[]) => { ops.push([k, ...a]); return chain; }),
    });
    return chain;
  };
  return { createServerClient: () => ({ from }) };
});

const { GET } = await import('@/app/api/athletes/[id]/stats/route');
const load = async (qs = '') => {
  calls = [];
  const res = await GET(new Request(`https://x.test/api/athletes/${ME}/stats${qs}`), { params: Promise.resolve({ id: ME }) });
  expect(res.status).toBe(200);
  return res.json();
};
const count = (table: string) => calls.filter((c) => c.table === table).length;

describe('stats: Supabase calls per request', () => {
  beforeEach(() => {
    caller = { athleteId: MATE, isStaff: false, isSuperUser: false, role: 'runner' };
    feed = [];
  });

  it('a history just over one page reads two pages of runs and two of laps, not nine of each', async () => {
    runs = makeRuns(1001);
    const body = await load();
    expect(count('athlete_activities')).toBe(4);
    expect(body.recentRuns).toHaveLength(5);
  });

  it('a long history reads exactly its pages, and every run of it', async () => {
    runs = makeRuns(3870);
    const body = await load();
    expect(count('athlete_activities')).toBe(8);
    expect(JSON.stringify(body)).toContain('38700'); // all-time km: nothing truncated
  });

  it('the hidden-fields read is one request however many runs the window holds', async () => {
    runs = makeRuns(40);
    await load('?weeks=52');
    const small = calls.length;
    expect(count('feed_items')).toBe(1);

    runs = makeRuns(720); // ~360 days at two a day: five requests when chunked by 150 ids
    await load('?weeks=52');
    expect(count('feed_items')).toBe(1);
    expect(calls.length).toBe(small);
  });

  it('that one request is scoped to the owner and covers the oldest run shown', async () => {
    runs = makeRuns(3); // all recent
    runs[2].start_time = '2020-01-01T06:00:00.000Z'; // outside the week table, still in the recent list
    feed = [{ activity_id: 'r2', payload: { hiddenFields: ['pace'] } }];
    const body = await load();
    const ops = calls.find((c) => c.table === 'feed_items')!.ops;
    expect(ops).toContainEqual(['eq', 'athlete_activities.athlete_id', ME]);
    expect(ops).toContainEqual(['gte', 'athlete_activities.start_time', '2020-01-01T06:00:00.000Z']);
    const hidden = body.recentRuns.find((r: { id: string }) => r.id === 'r2');
    expect(hidden).toMatchObject({ paceHidden: true, paceSecPerKm: null, durationSec: null });
  });

  it('a hidden-fields answer at the row cap may be truncated, so it masks everything', async () => {
    runs = makeRuns(5);
    feed = Array.from({ length: CAP }, (_, i) => ({ activity_id: `other${i}`, payload: { hiddenFields: ['pace'] } }));
    const body = await load();
    for (const r of body.recentRuns) expect(r.paceSecPerKm).toBeNull();
  });

  it('the owner sends no hidden-fields read at all', async () => {
    caller = { ...caller, athleteId: ME };
    runs = makeRuns(10);
    await load();
    expect(count('feed_items')).toBe(0);
  });
});
