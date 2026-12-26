import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { createMemoryDb } from './helpers/memory-db';

/** Question 35: a workout that goes to a watch and is not what the plan says now is written down, and the send never knows. */

const ua = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('next/headers', () => ({ headers: async () => { if (ua.value === null) throw new Error('outside a request'); return new Headers({ 'user-agent': ua.value }); } }));
vi.mock('@/lib/utils', async (o) => ({ ...(await o<object>()), israelToday: () => '2026-12-28' }));
const { appBuildOf, notePlanDiff, planDifferences, planNow } = await import('@/lib/watch/plan-diff');
const { packCopies, packWeekForWatch } = await import('@/lib/plans/pack-copies');
const { normalizeWorkoutParts } = await import('@/lib/plans/normalize-plan');
const { remapForAthlete } = await import('@/lib/plans/push-selection');

const WEEK = '2026-12-27', A = '00000000-0000-4000-8000-0000000000a1', P = '00000000-0000-4000-8000-0000000000b1';
const step = (km: number, pace: number, over: object = {}) => ({ type: 'interval', durationType: 'distance', durationValue: km * 1000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, ...over });
const run = (day: number, name: string, ...steps: object[]) => ({ dayOfWeek: day, name, workoutType: 'easy', steps }) as unknown as ParsedWorkout;
const norm = (w: ParsedWorkout[]) => normalizeWorkoutParts({ workouts: w }).workouts as ParsedWorkout[];
const week = () => [run(0, 'Easy', step(8, 330)), run(2, 'Tempo', step(2, 360), step(5, 255), step(1, 360)), run(4, 'Long', step(16, 320))];
const base = { club: false, paceProfile: {}, paceTarget: false };
const diff = (sending: ParsedWorkout[], plan: unknown, over: object = {}) => planDifferences({ ...base, sending: norm(sending), plan, ...over });

describe('what is a difference', () => {
  it('the same week: none, with pace alarms and without', () => {
    expect(diff(week(), { workouts: week() })).toEqual([]);
    expect(diff(week(), { workouts: week() }, { paceTarget: true })).toEqual([]);
  });
  it('other steps, another workout, an empty day', () => {
    const plan = [run(0, 'Easy', step(10, 330)), run(2, 'Hills', step(9, 300))];
    expect(diff(week(), { workouts: plan })).toEqual([{ day: 0, reason: 'other_steps' }, { day: 2, reason: 'other_workout' }, { day: 4, reason: 'day_none' }]);
  });
  it('a changed pace, or a step inside a repeat, is other steps', () => {
    const block = (km: number) => run(1, 'Reps', { type: 'repeat', repeatCount: 6, durationType: 'open', repeatSteps: [step(km, 240), step(0.4, 400)] });
    expect(diff([run(0, 'Easy', step(8, 330))], { workouts: [run(0, 'Easy', step(8, 340))] })).toEqual([{ day: 0, reason: 'other_steps' }]);
    expect(diff([block(1)], { workouts: [block(1)] })).toEqual([]);
    expect(diff([block(1)], { workouts: [block(1.2)] })).toEqual([{ day: 1, reason: 'other_steps' }]);
  });
  it('a rest day in the plan is a day with nothing', () => {
    expect(diff([run(0, 'Easy', step(8, 330))], { workouts: [run(0, 'Rest')] })).toEqual([{ day: 0, reason: 'day_none' }]);
  });
  it('one of two sessions of a day changed: one line for the day, the worse of the two', () => {
    const two = [run(1, 'AM', step(6, 330)), run(1, 'PM', step(4, 330))];
    expect(diff(two, { workouts: two })).toEqual([]);
    expect(diff(two, { workouts: [run(1, 'AM', step(7, 330)), run(1, 'Gym run', step(3, 330))] })).toEqual([{ day: 1, reason: 'other_workout' }]);
  });
});

