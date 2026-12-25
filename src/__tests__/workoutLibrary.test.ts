import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * T122 — the workout library. The pure row builder, the best-effort save (flag on/off, missing
 * table, never throws), and the real GET /api/workouts/library handler against a fake Supabase
 * client: staff gate, flag-off 404, filters, and the clean `{ available: false }` before
 * migration 406 is applied (no raw PostgREST error reaches the client).
 */

type Row = Record<string, unknown>;
let libraryRows: Row[] = [];
let libraryError: unknown = null;
let flagOn = true;
/** People the switch is on for one by one. */
let people: string[] = [];
const upserts: Array<{ rows: Row[]; opts: unknown }> = [];

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let limit = Infinity;
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.gte = (c: string, v: number) => { filters.push((r) => r[c] != null && Number(r[c]) >= v); return b; };
  b.lte = (c: string, v: number) => { filters.push((r) => r[c] != null && Number(r[c]) <= v); return b; };
  b.or = (expr: string) => {
    // Only the form readWorkoutLibrary sends: `<col>.eq.<n>,<col>.is.null`.
    const m = /^(\w+)\.eq\.(\d+),(\w+)\.is\.null$/.exec(expr);
    if (!m || m[1] !== m[3]) throw new Error(`unexpected or(): ${expr}`);
    const [, col, n] = m;
    filters.push((r) => r[col] == null || r[col] === Number(n));
    return b;
  };
  b.order = () => b;
  b.limit = (n: number) => { limit = n; return b; };
  b.upsert = (rows: Row[], opts: unknown) => {
    upserts.push({ rows, opts });
    return Promise.resolve({ error: libraryError });
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    if (table !== 'workout_library') return Promise.resolve({ data: [], error: null }).then(res, rej);
    if (libraryError) return Promise.resolve({ data: null, error: libraryError }).then(res, rej);
    return Promise.resolve({ data: libraryRows.filter((r) => filters.every((f) => f(r))).slice(0, limit), error: null }).then(res, rej);
  };
  return b;
}
const fakeDb = { from: (t: string) => builder(t) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({
    rows: [
      ...(flagOn ? [{ feature: 'workout_library', scope_type: 'club', scope_id: '*', enabled: true }] : []),
      ...people.map((id) => ({ feature: 'workout_library', scope_type: 'athlete', scope_id: id, enabled: true })),
    ],
    failed: false,
  }),
  athleteFacts: async (id: string) => ({ id, groupId: null, role: 'coach', isAcademy: false }),
}));
let denied: Response | null = null;
let callerId: string | null = 'staff-1';
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied, caller: { athleteId: callerId } }) }));

const lib = await import('@/lib/workouts/library');
const { GET } = await import('@/app/api/workouts/library/route');

