import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * F-12 / TP #8 — "insert from library" into a club plan day, and copy last week's club week.
 *  - lib/coach/club-week-tools (pure): copy, insert, shapes;
 *  - lib/coach/club-week-server against the in-memory PostgREST stand-in;
 *  - POST /api/coach/club-week/insert and GET /api/coach/club-week/copy: gate, flag,
 *    validation, and that neither writes anything.
 */

const SCHEMA = {
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  academy_workout_library: ['id', 'scope', 'owner_id', 'name', 'notes', 'steps', 'archived_at'],
  workout_library: ['id', 'name', 'workout_type', 'distance_km', 'duration_sec', 'group_number', 'workout', 'source_plan_id', 'first_seen_at', 'last_seen_at'],
};

let mem = createMemoryDb({ schema: SCHEMA });
const libState = { on: true };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/workouts/library', async (orig) => ({
  ...(await orig<object>()),
  workoutLibraryOn: async () => libState.on,
}));

const tools = await import('@/lib/coach/club-week-tools');
const { loadClubWeek, pickLibraryWorkout } = await import('@/lib/coach/club-week-server');

const ME = 'cccccccc-0000-4000-8000-000000000001';
const OTHER = 'cccccccc-0000-4000-8000-000000000002';

const w = (dayOfWeek: number, name: string, extra: Record<string, unknown> = {}) => ({
  dayOfWeek, name, steps: [{ type: 'active', durationType: 'distance', durationValue: 8000 }], ...extra,
});
const GROUPED = {
  group1: { workouts: [w(0, 'Sun 1', { workoutKey: 'day-0-part-1-single', daySession: 'ds1' }), w(3, 'Wed 1')] },
  group2: { workouts: [w(0, 'Sun 2', { workoutKey: 'day-0-part-1-single' }), w(3, 'Wed 2')] },
  group3: { workouts: [w(0, 'Sun 3'), w(3, 'Wed 3')], label: 'kept' },
};
const STEPS = [{ type: 'active', durationType: 'distance', durationValue: 1000, targetType: 'pace', intensity: { fastPct: 100, slowPct: 96 } }];

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  libState.on = true;
});

describe('club-week-tools (pure)', () => {
  it('copyClubWeek keeps the shape and days, drops week-only keys, never mutates', () => {
    const before = JSON.stringify(GROUPED);
    const out = tools.copyClubWeek(GROUPED) as typeof GROUPED;
    expect(JSON.stringify(GROUPED)).toBe(before);
    expect(out.group1.workouts.map((x) => [x.dayOfWeek, x.name])).toEqual([[0, 'Sun 1'], [3, 'Wed 1']]);
    expect(out.group1.workouts[0]).not.toHaveProperty('workoutKey');
    expect(out.group1.workouts[0]).not.toHaveProperty('daySession');
    expect(out.group3.label).toBe('kept');
    expect(tools.countWorkouts(out)).toBe(6);

    const flat = tools.copyClubWeek({ workouts: [w(1, 'Mon', { originalKey: 'x', partIndex: 1 })] }) as { workouts: Array<Record<string, unknown>> };
    expect(flat.workouts).toEqual([{ dayOfWeek: 1, name: 'Mon', steps: [{ type: 'active', durationType: 'distance', durationValue: 8000 }] }]);
  });

  it('insertIntoWeek adds per pack in day order; `all` fills packs without their own', () => {
    const r = tools.insertIntoWeek(GROUPED, {
      dayOfWeek: 2, mode: 'add',
      workouts: { 1: w(9, 'Lib 1') as never, all: w(9, 'Lib all') as never },
    });
    const p = r.parsed as typeof GROUPED;
    expect(r.inserted).toEqual([1, 2, 3]);
    expect(p.group1.workouts.map((x) => [x.dayOfWeek, x.name])).toEqual([[0, 'Sun 1'], [2, 'Lib 1'], [3, 'Wed 1']]);
    expect(p.group2.workouts.map((x) => x.name)).toEqual(['Sun 2', 'Lib all', 'Wed 2']);
    // The new day wins over whatever day the library copy carried.
    expect(p.group3.workouts[1].dayOfWeek).toBe(2);
    expect(GROUPED.group1.workouts).toHaveLength(2);
  });

  it('insertIntoWeek replace takes that day out first; a pack with nothing to insert is untouched', () => {
    const r = tools.insertIntoWeek(GROUPED, { dayOfWeek: 3, mode: 'replace', workouts: { 2: w(3, 'New Wed 2') as never } });
    const p = r.parsed as typeof GROUPED;
    expect(r.inserted).toEqual([2]);
    expect(p.group2.workouts.map((x) => x.name)).toEqual(['Sun 2', 'New Wed 2']);
    expect(p.group1.workouts.map((x) => x.name)).toEqual(['Sun 1', 'Wed 1']);
  });

  it('a flat or empty week takes `all` only', () => {
    const r = tools.insertIntoWeek({}, { dayOfWeek: 5, mode: 'add', workouts: { 1: w(5, 'P1') as never, all: w(5, 'All') as never } });
    expect(r.inserted).toEqual([null]);
    expect((r.parsed as { workouts: Array<{ name: string }> }).workouts.map((x) => x.name)).toEqual(['All']);
  });

  it('isSunday', () => {
    expect(tools.isSunday('2026-12-20')).toBe(true);
    expect(tools.isSunday('2026-12-21')).toBe(false);
    expect(tools.isSunday('20-12-2026')).toBe(false);
  });
});

