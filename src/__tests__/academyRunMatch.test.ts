// `academy_coach_match`: a coach says which workout of a trainee's own week a run was, through the real matcher and every reader that grades a run.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES, isAdminOnlyFeature } from '@/lib/features/flags';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, told: 0 }));
vi.mock('./helpers/memory-db', async (o) => {
  const real = await o<typeof import('./helpers/memory-db')>();
  return { ...real, createMemoryDb: (x: Parameters<typeof real.createMemoryDb>[0]) => real.createMemoryDb({ ...x, unique: { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] } }) };
});
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await (await import('./helpers/graded-run')).authMock(o as never)), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async () => { h.told += 1; } }));
const { GET, PUT, DELETE } = await import('@/app/api/academy/run-match/route');
const { km, times, workout, ran, set, byStep, byKm, plan, run, tables, ME } = g;

const COACH = '00000000-0000-4000-8000-00000000c0a1', OTHER = '00000000-0000-4000-8000-00000000c0a2', MATE = '00000000-0000-4000-8000-00000000c0a3';
const as = (athleteId: string, ...roles: string[]) => { h.caller = { email: 'x@example.test', athleteId, role: roles[0], roles, isStaff: roles[0] !== 'runner', isSuperUser: false, canApprove: false }; };
const REPS = [km('warmup', 2, [330, 350]), times(6, km('interval', 1, [230, 236]), km('recovery', 0.4)), km('cooldown', 2, [330, 350])];
const session = () => byStep([ran(2, 338), ...set(6, ran(1, 233), ran(0.4, 410)), ran(2, 342)]);
/** Repeats on Sunday and an easy run on Monday, in the trainee's own week. */
const week = (more = {}) => plan([workout(0, 'אינטרוולים 6×1000', REPS, { distanceMinKm: 12.4 }), workout(1, 'קל', [km('active', 8, [330, 350])])], { athlete_id: ME, ...more });
const keys = () => { const days = (tables().weekly_plans[0].parsed_workouts as { workouts: Array<{ workoutKey: string }> }).workouts; return days.map((w) => w.workoutKey); };
const open = () => tables().feature_enablements.push({ feature: 'academy_coach_match', scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-20T09:00:00Z' });
const req = (method: string, body?: object, q = '') => new Request(`http://x/api/academy/run-match${q}`, { method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify({ athleteId: ME, ...body }) } : {}) });
const say = async (r: Response) => { const j = await r.json(); return { status: r.status, code: j.code, ...j }; };
const put = async (activityId: string, workoutKey: string, more = {}) => say(await PUT(req('PUT', { activityId, workoutKey, ...more })));
const undo = async (activityId: string) => say(await DELETE(req('DELETE', { activityId })));
const list = async (weekStart = g.WEEK) => say(await GET(req('GET', undefined, `?athleteId=${ME}&weekStart=${weekStart}`)));
const rows = () => structuredClone(tables().activity_plan_matches).map(({ id: _i, created_at: _c, updated_at: _u, ...r }) => r).sort((a, b) => String(a.activity_id).localeCompare(String(b.activity_id)));
/** What the runner and the coach see of a run, asked as the runner. */
const seen = async (id: string) => { const was = h.caller; as(ME, 'runner'); try { return await g.verdict(id); } finally { h.caller = was; } };

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { h.told = 0; g.reset({ academy_coach_id: COACH }); as(COACH, 'academy_coach'); });

