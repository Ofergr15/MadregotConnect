// RR-24: an academy manager sees every pack as numbers and the planned week, and nobody in it.
// Everybody else's answer is as it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { COACH_ID } from '@/lib/constants';
import { buildOverview } from '@/lib/coach/packs-overview';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, flagOn: true, pushed: [] as Array<{ athleteIds: string[] }> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: h.caller }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: h.flagOn ? [{ feature: 'coach_packs_overview', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
}));
vi.mock('@/app/api/garmin/push-workouts/route', () => ({
  POST: async (req: Request) => { h.pushed.push(await req.json()); return Response.json({ results: [] }); },
}));

const { GET, POST } = await import('@/app/api/coach/packs/overview/route');

const WEEK = '2026-12-20';
const PACKS = [
  { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'SUB 2:30' },
  { id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'Group B - SUB 2:35' },
  { id: 'aaaaaaaa-0000-4000-8000-000000000003', name: 'Group C - SUB 2:45' },
  // Not a pack, and its name is a person's.
  { id: 'aaaaaaaa-0000-4000-8000-000000000009', name: 'Runner Zero friends' },
];
const step = (pace: number) => ({ type: 'interval', name: 'Tempo', targetPaceMinPerKm: pace, durationType: 'distance', durationValue: 10_000 });
const week = (pace: number) => ({ workouts: [{ dayOfWeek: 2, name: 'Tempo', workoutKey: 'key-tempo', expectedDistanceM: 10_000, steps: [step(pace)] }] });
const PLAN = { group1: week(210), group2: week(220), group3: week(230) };

/** Eight in pack 1, four in pack 2, three in pack 3: enough, just enough, too few. */
const SIZES = [8, 4, 3];
const people = SIZES.flatMap((n, p) => Array.from({ length: n }, (_, i) => ({
  id: `bbbbbbbb-0000-4000-8000-0000000${p + 1}00${i}`, name: `Runner P${p + 1}N${i}`, email: `p${p + 1}n${i}@example.test`, avatar_url: `https://img.example.test/p${p + 1}n${i}.jpg`,
  group_id: PACKS[p].id, coach_id: COACH_ID, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z',
})));
const noon = `${WEEK}T09:00:00Z`;

// A Wednesday: on a real Saturday night the week shown would be another one.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  h.flagOn = true; h.pushed = [];
  db = createMemoryDb({ schema: {
    groups: ['id', 'name', 'coach_id'],
    athletes: ['id', 'name', 'email', 'avatar_url', 'group_id', 'coach_id', 'status', 'approved', 'created_at', 'last_seen_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'name', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
    workout_library: ['id', 'workout', 'group_number'],
  } });
  db.tables.groups.push(...PACKS.map((p) => ({ ...p, coach_id: COACH_ID })));
  db.tables.athletes.push(...people);
  db.tables.weekly_plans.push({ id: 'cccccccc-0000-4000-8000-000000000001', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: PLAN, created_at: '2026-01-01T00:00:00Z' });
  db.tables.athlete_activities.push(...people.map((a, i) => ({
    id: `dddddddd-0000-4000-8000-00000000000${i.toString(16)}`, athlete_id: a.id, name: `Morning run of ${a.name}`, start_time: noon, distance: 5000, duration: 1500,
    moving_duration: 1500, average_pace: 5, average_hr: 150, activity_type: 'running', source: 'garmin',
  })));
  db.tables.workout_library.push({ id: 'L1', workout: { dayOfWeek: 0, name: '6 x 1', steps: [] } });
});