const intervals: ParsedWorkout = {
  dayOfWeek: 2,
  name: 'יום שלישי',
  workoutName: '6 × 1 ק״מ',
  workoutKey: 'tue-1',
  clipboardImageUrl: 'https://x/img.png',
  steps: [
    { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
    {
      order: 2, type: 'interval', durationType: 'distance', durationValue: 6000, targetType: 'no_target', repeatCount: 6,
      repeatSteps: [
        { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 210, targetPaceMaxPerKm: 220 },
        { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
      ],
    },
    { order: 3, type: 'cooldown', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
  ],
} as ParsedWorkout;
const restDay = { dayOfWeek: 6, name: 'מנוחה', steps: [] } as unknown as ParsedWorkout;

const get = async (qs = '') => {
  const res = await GET(new Request(`http://x/api/workouts/library${qs}`));
  return { status: res.status, text: await res.text() };
};

beforeEach(() => {
  libraryRows = [];
  libraryError = null;
  flagOn = true;
  people = [];
  callerId = 'staff-1';
  denied = null;
  upserts.length = 0;
});

describe('libraryRowsFromPlan', () => {
  it('a grouped week: one row per pack, rest days skipped, week-only keys stripped', () => {
    const rows = lib.libraryRowsFromPlan({ group1: { workouts: [intervals, restDay] }, group2: { workouts: [intervals] } }, 'plan-1');
    expect(rows.map((r) => r.group_number)).toEqual([1, 2]);
    expect(rows[0]).toMatchObject({ name: '6 × 1 ק״מ', workout_type: 'intervals', source_plan_id: 'plan-1' });
    expect(rows[0].distance_km).toBeGreaterThan(0);
    expect(rows[0].workout).not.toHaveProperty('dayOfWeek');
    expect(rows[0].workout).not.toHaveProperty('clipboardImageUrl');
    expect(rows[0].workout).not.toHaveProperty('workoutKey');
    expect(rows[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].fingerprint).not.toBe(rows[1].fingerprint);
  });

  it('the same workout on another day / week is the same fingerprint; different steps are not', () => {
    const moved = { ...intervals, dayOfWeek: 4, workoutKey: 'thu-1', clipboardImageUrl: 'https://x/other.png' };
    expect(lib.workoutFingerprint(moved, 1)).toBe(lib.workoutFingerprint(intervals, 1));
    const longer = { ...intervals, steps: intervals.steps.slice(0, 2) };
    expect(lib.workoutFingerprint(longer, 1)).not.toBe(lib.workoutFingerprint(intervals, 1));
  });

  it('a flat week has no pack; duplicates in one week fold', () => {
    const rows = lib.libraryRowsFromPlan({ workouts: [intervals, { ...intervals, dayOfWeek: 5 }] }, null);
    expect(rows).toHaveLength(1);
    expect(rows[0].group_number).toBeNull();
  });

  it('garbage is no rows', () => {
    expect(lib.libraryRowsFromPlan(null, 'p')).toEqual([]);
    expect(lib.libraryRowsFromPlan({ group1: 'x' }, 'p')).toEqual([]);
  });
});

describe('saveWorkoutsToLibrary', () => {
  it('flag on: upserts on the fingerprint', async () => {
    await lib.saveWorkoutsToLibrary(fakeDb as never, { planId: 'p1', parsed: { workouts: [intervals] }, by: 'staff-1', personal: false });
    expect(upserts).toHaveLength(1);
    expect(upserts[0].opts).toEqual({ onConflict: 'fingerprint' });
    expect(upserts[0].rows[0]).toMatchObject({ source_plan_id: 'p1', workout_type: 'intervals' });
  });

  it('flag off: writes nothing', async () => {
    flagOn = false;
    await lib.saveWorkoutsToLibrary(fakeDb as never, { planId: 'p1', parsed: { workouts: [intervals] }, by: 'staff-1', personal: false });
    expect(upserts).toHaveLength(0);
  });

  it('before migration 406, or on any error: silent, never throws', async () => {
    libraryError = { code: 'PGRST205', message: "Could not find the table 'public.workout_library'" };
    await expect(lib.saveWorkoutsToLibrary(fakeDb as never, { planId: 'p1', parsed: { workouts: [intervals] }, by: 'staff-1', personal: false })).resolves.toBeUndefined();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    libraryError = { code: '57014', message: 'timeout' };
    await expect(lib.saveWorkoutsToLibrary(fakeDb as never, { planId: 'p1', parsed: { workouts: [intervals] }, by: 'staff-1', personal: false })).resolves.toBeUndefined();
    warn.mockRestore();
  });
});

describe('GET /api/workouts/library', () => {
  const row = (over: Row): Row => ({
    id: 'x', name: 'w', workout_type: 'easy', distance_km: 10, duration_sec: 3600, group_number: 1,
    workout: {}, source_plan_id: null, first_seen_at: '2026-12-01T00:00:00Z', last_seen_at: '2026-12-01T00:00:00Z', ...over,
  });

  it('is staff only', async () => {
    denied = new Response(JSON.stringify({ error: 'Staff access required', code: 'staff_required' }), { status: 403 });
    expect((await get()).status).toBe(403);
  });

  it('flag off: 404', async () => {
    flagOn = false;
    const { status, text } = await get();
    expect(status).toBe(404);
    expect(JSON.parse(text)).toEqual({ error: 'Not found', code: 'not_found' });
  });

  it('on for the caller only: opens for them, stays closed for other staff', async () => {
    flagOn = false;
    people = ['staff-1'];
    expect((await get()).status).toBe(200);
    callerId = 'staff-2';
    expect((await get()).status).toBe(404);
    callerId = null; // a login with no athlete behind it
    expect((await get()).status).toBe(404);
  });

  it('the switch alone opens nothing: not staff with it on is refused', async () => {
    people = ['staff-1'];
    denied = new Response('{}', { status: 403 });
    expect((await get()).status).toBe(403);
  });

  it('filters by type, distance and pack', async () => {
    libraryRows = [
      row({ id: 'a', workout_type: 'intervals', distance_km: 10, group_number: 2 }),
      row({ id: 'b', workout_type: 'intervals', distance_km: 16, group_number: 2 }),
      row({ id: 'c', workout_type: 'easy', distance_km: 10, group_number: 2 }),
      row({ id: 'd', workout_type: 'intervals', distance_km: 10, group_number: 1 }),
    ];
    const { status, text } = await get('?type=intervals&minKm=8&maxKm=12&group=2');
    expect(status).toBe(200);
    const body = JSON.parse(text) as { available: boolean; items: Array<{ id: string; type: string; distanceKm: number; group: number }> };
    expect(body.available).toBe(true);
    expect(body.items.map((i) => i.id)).toEqual(['a']);
    expect(body.items[0]).toMatchObject({ type: 'intervals', distanceKm: 10, group: 2 });
  });

  it('group=2: pack 2 plus the club-wide (no-pack) workouts, never pack 1', async () => {
    libraryRows = [
      row({ id: 'p2', group_number: 2 }),
      row({ id: 'club', group_number: null }),
      row({ id: 'p1', group_number: 1 }),
      row({ id: 'p3', group_number: 3 }),
    ];
    const body = JSON.parse((await get('?group=2')).text) as { items: Array<{ id: string; group: number | null }> };
    expect(body.items.map((i) => i.id).sort()).toEqual(['club', 'p2']);
    expect(body.items.find((i) => i.id === 'club')?.group).toBeNull();
  });

  it('no group filter: every row, as before', async () => {
    libraryRows = [row({ id: 'p1', group_number: 1 }), row({ id: 'p2', group_number: 2 }), row({ id: 'club', group_number: null })];
    const body = JSON.parse((await get()).text) as { items: Array<{ id: string }> };
    expect(body.items.map((i) => i.id).sort()).toEqual(['club', 'p1', 'p2']);
  });

  it('rejects bad filters with 400', async () => {
    for (const qs of ['?type=rest', '?group=4', '?minKm=-1', '?minKm=abc', '?minKm=10&maxKm=5', '?limit=0', '?limit=500']) {
      const { status, text } = await get(qs);
      expect(status, qs).toBe(400);
      expect(JSON.parse(text).code).toBe('bad_request');
    }
  });

  it('before migration 406: 200 { available: false, items: [] } — no raw database error', async () => {
    libraryError = { code: 'PGRST205', message: "Could not find the table 'public.workout_library' in the schema cache" };
    const { status, text } = await get();
    expect(status).toBe(200);
    expect(JSON.parse(text)).toEqual({ available: false, items: [] });
    libraryError = { code: '42P01', message: 'relation "workout_library" does not exist' };
    expect(JSON.parse((await get()).text)).toEqual({ available: false, items: [] });
  });

  it('any other error: the fixed 500 body', async () => {
    libraryError = { code: '57014', message: 'canceling statement due to statement timeout on workout_library' };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { status, text } = await get();
    err.mockRestore();
    expect(status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'Failed to load the workout library', code: 'internal' });
    expect(text).not.toContain('statement timeout');
  });
});

describe('every weekly_plans write saves to the library', () => {
  it.each([
    'src/app/api/plans/route.ts',
    'src/app/api/plans/import-program/route.ts',
    'src/app/api/plans/reimport/route.ts',
    'src/lib/plan-builder/server.ts',
  ])('%s calls saveWorkoutsToLibrary', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(/await saveWorkoutsToLibrary\(/);
  });

  it('the plan builder saves on both the group and the trainee write', () => {
    expect(readFileSync('src/lib/plan-builder/server.ts', 'utf8').match(/await saveWorkoutsToLibrary\(/g)).toHaveLength(2);
  });

  it('the POST and PATCH of /api/plans both save', () => {
    // PATCH saves in the route; POST goes through the shared coach save (lib/plans/save-week.ts),
    // which the week-suggestion approve reuses too.
    const route = readFileSync('src/app/api/plans/route.ts', 'utf8');
    expect(route.match(/await saveWorkoutsToLibrary\(/g)).toHaveLength(1);
    expect(route).toMatch(/await saveWeekPlanRow\(/);
    expect(readFileSync('src/lib/plans/save-week.ts', 'utf8').match(/await saveWorkoutsToLibrary\(/g)).toHaveLength(1);
  });
});
