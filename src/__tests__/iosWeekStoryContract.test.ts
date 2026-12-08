import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * PWA gaps 8-10 (01.12): GET /api/week-story against its iOS contract (week-story), with
 * the real loadWeekStory over a table → rows fake. An admin `at` (a Saturday) pins the
 * story window so the test does not depend on today's weekday. Its own file because the
 * other contract tests stub lib/week-story/server.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const SATURDAY = '2026-11-28';

let tables: Record<string, unknown[]> = {};
let acts: unknown[] = [];
let caller: Record<string, unknown> = {};

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const rows = () => (tables[table] ?? []) as Record<string, unknown>[];
      const one = () => rows().find((r) => eqs.every(([k, v]) => !(k in r) || r[k] === v)) ?? null;
      // Every other filter / modifier (like, ilike, contains, …) is a no-op that keeps chaining.
      const c: any = new Proxy({}, { get: (t: any, k) => (k in t ? t[k] : () => c) });
      c.eq = (k: string, v: unknown) => { eqs.push([k, v]); return c; };
      c.maybeSingle = () => Promise.resolve({ data: one(), error: null });
      c.single = () => Promise.resolve({ data: one(), error: null });
      c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null, count: 0 }).then(ok, bad);
      return c;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => acts }));

const get = (qs: string) => new Request(`http://x/api/week-story${qs}`, { headers: { authorization: 'Bearer t' } });

beforeEach(() => {
  caller = { athleteId: ME, isStaff: false, isSuperUser: true, role: 'admin', email: 'admin@x.test' };
  tables = { athletes: [{ id: ME, name: 'Ofer Runner', is_academy: false, notification_prefs: { weekStory: { hidePack: true } } }] };
  acts = [];
});

describe('GET /api/week-story fits the iOS contract', () => {
  it('a week with runs → the story', async () => {
    acts = [
      { id: 'r1', activity_name: 'Easy', activity_type: 'running', start_time: '2026-11-23T06:30:00', distance: 10000, duration: 3300 },
      { id: 'r2', activity_name: 'Long', activity_type: 'running', start_time: '2026-11-27T06:00:00', distance: 21000, duration: 6900 },
      { id: 'r0', activity_name: 'Last week', activity_type: 'running', start_time: '2026-11-17T06:30:00', distance: 8000, duration: 2700 },
    ];
    const { GET } = await import('@/app/api/week-story/route');
    const res = await GET(get(`?at=${SATURDAY}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.story).toMatchObject({ athleteId: ME, hidePack: true, window: { weekStart: '2026-11-22', weekEnd: SATURDAY } });
    expect(body.story.numbers.runs).toBe(2);
    expectIosContract('week-story', body);
  });

  it('a week without a run → { story: null }', async () => {
    const { GET } = await import('@/app/api/week-story/route');
    const res = await GET(get(`?at=${SATURDAY}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ story: null });
    expectIosContract('week-story', body);
  });
});