const as = (...roles: string[]) => {
  h.caller = { email: 'x@example.test', athleteId: 'staff', role: roles[0], roles, isStaff: roles.some((r) => r !== 'runner'), isSuperUser: false };
};
const get = () => GET(new Request('http://x/api/coach/packs/overview', { headers: { authorization: 'Bearer t' } }));
const post = () => POST(new NextRequest('http://x/api/coach/packs/overview', {
  method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ libraryItemId: 'L1', packId: PACKS[0].id, date: '2099-01-06' }),
}));
/** The answer as it was before RR-24. */
const before = () => JSON.stringify(buildOverview({
  weekStart: WEEK, plan: { id: 'cccccccc-0000-4000-8000-000000000001', parsed_workouts: PLAN }, groups: PACKS,
  memberCounts: new Map(PACKS.slice(0, 3).map((p, i) => [p.id, SIZES[i]])),
}));

describe('the academy manager', () => {
  beforeEach(() => as('academy_coach', 'academy_manager'));

  it('gets every pack: its planned week and its totals', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j).toMatchObject({ view: 'numbers', weekStart: WEEK, hasPlan: true });
    expect(j.days[0]).toMatchObject({ dayOfWeek: 2, name: 'Tempo', paceText: '3:30 (3:40) ((3:50))' });
    expect(j.packs.map((p: { index: number }) => p.index)).toEqual([1, 2, 3]);
    expect(j.packs[0]).toMatchObject({ id: 'pack-1', displayName: 'Group 1', hidden: false, memberCount: 8, numbers: { kmPlanned: 80, kmDone: 40, kmDonePct: 50, ranThisWeek: 8 } });
    expect(j.packs[0].numbers.trend).toHaveLength(6);
    expect(j.packs[1]).toMatchObject({ hidden: false, memberCount: 4 });
    expect(j.packs[1].days[0].paceText).toBe('3:40');
  });

  it('a pack under four has its planned week and no number, not even its size', async () => {
    const three = (await (await get()).json()).packs[2];
    expect(three).toMatchObject({ index: 3, hidden: true, memberCount: null, numbers: null });
    expect(three.days).toHaveLength(1);
  });

  it('nothing in the whole answer names or points at anybody', async () => {
    const text = await (await get()).text();
    const keys = new Set<string>(); const values: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); }
      else values.push(String(v));
    };
    walk(JSON.parse(text));
    // Exactly these fields; one more is a decision somebody has to make.
    expect([...keys].sort()).toEqual(['date', 'dayOfWeek', 'days', 'displayName', 'donePct', 'hasPlan', 'hex', 'hidden', 'id', 'index', 'kmDone', 'kmDonePct', 'kmPlanned',
      'memberCount', 'name', 'numbers', 'packPaces', 'paceText', 'packs', 'ranThisWeek', 'ranToday', 'sessionsDone', 'sessionsDonePct', 'sessionsPlanned', 'steps', 'trend', 'view', 'weekStart'].sort());
    const secrets = [...people, ...PACKS].flatMap((r) => Object.entries(r).filter(([k]) => ['id', 'name', 'email', 'avatar_url'].includes(k)).map(([, v]) => String(v)))
      .concat(db.tables.athlete_activities.flatMap((a) => [a.id, a.name]), 'cccccccc-0000-4000-8000-000000000001');
    for (const s of secrets) expect(text).not.toContain(s);
    // No database id of any kind, and `id` / `name` hold only a pack's key and a planned session's name.
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(values.filter((v) => /^pack-/.test(v))).toEqual(['pack-1', 'pack-2', 'pack-3']);
    expect(values.filter((v) => /[a-z]/i.test(v) && !/^(pack-\d|Group \d|Tempo|numbers|true|false|null|#[0-9a-f]+)$/i.test(v))).toEqual([]);
  });

  it('one who is a manager and no other staff gets the same', async () => {
    as('runner', 'academy_manager');
    expect((await (await get()).json()).view).toBe('numbers');
  });

  it('with no plan for the week there are packs and no days', async () => {
    db.tables.weekly_plans.length = 0;
    expect(await (await get()).json()).toMatchObject({ hasPlan: false, days: [], packs: [{ days: [] }, { days: [] }, { days: [] }] });
  });

  it('while the feature is off: 404 like everybody', async () => {
    h.flagOn = false;
    expect((await get()).status).toBe(404);
  });
});

