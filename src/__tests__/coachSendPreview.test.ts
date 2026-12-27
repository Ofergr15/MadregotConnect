import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { createMemoryDb } from './helpers/memory-db';

/**
 * GET /api/coach/send-preview (item 141b): who a workout would reach, before it is sent, for a person, a
 * pack, an academy level and everyone. Each person is counted by the send they would get, so the club half
 * is checked against `startDaySessionSend` itself; and a read that failed is a 500, never a smaller number.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const YAIR = id(1), OTHER_COACH = id(2), PACK = id(10), BAND = id(20), BARE_BAND = id(21);
const [GARMIN, APPLE, BARE, WAITING, BOTH, MINE, BUSY, UNTESTED, THEIRS, TESTER, GONE] = Array.from({ length: 11 }, (_, i) => id(100 + i));
const DATE = addDaysToDateStr(israelToday(), 3);

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'last_seen_at', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'is_academy', 'group_id', 'garmin_auth', 'academy_coach_id', 'academy_band_id', 'is_test_account'],
  groups: ['id', 'coach_id', 'name', 'pace_profile'],
  academy_bands: ['id', 'band_number', 'name', 'pace_profile'],
  academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  athlete_devices: ['id', 'athlete_id', 'revoked_at', 'scheduler_authorized'],
  day_sessions: ['id', 'session_date', 'start_time', 'place', 'title', 'quick_text', 'steps', 'pack_paces', 'nutrition', 'published_at', 'notify', 'notified_at', 'created_by', 'updated_by', 'updated_at'],
  workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_key', 'workout_data', 'status', 'garmin_workout_id', 'provider', 'provider_plan_id', 'device_confirmed_at', 'superseded_at', 'error_message', 'created_at'],
};

let mem = createMemoryDb({ schema: SCHEMA });
/** A table whose reads fail, as a dropped connection does. */
let broken: string | null = null;
const failing = () => {
  const answer = { data: null, error: { code: '08006', message: 'connection failure' } };
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok) };
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'order', 'limit', 'range', 'maybeSingle']) q[m] = () => q;
  return q;
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => (t === broken ? failing() : mem.client.from(t)) }) }));

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[] };
const coach: Caller = { athleteId: YAIR, isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach', 'academy_coach'] };
let caller: Caller = coach;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => (caller.isStaff
    ? { denied: null, caller } : { denied: Response.json({ error: 'Staff access required' }, { status: 403 }), caller }),
}));
const pushed: string[] = [];
vi.mock('@/lib/garmin/push-week', async (orig) => ({
  ...(await orig<object>()),
  pushWeekToAthlete: async ({ athlete }: { athlete: { id: string; name: string } }) => { pushed.push(athlete.id); return { athleteId: athlete.id, athleteName: athlete.name, status: 'success' }; },
}));

const { GET } = await import('@/app/api/coach/send-preview/route');
const ask = async (kind: string, target?: string, date = DATE) => {
  const res = await GET(new Request(`https://x.test/api/coach/send-preview?kind=${kind}${target ? `&id=${target}` : ''}&date=${date}`));
  return { status: res.status, body: await res.json() };
};
const why = (body: { nothing: Array<{ athleteId: string; reason: string }> }) => Object.fromEntries(body.nothing.map((p) => [p.athleteId, p.reason]));