describe('club-week-server', () => {
  it('loadClubWeek reads the club row only (never a runner week), newest first', async () => {
    mem.tables.weekly_plans.push(
      { id: 'old', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', parsed_workouts: GROUPED, status: 'pushed', created_at: '2026-12-01T00:00:00Z' },
      { id: 'new', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', parsed_workouts: GROUPED, status: 'pushed', created_at: '2026-12-02T00:00:00Z' },
      { id: 'mine', coach_id: COACH_ID, athlete_id: 'aaaa', week_start_date: '2026-12-13', parsed_workouts: GROUPED, status: 'pushed', created_at: '2026-12-03T00:00:00Z' },
    );
    expect((await loadClubWeek(mem.client, '2026-12-13'))?.id).toBe('new');
    expect(await loadClubWeek(mem.client, '2026-12-20')).toBeNull();
  });

  it('academy entry: priced per pack from the threshold given; no threshold = skipped, never guessed', async () => {
    mem.tables.academy_workout_library.push({ id: 'e1', scope: 'academy', owner_id: OTHER, name: 'Tempo 1k', notes: null, steps: STEPS, archived_at: null });
    const pick = await pickLibraryWorkout(mem.client, { source: 'academy', entryId: 'e1', dayOfWeek: 2, thresholds: { 1: 240, 3: undefined }, callerId: ME });
    expect(pick.ok).toBe(true);
    if (!pick.ok) return;
    expect(Object.keys(pick.workouts)).toEqual(['1']);
    expect(pick.workouts[1]?.steps[0]).toMatchObject({ targetPaceMinPerKm: 240, targetPaceMaxPerKm: 250 });
    expect(pick.workouts[1]?.steps[0]).not.toHaveProperty('intensity');
    expect(pick.skipped).toEqual([{ pack: 3, reason: 'no-threshold' }]);
  });

  it('academy entry: another coach\'s private shelf and archived entries are not found', async () => {
    mem.tables.academy_workout_library.push(
      { id: 'theirs', scope: 'mine', owner_id: OTHER, name: 'x', notes: null, steps: STEPS, archived_at: null },
      { id: 'own', scope: 'mine', owner_id: ME, name: 'y', notes: null, steps: STEPS, archived_at: null },
      { id: 'gone', scope: 'academy', owner_id: ME, name: 'z', notes: null, steps: STEPS, archived_at: '2026-12-01T00:00:00Z' },
    );
    const args = { source: 'academy' as const, dayOfWeek: 1, thresholds: { all: 300 }, callerId: ME };
    expect(await pickLibraryWorkout(mem.client, { ...args, entryId: 'theirs' })).toEqual({ ok: false, reason: 'not-found' });
    expect(await pickLibraryWorkout(mem.client, { ...args, entryId: 'gone' })).toEqual({ ok: false, reason: 'not-found' });
    expect((await pickLibraryWorkout(mem.client, { ...args, entryId: 'own' })).ok).toBe(true);
  });

  it('club entry: goes to its own pack, or every pack when club-wide; needs the library flag', async () => {
    mem.tables.workout_library.push(
      { id: 'c2', name: 'Hills', workout_type: 'intervals', distance_km: 9, duration_sec: null, group_number: 2, workout: { name: 'Hills', steps: [] }, source_plan_id: null, first_seen_at: null, last_seen_at: null },
      { id: 'cx', name: 'Easy', workout_type: 'easy', distance_km: 8, duration_sec: null, group_number: null, workout: { name: 'Easy', steps: [] }, source_plan_id: null, first_seen_at: null, last_seen_at: null },
    );
    const args = { source: 'club' as const, dayOfWeek: 4, thresholds: {}, callerId: ME };
    const two = await pickLibraryWorkout(mem.client, { ...args, entryId: 'c2' });
    expect(two.ok && Object.keys(two.workouts)).toEqual(['2']);
    expect(two.ok && two.workouts[2]?.dayOfWeek).toBe(4);
    const all = await pickLibraryWorkout(mem.client, { ...args, entryId: 'cx' });
    expect(all.ok && Object.keys(all.workouts)).toEqual(['all']);
    libState.on = false;
    expect(await pickLibraryWorkout(mem.client, { ...args, entryId: 'c2' })).toEqual({ ok: false, reason: 'library-off' });
  });
});

// ── The routes ───────────────────────────────────────────────────────────────

async function loadRoutes(state: { denied: Response | null; flag: boolean }) {
  vi.resetModules();
  vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
  vi.doMock('@/lib/workouts/library', async (orig) => ({ ...(await orig<object>()), workoutLibraryOn: async () => libState.on }));
  vi.doMock('@/lib/auth/self-or-staff', () => ({
    requireStaffCaller: async () => ({ denied: state.denied, caller: { athleteId: ME, isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] } }),
  }));
  vi.doMock('@/lib/features/server', () => ({ isFeatureEnabled: async (k: string) => k === 'club_plan_tools' && state.flag }));
  const insert = await import('@/app/api/coach/club-week/insert/route');
  const copy = await import('@/app/api/coach/club-week/copy/route');
  return { insert: insert.POST, copy: copy.GET };
}

const writes = () => mem.log.filter((q) => q.op !== 'select');

describe('POST /api/coach/club-week/insert', () => {
  it('gates, flags, validates, previews, and writes nothing', async () => {
    const state = { denied: null as Response | null, flag: true };
    const { insert } = await loadRoutes(state);
    mem.tables.academy_workout_library.push({ id: 'e1', scope: 'academy', owner_id: OTHER, name: 'Tempo 1k', notes: null, steps: STEPS, archived_at: null });
    const post = (body: unknown) => insert(new Request('https://x.test/api/coach/club-week/insert', { method: 'POST', body: JSON.stringify(body) }));
    const good = { parsed: GROUPED, dayOfWeek: 2, source: 'academy', entryId: 'e1', thresholds: { 1: 240, 2: 270, 3: 300 } };

    // A plain member: requireStaffCaller refuses.
    state.denied = new Response('no', { status: 403 });
    expect((await post(good)).status).toBe(403);
    state.denied = null;

    state.flag = false;
    expect((await post(good)).status).toBe(404);
    state.flag = true;

    expect((await post({ ...good, dayOfWeek: 7 })).status).toBe(400);
    expect((await post({ ...good, source: 'web' })).status).toBe(400);
    expect((await post({ ...good, entryId: 'a;b' })).status).toBe(400);
    expect((await post({ ...good, thresholds: { 1: 30 } })).status).toBe(400);
    expect((await post({ ...good, thresholds: { 4: 300 } })).status).toBe(400);
    expect((await post({ ...good, parsed: { nope: 1 } })).status).toBe(400);
    expect((await post({ ...good, entryId: 'missing' })).status).toBe(404);
    expect((await post({ ...good, thresholds: {} })).status).toBe(422);

    const ok = await post(good);
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.inserted).toEqual([1, 2, 3]);
    expect(body.parsed.group2.workouts.map((x: { name: string }) => x.name)).toEqual(['Sun 2', 'Tempo 1k', 'Wed 2']);
    expect(body.parsed.group3.workouts[1].steps[0]).toMatchObject({ targetPaceMinPerKm: 300 });
    expect(writes()).toEqual([]);
  });
});