describe('what is not', () => {
  const packs = { group1: { workouts: [run(2, 'Tempo', step(5, 255))] }, group2: { workouts: [run(2, 'Tempo', step(5, 265))] }, group3: { workouts: [run(2, 'Tempo', step(5, 275))] } };
  it("every pack's copy of a club week, with all three paces in the text or without them", () => {
    const copies = packCopies(packs)!;
    for (const k of ['group1', 'group2', 'group3'] as const) {
      expect(planDifferences({ ...base, club: true, sending: packWeekForWatch(copies, k), plan: packs })).toEqual([]);
      expect(planDifferences({ ...base, club: true, sending: copies[k].workouts, plan: packs })).toEqual([]);
    }
  });
  it('a pace no pack has is one', () => {
    expect(diff([run(2, 'Tempo', step(5, 250))], packs, { club: true })).toEqual([{ day: 2, reason: 'other_steps' }]);
  });
  it('a flat club week with three paces in one text: split for a pack, or as it is stored', () => {
    const flat = { workouts: [run(2, 'Tempo', step(5, 255, { notes: '4:15 (4:25) ((4:35))' }))] };
    const copies = packCopies(flat)!;
    for (const k of ['group1', 'group2', 'group3'] as const) expect(planDifferences({ ...base, club: true, sending: packWeekForWatch(copies, k), plan: flat })).toEqual([]);
    expect(diff(flat.workouts, flat, { club: true })).toEqual([]);
  });
  it('a range, stored with its keys in another order and with nulls', () => {
    const range = step(0, 330, { durationType: 'time', durationValue: 2400, durationMaxValue: 3000, targetPaceMaxPerKm: 345, notes: null });
    const back = Object.fromEntries(Object.entries({ ...range, notes: undefined }).reverse());
    expect(diff([run(0, 'Easy', range)], { workouts: [run(0, 'Easy', back)] })).toEqual([]);
  });
  it('only another name', () => {
    expect(diff([run(0, 'Easy', step(8, 330))], { workouts: [run(0, 'Easy run', step(8, 330))] })).toEqual([]);
  });
  it('a session staff moved to another day for one runner; changed since, it is one', () => {
    const stored = norm(week());
    const moved = norm(remapForAthlete(stored, { [stored[1].workoutKey!]: 1 }));
    expect(moved.some((w) => w.dayOfWeek === 1)).toBe(true);
    expect(planDifferences({ ...base, sending: moved, plan: { workouts: stored } })).toEqual([]);
    const changed = stored.map((w, i) => (i === 1 ? { ...w, steps: w.steps.slice(1) } : w));
    expect(planDifferences({ ...base, sending: moved, plan: { workouts: changed } })).toEqual([{ day: 1, reason: 'other_steps' }]);
  });
});

it('the week that stands now: the row itself, or a later one that was given to the same people', () => {
  const row = (id: string, o: object = {}) => ({ id, athlete_id: null, status: 'pushed', created_at: '2026-12-20T00:00:00Z', parsed_workouts: {}, ...o });
  const later = { created_at: '2026-12-21T00:00:00Z' };
  const of = (...rows: ReturnType<typeof row>[]) => { const n = planNow(rows as never, 'p', A); return n && [n.row.id, n.newer]; };
  expect(of(row('p'))).toEqual(['p', false]);
  expect(of(row('p'), row('n', later))).toEqual(['n', true]);
  expect(of(row('p'), row('n', { ...later, status: 'draft' }))).toEqual(['p', false]);
  expect(of(row('p'), row('n', { ...later, athlete_id: A }))).toEqual(['p', false]);
  expect(of(row('p', { athlete_id: A }), row('race', { ...later, athlete_id: A, parsed_workouts: { manual: true } }))).toEqual(['p', false]);
  expect(of(row('p', { athlete_id: A, parsed_workouts: { manual: true } }), row('n', { ...later, athlete_id: A }))).toEqual(['p', false]);
  expect(of(row('n'))).toBeNull();
});

it('the app build comes out of its own user agent, and nothing else does', () => {
  expect(appBuildOf('Madregot/4618 CFNetwork/3860.1 Darwin/25.6.0')).toBe('4618');
  for (const x of [null, '', 'Mozilla/5.0 (iPhone; Someone)', 'vercel-cron/1.0', 'Madregot/<b>']) expect(appBuildOf(x)).toBeNull();
});