const person = (pid: string, name: string, over: Record<string, unknown> = {}) => ({
  id: pid, coach_id: COACH_ID, name, email: null, status: 'active', approved: true, role: 'runner', extra_roles: null, is_super_user: false,
  is_academy: false, group_id: null, garmin_auth: null, academy_coach_id: null, academy_band_id: null, is_test_account: false, ...over,
});
const trainee = (pid: string, name: string, over: Record<string, unknown> = {}) => person(pid, name, { is_academy: true, academy_band_id: BAND, academy_coach_id: YAIR, garmin_auth: { t: 1 }, ...over });

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  broken = null; caller = coach; pushed.length = 0;
  mem.tables.groups.push({ id: PACK, coach_id: COACH_ID, name: 'Group 2', pace_profile: null });
  mem.tables.academy_bands.push({ id: BAND, band_number: 3, name: 'רמה 3', pace_profile: { thresholdPaceSec: 270 } }, { id: BARE_BAND, band_number: 4, name: 'רמה 4', pace_profile: null });
  mem.tables.athletes.push(
    person(GARMIN, 'א', { group_id: PACK, garmin_auth: { t: 1 } }),
    person(APPLE, 'ב', { group_id: PACK }),
    person(BARE, 'ג', { group_id: PACK }),
    person(WAITING, 'ד', { group_id: PACK, garmin_auth: { t: 1 }, approved: false }),
    trainee(BOTH, 'ה', { group_id: PACK, academy_coach_id: OTHER_COACH, academy_band_id: null }),
    trainee(MINE, 'ו', { garmin_auth: null }),
    trainee(BUSY, 'ז', { academy_coach_id: OTHER_COACH }),
    trainee(UNTESTED, 'ח', { academy_band_id: BARE_BAND }),
    trainee(THEIRS, 'ט', { academy_coach_id: OTHER_COACH }),
    person(TESTER, 'י', { is_test_account: true, garmin_auth: { t: 1 } }),
    person(GONE, 'כ', { status: 'inactive', group_id: PACK, garmin_auth: { t: 1 } }),
  );
  // A shared trainee: the second coach is in the link table only.
  mem.tables.academy_trainee_coaches.push({ athlete_id: BUSY, coach_id: YAIR });
  mem.tables.athlete_devices.push({ id: id(300), athlete_id: APPLE, revoked_at: null, scheduler_authorized: true });
  mem.tables.weekly_plans.push({
    id: id(400), coach_id: COACH_ID, athlete_id: BUSY, week_start_date: planWeekStartOf(DATE), created_at: '2026-01-01T00:00:00Z',
    parsed_workouts: { workouts: [{ dayOfWeek: new Date(`${DATE}T12:00:00Z`).getUTCDay(), name: 'קלה', steps: [{ order: 1, type: 'active' }] }] },
  });
});

describe('the counts', () => {
  it('a pack: a watch or nothing, with the reason', async () => {
    const { status, body } = await ask('pack', PACK);
    expect(status).toBe(200);
    expect(body).toMatchObject({ name: 'Group 2', people: 5, withWatch: 3, withoutGarmin: 1, notApproved: 1, notYours: 0, daySession: null });
    expect(body.sendTo).toEqual({ club: [GARMIN, APPLE, BOTH], academy: [] });
    expect(body.gets.map((p: { watch: string }) => p.watch)).toEqual(['garmin', 'apple', 'garmin']);
    expect(why(body)).toEqual({ [BARE]: 'no_watch', [WAITING]: 'not_approved' });
  });

  it('a level: without a watch it is saved in the app, a taken day is skipped, other coaches’ trainees are only a number', async () => {
    const { body } = await ask('level', BAND);
    expect(body).toMatchObject({ people: 2, withWatch: 0, withoutGarmin: 1, hasWorkout: 1, notYours: 1 });
    expect(body.sendTo).toEqual({ club: [], academy: [MINE] });
    expect(body.gets).toEqual([{ athleteId: MINE, name: 'ו', via: 'academy', watch: null }]);
    expect(why(body)).toEqual({ [BUSY]: 'has_workout' });
    expect(JSON.stringify(body)).not.toContain(THEIRS);
    expect(why((await ask('level', BARE_BAND)).body)).toEqual({ [UNTESTED]: 'no_test' });
  });

  it('a rest day their coach wrote does not stop the send, and is said', async () => {
    mem.tables.weekly_plans[0].parsed_workouts.workouts[0].steps = [];
    const { body } = await ask('level', BAND);
    expect(body.gets).toEqual([
      { athleteId: MINE, name: 'ו', via: 'academy', watch: null },
      { athleteId: BUSY, name: 'ז', via: 'academy', watch: 'garmin', restDay: true },
    ]);
  });

  it('the academy manager sees the whole level', async () => {
    caller = { ...coach, athleteId: OTHER_COACH, role: 'academy_manager', roles: ['academy_manager'] };
    expect((await ask('level', BAND)).body).toMatchObject({ people: 3, notYours: 0, sendTo: { club: [], academy: [MINE, THEIRS] } });
  });

  it('everyone: the club half and the trainees with no pack, without test accounts and people who left', async () => {
    const { body } = await ask('everyone');
    expect(body).toMatchObject({ id: null, people: 8, withWatch: 3, withoutGarmin: 2, notApproved: 1, hasWorkout: 1, noTest: 1, notYours: 1 });
    expect(body.sendTo).toEqual({ club: [GARMIN, APPLE, BOTH], academy: [MINE] });
    expect(body.people).toBe(body.withWatch + body.withoutGarmin + body.notApproved + body.hasWorkout + body.noTest);
  });

  it('one person: the club way outside the academy, the academy way inside it, where a taken day is replaced', async () => {
    expect((await ask('person', GARMIN)).body.sendTo).toEqual({ club: [GARMIN], academy: [] });
    expect((await ask('person', BUSY)).body.gets).toEqual([{ athleteId: BUSY, name: 'ז', via: 'academy', watch: 'garmin', replaces: true }]);
  });

  it('a pack member whose own coach filled the day is counted as before, and named', async () => {
    const before = (await ask('pack', PACK)).body;
    expect(before).not.toHaveProperty('keptOwn');
    mem.tables.weekly_plans.push({ id: id(401), coach_id: COACH_ID, athlete_id: BOTH, week_start_date: planWeekStartOf(DATE), status: 'pushed', created_at: '2026-01-01T00:00:00Z', parsed_workouts: { workouts: [] } });
    mem.tables.workout_deliveries.push({ id: id(402), plan_id: id(401), athlete_id: BOTH, workout_date: DATE, workout_key: 'k', status: 'success', garmin_workout_id: 'g', provider: 'garmin' });
    const keptOwn = [{ athleteId: BOTH, name: 'ה' }];
    expect((await ask('pack', PACK)).body).toEqual({ ...before, keptOwn });
    expect((await ask('everyone')).body.keptOwn).toEqual(keptOwn);
    broken = 'weekly_plans';
    expect((await ask('pack', PACK)).body).toEqual({ ...before, keptOwn: null });
  });

  it('says which club session the date holds', async () => {
    mem.tables.day_sessions.push({ id: id(500), session_date: DATE, title: 'טמפו', steps: [], published_at: null });
    expect((await ask('pack', PACK)).body.daySession).toEqual({ title: 'טמפו', published: false, hasSteps: false });
    mem.tables.day_sessions[0].steps = [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }];
    expect((await ask('pack', PACK)).body.daySession.hasSteps).toBe(true);
  });
});