describe('GET /api/coach/club-week/copy', () => {
  it('gates, flags, validates, previews last week, and writes nothing', async () => {
    const state = { denied: null as Response | null, flag: true };
    const { copy } = await loadRoutes(state);
    const get = (q: string) => copy(new Request(`https://x.test/api/coach/club-week/copy${q}`));

    state.denied = new Response('no', { status: 403 });
    expect((await get('?toWeek=2026-12-20')).status).toBe(403);
    state.denied = null;

    state.flag = false;
    expect((await get('?toWeek=2026-12-20')).status).toBe(404);
    state.flag = true;

    expect((await get('?toWeek=2026-12-21')).status).toBe(400);
    expect((await get('?toWeek=2026-12-20&fromWeek=2026-12-20')).status).toBe(400);
    expect((await get('?toWeek=2026-12-20')).status).toBe(409); // no source week yet

    mem.tables.weekly_plans.push(
      { id: 'src', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-13', parsed_workouts: GROUPED, status: 'pushed', created_at: '2026-12-01T00:00:00Z' },
      // A runner's own week for the target Sunday is not the club's week.
      { id: 'runner', coach_id: COACH_ID, athlete_id: 'aaaa', week_start_date: '2026-12-20', parsed_workouts: GROUPED, status: 'pushed', created_at: '2026-12-01T00:00:00Z' },
    );
    const ok = await get('?toWeek=2026-12-20');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    const body = await ok.json();
    expect(body).toMatchObject({ fromWeek: '2026-12-13', toWeek: '2026-12-20', workouts: 6, sourceStatus: 'pushed', targetExists: false });
    expect(body.parsed.group1.workouts[0]).not.toHaveProperty('workoutKey');

    mem.tables.weekly_plans.push({ id: 'tgt', coach_id: COACH_ID, athlete_id: null, week_start_date: '2026-12-20', parsed_workouts: { workouts: [] }, status: 'draft', created_at: '2026-12-02T00:00:00Z' });
    expect(await (await get('?toWeek=2026-12-20')).json()).toMatchObject({ targetExists: true, targetPlanId: 'tgt' });
    expect(writes()).toEqual([]);
  });
});