describe('Saturday night, when the next week is already shown (R38-01)', () => {
  const THIS = '2026-12-20'; const NEXT = '2026-12-27';
  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
    db.tables.weekly_plans.length = 0;
    db.tables.weekly_plans.push(...[THIS, NEXT].map((w, i) => ({
      id: `cccccccc-0000-4000-8000-00000000001${i}`, coach_id: COACH_ID, athlete_id: null, week_start_date: w, parsed_workouts: PLAN, created_at: '2026-01-01T00:00:00Z',
    })));
    for (const a of db.tables.athlete_activities) a.start_time = `${THIS}T09:00:00Z`;
  };
  beforeEach(() => as('academy_coach', 'academy_manager'));

  it('19:59: the week that ends, with what was done', async () => {
    at('2026-12-26T17:59:00Z');
    const j = await (await get()).json();
    expect(j.weekStart).toBe(THIS);
    expect(j.packs[0].numbers).toMatchObject({ kmPlanned: 80, kmDone: 40, kmDonePct: 50, ranThisWeek: 8, ranToday: 0, sessionsPlanned: 8 });
  });

  it('20:00: the next week, planned only; nothing says 0 done', async () => {
    at('2026-12-26T18:00:00Z');
    const j = await (await get()).json();
    expect(j.weekStart).toBe(NEXT);
    expect(j.packs[0].days).toHaveLength(1);
    const { trend, ...n } = j.packs[0].numbers;
    expect(n).toEqual({ sessionsPlanned: null, sessionsDone: null, sessionsDonePct: null, kmPlanned: 80, kmDone: null, kmDonePct: null, ranThisWeek: null, ranToday: null });
    expect(trend.at(-1)).toEqual({ weekStart: NEXT, kmPlanned: 80, kmDone: null, donePct: null });
    expect(trend.at(-2)).toEqual({ weekStart: THIS, kmPlanned: 80, kmDone: 40, donePct: 50 });
  });

  it('Sunday 00:00 in Israel: the week has begun, and a 0 is a real one', async () => {
    at('2026-12-26T22:00:00Z');
    const j = await (await get()).json();
    expect(j.weekStart).toBe(NEXT);
    expect(j.packs[0].numbers).toMatchObject({ kmPlanned: 80, kmDone: 0, kmDonePct: 0, ranThisWeek: 0, ranToday: 0, sessionsPlanned: 0, sessionsDone: 0, sessionsDonePct: null });
    expect(j.packs[0].numbers.trend.at(-1)).toMatchObject({ kmDone: 0, donePct: 0 });
  });
});

describe('everybody else gets what they got', () => {
  it.each([['admin'], ['coach'], ['academy_coach'], ['coach', 'academy_manager'], ['admin', 'academy_manager']])('%s %s', async (...roles) => {
    as(...roles.filter(Boolean));
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(before());
  });
  it('the super user, also when a manager', async () => {
    as('runner', 'academy_manager'); h.caller.isSuperUser = true;
    expect(await (await get()).text()).toBe(before());
  });
  it('a runner is refused', async () => {
    as('runner');
    expect((await get()).status).toBe(403);
  });
});

describe('sending a library workout to a whole pack', () => {
  it.each([[['admin']], [['coach']], [['academy_coach']], [['academy_coach', 'academy_manager']], [['coach', 'academy_coach']], [['admin', 'academy_manager']]])('%j can, as before', async (roles) => {
    as(...roles);
    expect((await post()).status).toBe(200);
    expect(h.pushed).toHaveLength(1);
    expect(h.pushed[0].athleteIds).toHaveLength(8);
  });
  it('the super user can', async () => {
    as('runner'); h.caller.isSuperUser = true;
    expect((await post()).status).toBe(200);
  });
});
