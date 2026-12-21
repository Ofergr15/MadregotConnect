import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Task 18: GET /api/activities as the native Week screen calls it
 * (WeekClients.swift: `athleteId=&scope=self&since=&until=&limit=50[&shape=list]`, read by MyRunsParser).
 * The real route and the real resolveVerifiedCaller / requireCallerForAthlete run; only the
 * session resolver, maintenance and the DB are faked. verifiedRouteIdentity.test.ts already pins
 * the gate, `limit` and `scope=self`; this file adds the window, the shapes, and the failure bodies.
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

type Q = { table: string; ops: [string, ...unknown[]][] };
const log: Q[] = [];
let answer: (q: Q) => { data: unknown; error: unknown } = () => ({ data: [], error: null });
function builder(table: string) {
  const q: Q = { table, ops: [] };
  log.push(q);
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'order', 'limit', 'eq', 'gte', 'lt', 'in', 'is', 'not', 'neq', 'or']) {
    b[m] = (...args: unknown[]) => { q.ops.push([m, ...args]); return b; };
  }
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(() => answer(q)).then(ok, bad);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: builder }) }));

const { GET } = await import('@/app/api/activities/route');

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const runner = (over: Record<string, unknown> = {}): Session => ({
  ok: true,
  user: { email: 'r@x.test', athleteId: ME, name: 'Runner', role: 'runner', athleteStatus: 'active', isStaff: false, isSuperUser: false, canApprove: false, ...over },
});
const ROW = (over: Record<string, unknown> = {}) => ({
  id: 'a1', athlete_id: ME, activity_type: 'running', start_time: '2026-12-20T05:30:00+00:00', distance: 10000,
  duration: 3000, moving_duration: 2950, average_pace: 295, splits: [{ km: 1 }], laps: [{ lap: 1 }], athletes: { name: 'Runner' }, ...over,
});
let rows: unknown[] = [];
const dbFor = (q: Q) => (q.table === 'athlete_activities' ? { data: rows, error: null } : { data: [], error: null });
const get = (qs: string) => GET(new Request(`https://x.test/api/activities?${qs}`, { headers: { authorization: 'Bearer t' } }));
const actQueries = () => log.filter((q) => q.table === 'athlete_activities');
const opsOf = (q: Q, m: string) => q.ops.filter(([n]) => n === m).map(([, ...a]) => a);
/** The native Week screen's query, exactly as WeekClients.swift builds it (Sunday plan week → the Monday after, exclusive). */
const NATIVE_WEEK = `athleteId=${ME}&scope=self&since=2026-12-20&until=2026-12-28&limit=50`;

beforeEach(() => {
  log.length = 0;
  session = runner();
  rows = [ROW()];
  answer = dbFor;
});

describe('GET /api/activities — auth (native Bearer)', () => {
  it('no token → 401 { error, code } and no query', async () => {
    session = { ok: false, status: 401, error: 'Missing bearer token' };
    const res = await GET(new Request(`https://x.test/api/activities?${NATIVE_WEEK}`));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'Missing bearer token', code: expect.any(String) });
    expect(log).toEqual([]);
  });
  it('a bad / expired token → 401 and no query', async () => {
    session = { ok: false, status: 401, error: 'Invalid token' };
    const res = await get(NATIVE_WEEK);
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Invalid token');
    expect(log).toEqual([]);
  });
  it("another member's week (their athleteId on my token) → 403 { error: 'forbidden' } before any read, even with since/until/shape", async () => {
    const res = await get(`athleteId=${OTHER}&scope=self&since=2026-12-20&until=2026-12-28&limit=50&shape=list`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', code: 'forbidden' });
    expect(log).toEqual([]);
  });
});

describe('GET /api/activities — the native week window', () => {
  it('since → gte, until → lt (exclusive), own rows only, newest first, limit 50', async () => {
    const res = await get(NATIVE_WEEK);
    expect(res.status).toBe(200);
    const [q] = actQueries();
    expect(opsOf(q, 'eq')).toEqual([['athlete_id', ME]]);
    expect(opsOf(q, 'gte')).toEqual([['start_time', '2026-12-20']]);
    expect(opsOf(q, 'lt')).toEqual([['start_time', '2026-12-28']]);
    expect(opsOf(q, 'order')).toEqual([['start_time', { ascending: false }]]);
    expect(opsOf(q, 'limit')).toEqual([[50]]);
  });
  it('a staff caller with scope=self is still pinned to their own rows in the window', async () => {
    session = runner({ role: 'coach', isStaff: true });
    await get(NATIVE_WEEK);
    expect(opsOf(actQueries()[0], 'eq')).toEqual([['athlete_id', ME]]);
  });
  it('unparseable since/until are dropped (no filter), never a 400 and never passed through', async () => {
    for (const bad of ['yesterday', '2026-13-45', 'not-a-date', '2026-12-20)', '']) {
      log.length = 0;
      const res = await get(`athleteId=${ME}&scope=self&since=${encodeURIComponent(bad)}&until=${encodeURIComponent(bad)}`);
      expect(res.status, bad).toBe(200);
      const [q] = actQueries();
      expect(opsOf(q, 'gte'), bad).toEqual([]);
      expect(opsOf(q, 'lt'), bad).toEqual([]);
      expect(opsOf(q, 'eq'), bad).toEqual([['athlete_id', ME]]);
    }
  });
  it('a full ISO instant (Israel midnight as UTC) passes through untouched', async () => {
    await get(`athleteId=${ME}&scope=self&since=${encodeURIComponent('2026-12-19T22:00:00Z')}&until=${encodeURIComponent('2026-12-27T22:00:00Z')}`);
    const [q] = actQueries();
    expect(opsOf(q, 'gte')).toEqual([['start_time', '2026-12-19T22:00:00Z']]);
    expect(opsOf(q, 'lt')).toEqual([['start_time', '2026-12-27T22:00:00Z']]);
  });
  it('a huge limit is clamped to 200', async () => {
    await get(`athleteId=${ME}&scope=self&limit=99999999`);
    expect(opsOf(actQueries()[0], 'limit')).toEqual([[200]]);
  });
});

