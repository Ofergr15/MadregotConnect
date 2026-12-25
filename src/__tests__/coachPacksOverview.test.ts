import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { buildOverview, stepPaceText, workoutForDate } from '@/lib/coach/packs-overview';

/**
 * Roi 12.12 item 10 — GET/POST /api/coach/packs/overview: staff gate, flag-off 404, the club
 * pace notation per step, packs numbered by resolveGroup(), and the push forwarded to
 * POST /api/garmin/push-workouts with the pack's members.
 */
type Row = Record<string, unknown>;
let denied: Response | null = null;
let flagOn = true;
let tables: Record<string, Row[]> = {};
let libraryMissing = false;
const pushed: unknown[] = [];

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  const b: Record<string, unknown> = {};
  const rows = () => (tables[table] || []).filter((r) => filters.every((f) => f(r)));
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.is = (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; };
  b.order = () => b;
  b.limit = () => b;
  b.maybeSingle = () => Promise.resolve(table === 'workout_library' && libraryMissing
    ? { data: null, error: { code: '42P01', message: 'relation "workout_library" does not exist' } }
    : { data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok);
  return b;
}
const fakeDb = { from: (t: string) => builder(t) };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaff: async () => denied,
  requireStaffCaller: async () => ({ denied, caller: { isStaff: true, isSuperUser: false, role: 'coach' } }),
}));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: flagOn ? [{ feature: 'coach_packs_overview', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/app/api/garmin/push-workouts/route', () => ({
  POST: async (req: Request) => {
    pushed.push({ auth: req.headers.get('authorization'), body: await req.json() });
    return Response.json({ results: [{ athleteId: 'a1', status: 'success' }] });
  },
}));

const plan = {
  group1: { workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'k1', steps: [{ type: 'interval', name: 'Tempo', targetPaceMinPerKm: 210 }] }] },
  group2: { workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'k1', steps: [{ type: 'interval', name: 'Tempo', targetPaceMinPerKm: 220 }] }] },
  group3: { workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'k1', steps: [{ type: 'interval', name: 'Tempo', targetPaceMinPerKm: 230 }] }] },
};

beforeEach(() => {
  denied = null; flagOn = true; libraryMissing = false; pushed.length = 0;
  tables = {
    groups: [{ id: 'g2', name: 'Group 2', coach_id: 'c1' }, { id: 'g1', name: 'SUB 2:30', coach_id: 'c1' }],
    weekly_plans: [{ id: 'p1', parsed_workouts: plan, week_start_date: '', athlete_id: null }],
    athletes: [{ id: 'a1', name: 'A', group_id: 'g1', status: 'active' }, { id: 'a2', name: 'B', group_id: 'g1', status: 'active' }],
    workout_library: [{ id: 'L1', workout: { dayOfWeek: 0, name: '6 × 1 ק״מ', steps: [] } }],
  };
});

const req = (method: string, body?: unknown) => new NextRequest('http://x/api/coach/packs/overview', {
  method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}),
});

describe('pure helpers', () => {
  it('club notation from joined pack paces', () => {
    expect(stepPaceText({ type: 'interval', targetPaceMinPerKm: 210, groupPaces: [{ min: 210, max: 210 }, { min: 220, max: 220 }, { min: 230, max: 230 }] } as never)).toBe('3:30 (3:40) ((3:50))');
    expect(stepPaceText({ type: 'recovery' } as never)).toBeNull();
  });
  it('numbers packs through resolveGroup and puts every pace on the club day', () => {
    const o = buildOverview({ weekStart: '2026-12-13', plan: { id: 'p1', parsed_workouts: plan }, groups: tables.groups as never, memberCounts: new Map([['g1', 2]]) });
    expect(o.packs.map((p) => [p.id, p.index])).toEqual([['g1', 1], ['g2', 2]]);
    expect(o.days[0]).toMatchObject({ date: '2026-12-15', paceText: '3:30 (3:40) ((3:50))' });
    expect(o.packs[1].days[0].paceText).toBe('3:40');
    expect(o.packs[0].push).toEqual({ packId: 'g1', athleteCount: 2 });
  });
  it('places a library workout on the date’s weekday', () => {
    expect(workoutForDate({ dayOfWeek: 0 }, '2026-12-15').dayOfWeek).toBe(2);
  });
});

describe('GET/POST /api/coach/packs/overview', () => {
  it('refuses a non-staff caller', async () => {
    denied = Response.json({ error: 'Staff only' }, { status: 403 });
    const { GET, POST } = await import('@/app/api/coach/packs/overview/route');
    expect((await GET(req('GET'))).status).toBe(403);
    expect((await POST(req('POST', {}))).status).toBe(403);
  });
  it('404 while the flag is off', async () => {
    flagOn = false;
    const { GET } = await import('@/app/api/coach/packs/overview/route');
    expect((await GET(req('GET'))).status).toBe(404);
  });
  it('GET answers the overview shape', async () => {
    tables.weekly_plans[0].week_start_date = (await import('@/lib/plans/workout-parsing')).getDisplayWeekStart(new Date());
    const { GET } = await import('@/app/api/coach/packs/overview/route');
    const j = await (await GET(req('GET'))).json();
    expect(j).toMatchObject({ hasPlan: true, planId: 'p1' });
    expect(j.packs[0]).toMatchObject({ id: 'g1', index: 1, memberCount: 2 });
  });
  it('POST forwards the library workout to the pack through push-workouts', async () => {
    const { POST } = await import('@/app/api/coach/packs/overview/route');
    const res = await POST(req('POST', { libraryItemId: 'L1', packId: 'g1', date: '2099-01-06' }));
    expect(res.status).toBe(200);
    expect(pushed[0]).toMatchObject({ auth: 'Bearer t', body: { athleteIds: ['a1', 'a2'], weekStartDate: '2099-01-04', workouts: [{ dayOfWeek: 2 }] } });
  });
  it('POST validates and answers 503 before migration 406', async () => {
    const { POST } = await import('@/app/api/coach/packs/overview/route');
    expect((await POST(req('POST', { packId: 'g1', date: '2099-01-06' }))).status).toBe(400);
    expect((await POST(req('POST', { libraryItemId: 'L1', packId: 'g1', date: '2000-01-01' }))).status).toBe(400);
    libraryMissing = true;
    expect((await POST(req('POST', { libraryItemId: 'L1', packId: 'g1', date: '2099-01-06' }))).status).toBe(503);
  });
});