describe('a run that matched nothing', () => {
  const friday = async () => { week(); const id = run('2027-01-01T06:10', session()); await g.sync(); return id; };

  it('off: 404, and nothing is written', async () => {
    const id = await friday(), was = rows();
    expect((await put(id, keys()[0])).status).toBe(404);
    expect((await undo(id)).status).toBe(404);
    expect((await list()).status).toBe(404);
    expect(rows()).toEqual(was);
    expect(FEATURES.academy_coach_match.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('academy_coach_match')).toBe(true);
  });
  it('gets a score on every screen, and the day is done; a sync leaves it; undo brings back what was; nobody is told', async () => {
    const id = await friday(); open();
    expect(rows()).toEqual([]);
    const before = await seen(id);
    expect(before).not.toMatch(/\d/);
    expect(await put(id, keys()[0])).toMatchObject({ status: 200, match: { activityId: id, workoutKey: keys()[0], byHand: true, canUndo: true } });
    expect(await seen(id)).toBe('100 on_target');
    expect((await g.doneOn('2026-12-27')).academy).toBe(id);
    const said = rows();
    await g.sync();
    expect(rows()).toEqual(said);
    expect((await put(id, keys()[0])).status).toBe(200);
    expect(rows()).toEqual(said);
    expect((await undo(id)).match).toEqual({ activityId: id, workoutKey: null, byHand: false, canUndo: false });
    expect(rows()).toEqual([]);
    expect(await seen(id)).toBe(before);
    expect((await undo(id)).code).toBe('nothing_to_undo');
    expect(h.told).toBe(0);
  });
  it('the list: the workouts, the run, and what is matched', async () => {
    const id = await friday(); open();
    expect(await list()).toMatchObject({ workouts: [{ workoutKey: keys()[0], date: '2026-12-27', activityId: null }, { date: '2026-12-28' }], runs: [{ activityId: id, workoutKey: null, byHand: false, canUndo: false, otherPlan: false }] });
    await put(id, keys()[0]);
    expect(await list()).toMatchObject({ workouts: [{ activityId: id }, { activityId: null }], runs: [{ workoutKey: keys()[0], byHand: true, canUndo: true }] });
    expect(JSON.stringify(await list())).not.toMatch(/pace|email|example/i);
  });
});

describe('who', () => {
  it.each<[string, string, string[], number]>([
    ['their coach', COACH, ['academy_coach'], 200], ['another academy coach', OTHER, ['academy_coach'], 403], ['a club coach', OTHER, ['coach'], 403], ['the academy manager', OTHER, ['academy_manager'], 200],
    ['an admin', OTHER, ['admin'], 200], ['the trainee', ME, ['runner'], 403], ['another runner', MATE, ['runner'], 403],
  ])('%s', async (_, id, roles, status) => {
    week(); const r = run('2027-01-01T06:10', session()); await g.sync(); open();
    as(id, ...roles);
    expect((await list()).status).toBe(status);
    expect((await put(r, keys()[0])).status).toBe(status);
    expect(rows()).toHaveLength(status === 200 ? 1 : 0);
    expect((await undo(r)).status).toBe(status);
  });
  it('an admin who looks as somebody else does not write; a runner who is not in the academy has nothing here', async () => {
    week(); const r = run('2027-01-01T06:10', session()); await g.sync(); open();
    h.caller.viewingAsBy = 'x';
    expect(await put(r, keys()[0])).toMatchObject({ status: 403, code: 'view_as_read_only' });
    as(OTHER, 'admin'); tables().athletes[0].is_academy = false;
    expect((await put(r, keys()[0])).status).toBe(404);
    expect(rows()).toEqual([]);
  });
});

describe('refused, and nothing changes', () => {
  it('a run of somebody else, a workout that is not in the week, a run of another week, no week of their own', async () => {
    week(); const id = run('2027-01-01T06:10', session()), theirs = run('2027-01-01T06:10', session(), { athlete_id: MATE }), next = run('2027-01-03T06:10', session()), ride = run('2027-01-01T09:10', session(), { activity_type: 'cycling' });
    await g.sync(); open();
    const was = rows();
    expect(await put(theirs, keys()[0])).toMatchObject({ status: 404, code: 'run_not_found' });
    expect(await put(id, 'day-4-part-1-main')).toMatchObject({ status: 400, code: 'workout_not_in_week' });
    expect(await put(next, keys()[0])).toMatchObject({ status: 404, code: 'no_own_week' });
    expect(await put(ride, keys()[0])).toMatchObject({ status: 400, code: 'not_a_run' });
    plan([workout(3, 'אחר', [km('active', 5)])], { athlete_id: ME, week_start_date: '2027-01-03' });
    expect(await put(next, keys()[0])).toMatchObject({ status: 400, code: 'workout_not_in_week' });
    expect(rows()).toEqual(was);
  });
  it('the club\'s week is not the trainee\'s own', async () => {
    plan([workout(0, 'אינטרוולים 6×1000', REPS)]); const id = run('2027-01-01T06:10', session()); await g.sync(); open();
    expect(await put(id, keys()[0])).toMatchObject({ status: 404, code: 'no_own_week' });
  });
});