describe('what is written', () => {
  const SCHEMA = {
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    weekly_plans: ['id', 'athlete_id', 'status', 'created_at', 'parsed_workouts', 'week_start_date'],
    client_events: ['kind', 'route', 'message', 'app_version', 'athlete_id'],
  };
  let db: ReturnType<typeof createMemoryDb>;
  let fails = '';
  const on = () => db.tables.feature_enablements.push({ feature: 'watch_plan_diff_log', scope_type: 'club', scope_id: '*', enabled: true });
  const send = async (over: object = {}) => {
    notePlanDiff({ supabase: db.client as never, athleteId: A, planId: P, weekStartDate: WEEK, workouts: norm([run(2, 'Tempo secret', step(5, 255))]), paceTarget: false, from: 'push-workouts', ...over });
    await new Promise((r) => setTimeout(r, 20));
    return db.tables.client_events;
  };
  const reads = () => db.log.map((q) => `${q.op} ${q.table}`);
  beforeEach(() => {
    ua.value = null; fails = '';
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === fails ? { message: 'down' } : null) });
    db.tables.weekly_plans.push({ id: P, athlete_id: null, status: 'pushed', created_at: '2026-12-20T00:00:00Z', week_start_date: WEEK, parsed_workouts: { workouts: [run(2, 'Tempo secret', step(6, 255))] } });
  });

  it('off: one read of the switch, no plan read, nothing written; and once for the whole send', async () => {
    expect(await send()).toEqual([]);
    await send();
    expect(reads()).toEqual(['select feature_enablements']);
  });
  it('on: codes and numbers, the sender and the build, and no person', async () => {
    on(); ua.value = 'Madregot/4618 CFNetwork/3860.1 Darwin/25.6.0';
    const rows = await send();
    expect(rows.map(({ kind, route, message, app_version }) => ({ kind, route, message, app_version }))).toEqual([
      { kind: 'watch_plan_diff', route: 'push-workouts', message: 'other_steps day=2 ahead=1 plan=same row=pushed', app_version: '4618' },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/secret|a1"|00000000a1|b1/);
    expect(reads()).toEqual(['select feature_enablements', 'select weekly_plans', 'insert client_events']);
  });
  it('a draft saved over the published week is told apart', async () => {
    on(); db.tables.weekly_plans[0].status = 'draft';
    expect((await send())[0].message).toBe('other_steps day=2 ahead=1 plan=same row=draft');
  });
  it('on, and the same as the plan: nothing', async () => {
    on();
    expect(await send({ workouts: norm([run(2, 'Tempo secret', step(6, 255))]) })).toEqual([]);
  });
  it('the plan is not there, or was not read: said as that', async () => {
    on();
    db.tables.weekly_plans.length = 0;
    expect((await send())[0].message).toBe('day_none day=2 ahead=1 plan=none');
    db.tables.client_events.length = 0; fails = 'weekly_plans';
    expect((await send())[0].message).toBe('plan_not_read day=2 ahead=1 plan=unread');
  });
  it('no plan behind the send, or only a rest day: not even the switch is read', async () => {
    on();
    await send({ planId: null });
    await send({ workouts: [run(2, 'Rest')] });
    expect(db.log).toEqual([]);
  });
  it('whatever breaks, the caller gets nothing thrown and waits for nothing', async () => {
    on(); fails = 'client_events';
    expect(await send()).toEqual([]);
    expect(() => notePlanDiff({ supabase: null as never, athleteId: A, planId: P, weekStartDate: 'x', workouts: null as never, paceTarget: false })).not.toThrow();
    const never = { from: () => { throw new Error('gone'); } };
    expect(notePlanDiff({ supabase: never as never, athleteId: A, planId: P, weekStartDate: WEEK, workouts: week(), paceTarget: false })).toBeUndefined();
    await new Promise((r) => setTimeout(r, 10));
  });
});