describe('GET /api/activities — what the native decoder reads', () => {
  it('the native week query (both shapes) fits activities.list; null stats stay null, not absent', async () => {
    rows = [ROW(), ROW({ id: 'a2', duration: null, moving_duration: null, average_pace: null, athletes: null })];
    for (const qs of [NATIVE_WEEK, `${NATIVE_WEEK}&shape=list`]) {
      const body = await (await get(qs)).json();
      expectIosContract('activities.list', body);
      const a2 = body.activities[1];
      for (const k of ['duration', 'moving_duration', 'average_pace']) {
        expect(a2, `${qs} ${k}`).toHaveProperty(k, null);
      }
      // The join is flattened: athlete_name always a string, `athletes` never on the wire.
      expect(a2.athlete_name).toBe('Unknown');
      expect(body.activities.every((a: Record<string, unknown>) => !('athletes' in a))).toBe(true);
    }
  });
  it('an empty week → { activities: [] } (not null, not absent)', async () => {
    rows = [];
    const body = await (await get(NATIVE_WEEK)).json();
    expect(body).toEqual({ activities: [] });
    expectIosContract('activities.list', body);
  });
  it('a null data with no error is still { activities: [] }', async () => {
    answer = (q) => (q.table === 'athlete_activities' ? { data: null, error: null } : { data: [], error: null });
    expect(await (await get(NATIVE_WEEK)).json()).toEqual({ activities: [] });
  });
  it('shape=list selects no splits/laps/gps; the default shape keeps splits/laps and never gps_points', async () => {
    await get(`${NATIVE_WEEK}&shape=list`);
    await get(NATIVE_WEEK);
    const [list, dflt] = actQueries().map((q) => String(opsOf(q, 'select')[0][0]));
    for (const col of ['splits', 'laps', 'gps_points']) expect(list).not.toMatch(new RegExp(`\\b${col}\\b`));
    expect(dflt).toMatch(/\bsplits\b/);
    expect(dflt).toMatch(/\blaps\b/);
    expect(dflt).not.toMatch(/\bgps_points\b/);
  });
  it('shape=volume wins over include=gps: four columns, no athlete_name stamped', async () => {
    rows = [{ id: 'a1', athlete_id: ME, start_time: '2026-12-20T05:30:00Z', distance: 10000 }];
    const body = await (await get(`athleteId=${ME}&scope=self&shape=volume&include=gps`)).json();
    expect(String(opsOf(actQueries()[0], 'select')[0][0]).replace(/\s+/g, ' ').trim()).toBe('id, athlete_id, start_time, distance');
    expect(body).toEqual({ activities: rows });
  });
  it('include=gps falls back to the lean columns when the gps select errors', async () => {
    let n = 0;
    answer = (q) => (q.table === 'athlete_activities' ? (n++ === 0 ? { data: null, error: { message: 'gps_points too big' } } : { data: rows, error: null }) : { data: [], error: null });
    const res = await get(`athleteId=${ME}&scope=self&include=gps`);
    expect(res.status).toBe(200);
    const [first, second] = actQueries().map((q) => String(opsOf(q, 'select')[0][0]));
    expect(first).toMatch(/gps_points/);
    expect(second).not.toMatch(/gps_points/);
    expect((await res.json()).activities).toHaveLength(1);
  });
});

describe('GET /api/activities — error body', () => {
  it('a DB error → 500 with the fixed { error, code: internal } — never the DB text', async () => {
    answer = (q) => (q.table === 'athlete_activities' ? { data: null, error: { message: 'relation "secret_col" does not exist' } } : { data: [], error: null });
    const res = await get(NATIVE_WEEK);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Failed to fetch', code: 'internal' });
    expect(JSON.stringify(body)).not.toMatch(/secret_col/);
  });
});