describe('something is matched already', () => {
  /** Sunday's repeats and Monday's easy run, each matched by itself. */
  const both = async () => { week(); const a = run('2026-12-27T06:10', session()), b = run('2026-12-28T06:10', byKm([ran(8, 340)])); await g.sync(); open(); expect(rows()).toHaveLength(2); return { a, b }; };

  it('the run: said, and with `replace` it moves; undo puts both runs back as they were, with what the runner said', async () => {
    const { a, b } = await both();
    tables().activity_plan_matches.find((r) => r.activity_id === a)!.ran_lane = 2;
    const was = rows().map(({ resolved_lane: _r, lane_source: _l, ...r }) => r);
    expect(await put(a, keys()[1])).toMatchObject({ status: 409, code: 'run_already_matched', workoutKey: keys()[0], byHand: false });
    expect(await put(a, keys()[1], { replace: true })).toMatchObject({ status: 200, match: { workoutKey: keys()[1] } });
    expect(rows().find((r) => r.activity_id === b)?.workout_key).toBe(`none:${b}`);
    expect(rows().find((r) => r.activity_id === a)?.ran_lane).toBe(2);
    expect((await undo(a)).match).toMatchObject({ workoutKey: keys()[0], byHand: false });
    expect(rows().map(({ resolved_lane: _r, lane_source: _l, overridden_by: _o, ...r }) => ({ ...r }))).toEqual(was.map(({ overridden_by: _o, ...r }) => r));
  });
  it('the workout, by itself: said, and with `replace` the other run waits for a sync', async () => {
    const { a } = await both(); const extra = run('2027-01-01T06:10', session());
    const was = rows();
    expect(await put(extra, keys()[0])).toMatchObject({ status: 409, code: 'workout_taken', activityId: a });
    expect(rows()).toEqual(was);
    expect((await put(extra, keys()[0], { replace: true })).status).toBe(200);
    expect(await seen(extra)).toBe('100 on_target');
    await g.sync();
    expect(rows().find((r) => r.activity_id === extra)?.workout_key).toBe(keys()[0]);
    await undo(extra); await g.sync();
    expect(rows().find((r) => r.activity_id === a)?.workout_key).toBe(keys()[0]);
  });
  it('the workout, by hand: refused also with `replace`', async () => {
    const { a } = await both(); const extra = run('2027-01-01T06:10', session());
    await put(a, keys()[0]);
    const was = rows();
    expect(await put(extra, keys()[0], { replace: true })).toMatchObject({ status: 409, code: 'workout_taken_by_hand', activityId: a });
    expect(rows()).toEqual(was);
  });
  it('a second choice, then undo: back to before the coach, not to the first choice', async () => {
    week(); const id = run('2027-01-01T06:10', session()); await g.sync(); open();
    await put(id, keys()[1]);
    expect((await put(id, keys()[0])).code).toBe('run_already_matched');
    expect((await put(id, keys()[0], { replace: true })).status).toBe(200);
    expect(await seen(id)).toBe('100 on_target');
    await undo(id);
    expect(rows()).toEqual([]);
  });
  it('a run saved twice is one run: the copy that is named is matched by the recording that counts', async () => {
    week(); const id = run('2027-01-01T06:10', session()), copy = run('2027-01-01T06:11', byKm([ran(12.3, 293)]), { source: 'strava' });
    await g.sync(); open();
    expect(await put(copy, keys()[0])).toMatchObject({ status: 200, match: { activityId: id } });
    expect(await seen(id)).toBe('100 on_target');
    await g.sync();
    expect(rows().filter((r) => !String(r.workout_key).startsWith('none:'))).toHaveLength(1);
  });
});