it('the club half is exactly who the send queues', async () => {
  const { startDaySessionSend } = await import('@/lib/day-session/watch');
  const preview = (await ask('pack', PACK)).body;
  const members = [...preview.gets, ...preview.nothing].map((p: { athleteId: string }) => p.athleteId);
  const sent = await startDaySessionSend({ date: DATE, title: 'x', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] } as never, members, null);
  expect(sent).toMatchObject({ queued: preview.sendTo.club.length, skipped: preview.nothing.length });
  await sent.work;
});

describe('who may ask', () => {
  it('the gate is the send’s own', async () => {
    expect((await ask('person', THEIRS)).status).toBe(403);
    caller = { ...coach, role: 'academy_coach', roles: ['academy_coach'] };
    for (const [kind, target] of [['pack', PACK], ['everyone', undefined], ['person', GARMIN]] as const) expect((await ask(kind, target)).status, kind).toBe(403);
    expect((await ask('person', MINE)).status).toBe(200);
    caller = { ...coach, isStaff: false };
    expect((await ask('level', BAND)).status).toBe(403);
  });
  it('a bad question is not an empty answer', async () => {
    expect((await ask('team', PACK)).status).toBe(400);
    expect((await ask('pack', 'x')).status).toBe(400);
    expect((await ask('pack', PACK, addDaysToDateStr(israelToday(), -1))).status).toBe(400);
    expect((await ask('pack', id(99))).status).toBe(404);
    expect((await ask('person', GONE)).status).toBe(404);
  });
});

describe('a read that failed is an error, never a number', () => {
  it.each([
    ['athletes', 'pack', PACK], ['groups', 'pack', PACK], ['athlete_devices', 'pack', PACK], ['day_sessions', 'pack', PACK],
    ['academy_trainee_coaches', 'level', BAND], ['academy_tests', 'level', BAND], ['weekly_plans', 'level', BAND], ['academy_bands', 'level', BAND],
  ])('%s, for a %s', async (table, kind, target) => {
    broken = table;
    expect(await ask(kind, target)).toEqual({ status: 500, body: { error: 'Could not check who this reaches', code: 'internal' } });
  });
});

it('writes nothing and sends nothing', async () => {
  for (const [kind, target] of [['pack', PACK], ['level', BAND], ['everyone', undefined], ['person', MINE]] as const) await ask(kind, target);
  expect(mem.log.filter((q) => q.op !== 'select')).toEqual([]);
  expect(pushed).toEqual([]);
});
