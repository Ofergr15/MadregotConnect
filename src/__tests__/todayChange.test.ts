import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { expectIosContract } from './helpers/ios-contract';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Switch `native_today_screen`: `todayChange` in GET /api/dashboard/weekly. The real route and the real publish write
 * (normalized flat week, the versions beside it) over a memory database. Wednesday 2026-12-30, week of Sunday 12-27.
 */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let failing: string | null = null;
const open = () => createMemoryDb({ schema: SCHEMA, fail: (q) => (failing === q.table ? { code: '57014', message: 'timeout' } : null) });
let db = open();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let caller: { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));

const { GET } = await import('@/app/api/dashboard/weekly/route');
const { COACH_ID } = await import('@/lib/constants');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');

const WEEK = '2026-12-27', ME = '11111111-1111-4111-8111-111111111111', NOTE = 'הערה פרטית של המאמן', REASON = 'סיבת השינוי';
const text = async () => (await GET(new Request('http://x/api/dashboard/weekly'))).text();
const get = async () => JSON.parse(await text());

const reps = (count: number, metres: number, pace: number, o: { note?: string; description?: string; dayOfWeek?: number; optional?: boolean } = {}): ParsedWorkout => ({
  dayOfWeek: o.dayOfWeek ?? 3, name: 'אינטרוולים', ...(o.description ? { description: o.description } : {}),
  steps: [
    { order: 1, type: 'warmup', durationType: 'distance', durationValue: 2000, targetType: 'no_target' },
    { order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: count, repeatSteps: [
      { order: 1, type: 'interval', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace + 5,
        group2Pace: { min: pace + 10, max: pace + 15 }, group3Pace: { min: pace + 20, max: pace + 25 }, ...(o.note ? { notes: o.note } : {}) },
      { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
    ] },
  ] as WorkoutStep[],
});
const easy = (dayOfWeek: number, metres = 8000): ParsedWorkout => ({ dayOfWeek, name: 'קלה', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'no_target' }] as WorkoutStep[] });

let n = 0;
type V = { state?: string; at?: string | null; workouts: ParsedWorkout[]; who?: string | null; source?: unknown; version?: number };
const version = (v: V) => db.tables.weekly_plan_versions.push({
  id: `v${++n}`, week_start: WEEK, version: v.version ?? n, state: v.state ?? 'superseded', published_at: v.at === undefined ? `2026-12-2${n}T10:00:00.000Z` : v.at,
  body: { workouts: v.workouts }, source: v.source ?? null, athlete_id: v.who ?? null, plan_id: 'p1', publish_opts: { notify: true, push: false, overwriteWatch: false, message: REASON }, published_by: null, created_by: null,
});
const row = (workouts: ParsedWorkout[], o: Record<string, unknown> = {}) => db.tables.weekly_plans.push({
  id: 'p1', coach_id: COACH_ID, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-26T10:00:00Z', athlete_id: null, parsed_workouts: normalizeParsedWorkouts({ workouts }), ...o,
});
/** Published, then published again: what is out, with the version that it replaced. */
const changed = (before: ParsedWorkout[], now: ParsedWorkout[], who: string | null = null) => {
  version({ workouts: before, who }); version({ workouts: now, state: 'published', who }); row(now, { athlete_id: who });
};
const on = (enabled = true) => db.tables.feature_enablements.push({ feature: 'native_today_screen', scope_type: 'athlete', scope_id: ME, enabled });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-30T09:00:00Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {});
  n = 0; failing = null; db = open(); caller = { athleteId: ME, isStaff: false, isSuperUser: false };
  db.tables.groups.push({ id: 'g1', name: 'דבוקה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: ME, name: 'Runner', role: 'runner', status: 'active', is_academy: false, group_id: 'g1' });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('todayChange', () => {
  it('says when today changed and what it was: title, km, time, reps, pace', async () => {
    on(); changed([reps(6, 800, 230), easy(1)], [reps(8, 800, 230), easy(1)]);
    const body = await get();
    expect(body.todayChange).toEqual({
      date: '2026-12-30', changedAt: '2026-12-22T10:00:00.000Z',
      before: [{ title: expect.stringMatching(/^6 × 800/), optional: false, kmMin: expect.any(Number), kmMax: expect.any(Number), kmFrom: expect.any(String), durationSec: expect.any(Number),
        reps: { count: 6, distanceM: 800, durationSec: null }, pace: expect.any(Object) }],
    });
    expect(body.todayChange.before[0].kmMin).toBeGreaterThan(6);
    expect(body.todayChange.before[0].durationSec).toBeGreaterThan(1200);
    expectIosContract('dashboard.weekly', body);
  });

  it.each([['דבוקה 1', 230], ['דבוקה 2', 240], ['דבוקה 3', 250]])('%s: the pace is of their own pack', async (name, min) => {
    db.tables.groups[0].name = name;
    on(); changed([reps(6, 800, 230)], [reps(6, 800, 220)]);
    expect((await get()).todayChange.before[0].pace).toEqual({ min, max: min + 5 });
  });

  it('a week the web planner keeps pack by pack is read the same way', async () => {
    on();
    const was = [reps(6, 800, 230)], now = [reps(5, 1000, 230)];
    version({ workouts: was, source: { kind: 'plans' } }); version({ workouts: now, state: 'published', source: { kind: 'plans' } });
    row(now, { parsed_workouts: normalizeParsedWorkouts(splitIntoGroups({ workouts: now })) });
    expect((await get()).todayChange.before[0].reps).toEqual({ count: 6, distanceM: 800, durationSec: null });
  });

  it('the last change of TODAY, not the last publish: a later change of another day does not move it', async () => {
    on();
    version({ workouts: [reps(4, 800, 230)] }); version({ workouts: [reps(6, 800, 230)] }); version({ workouts: [reps(8, 800, 230)] });
    version({ workouts: [reps(8, 800, 230), easy(5)], state: 'published' }); row([reps(8, 800, 230), easy(5)]);
    const { todayChange } = await get();
    expect(todayChange.changedAt).toBe('2026-12-23T10:00:00.000Z');
    expect(todayChange.before[0].reps.count).toBe(6);
  });

  it('a workout that was added today: before is empty. One that was taken off: before has it', async () => {
    on(); changed([easy(1)], [easy(1), reps(6, 800, 230)]);
    expect((await get()).todayChange.before).toEqual([]);
    db.tables.weekly_plan_versions.length = 0; db.tables.weekly_plans.length = 0; n = 0;
    changed([easy(1), reps(6, 800, 230)], [easy(1)]);
    expect((await get()).todayChange.before).toHaveLength(1);
  });

  it('the trainee\'s own week goes by its own versions, and the club\'s changes are not theirs', async () => {
    db.tables.athletes[0].is_academy = true;
    on(); changed([easy(3, 6000)], [easy(3, 9000)], ME);
    version({ workouts: [reps(6, 800, 230)], at: '2026-12-28T10:00:00Z' }); version({ workouts: [reps(8, 800, 230)], state: 'published', at: '2026-12-29T10:00:00Z' });
    const { todayChange } = await get();
    expect(todayChange).toMatchObject({ changedAt: '2026-12-22T10:00:00.000Z', before: [{ kmMin: 6, kmMax: 6, reps: null }] });
  });
});

describe('what never leaves', () => {
  it('no note, no reason, no name: also when the note is all a step has', async () => {
    on();
    const open_ = { ...reps(6, 800, 230, { note: NOTE, description: NOTE }) };
    const noteOnly = { dayOfWeek: 3, partIndex: 2, name: 'שחרור', steps: [{ order: 1, type: 'active', durationType: 'open', targetType: 'no_target', notes: NOTE }] as WorkoutStep[] };
    changed([open_, noteOnly], [reps(8, 800, 230)]);
    const { todayChange } = await get();
    expect(todayChange.before).toHaveLength(2);
    expect(JSON.stringify(todayChange)).not.toMatch(/הערה|סיבת/);
    expect(Object.keys(todayChange).sort()).toEqual(['before', 'changedAt', 'date']);
    for (const s of todayChange.before) expect(Object.keys(s).sort()).toEqual(['durationSec', 'kmFrom', 'kmMax', 'kmMin', 'optional', 'pace', 'reps', 'title']);
  });
  it('a note that changed alone is no change', async () => {
    on(); changed([reps(6, 800, 230)], [reps(6, 800, 230, { note: NOTE, description: NOTE })]);
    expect(await get()).not.toHaveProperty('todayChange');
  });
  it('a draft, a timed week and a publish that was not finished are never told, nor asked for', async () => {
    on(); changed([reps(6, 800, 230)], [reps(8, 800, 230)]);
    const good = (await get()).todayChange;
    version({ workouts: [reps(20, 200, 200)], state: 'draft', at: null }); version({ workouts: [reps(21, 200, 200)], state: 'scheduled', at: null });
    version({ workouts: [reps(22, 200, 200)], state: 'superseded', at: null });
    expect((await get()).todayChange).toEqual(good);
  });
  it('a week that was taken back and published again starts over', async () => {
    on();
    version({ workouts: [reps(6, 800, 230)], state: 'unpublished', source: { takenBackAt: '2026-12-21T12:00:00Z' } });
    version({ workouts: [reps(8, 800, 230)], state: 'published' }); row([reps(8, 800, 230)]);
    expect(await get()).not.toHaveProperty('todayChange');
  });
});

describe('nothing is said', () => {
  const none = async () => expect(await get()).not.toHaveProperty('todayChange');
  it('one publish; or only another day changed; or tomorrow did', async () => {
    on(); version({ workouts: [reps(6, 800, 230)], state: 'published' }); row([reps(6, 800, 230)]); await none();
    db.tables.weekly_plan_versions.length = 0; db.tables.weekly_plans.length = 0;
    changed([easy(3), easy(4)], [easy(3), easy(4, 12000)]); await none();
  });
  it('the week on the screen is not the week that was recorded', async () => {
    on(); changed([reps(6, 800, 230)], [reps(8, 800, 230)]);
    db.tables.weekly_plans[0].parsed_workouts = normalizeParsedWorkouts({ workouts: [reps(9, 800, 230)] }); await none();
  });
  it('a version that holds pack 1\'s paces alone: told to pack 1, not to pack 2', async () => {
    on();
    const flat = (count: number) => { const w = reps(count, 800, 230); for (const s of w.steps[1].repeatSteps!) { delete s.group2Pace; delete s.group3Pace; } return w; };
    version({ workouts: [flat(6)], source: { kind: 'plans' } }); version({ workouts: [flat(8)], state: 'published', source: { kind: 'plans' } }); row([flat(8)]);
    expect((await get()).todayChange.before[0].reps.count).toBe(6);
    db.tables.groups[0].name = 'דבוקה 2'; await none();
  });
  it('an admin who views somebody, a draft that staff see, and Saturday evening when the week on the screen is the next one', async () => {
    on(); changed([reps(6, 800, 230)], [reps(8, 800, 230)]);
    caller.viewingAsBy = 'admin-1'; await none();
    delete caller.viewingAsBy; caller.isStaff = true; db.tables.weekly_plans[0].status = 'draft'; await none();
    db.tables.weekly_plans[0].status = 'pushed'; vi.setSystemTime(new Date('2026-12-26T19:00:00Z')); await none();
  });
  it.each(['weekly_plan_versions', 'feature_enablements'])('%s was not read: the week comes as it is', async (table) => {
    on(); changed([reps(6, 800, 230)], [reps(8, 800, 230)]);
    failing = table;
    const body = await get();
    expect(body).toMatchObject({ hasPlan: true }); expect(body).not.toHaveProperty('todayChange');
  });
});

describe('switch off', () => {
  it('the answer is the same, byte for byte, and no version is read for it; on adds the one field', async () => {
    changed([reps(6, 800, 230)], [reps(8, 800, 230)]);
    const off = await text();
    expect(off).not.toContain('todayChange');
    expect(db.log.filter((q) => q.table === 'feature_enablements' && q.filters.join().includes('native_today_screen'))).toHaveLength(1);
    const reads = db.log.filter((q) => q.table === 'weekly_plan_versions').length;
    on(false);
    expect(await text()).toBe(off);
    db.tables.feature_enablements.length = 0; on();
    db.log.length = 0;
    const { todayChange, ...rest } = JSON.parse(await text());
    expect(todayChange).toBeTruthy();
    expect(JSON.stringify(rest)).toBe(off);
    // `planCoach` reads the versions too, as before: one more read, only with the switch on.
    expect(db.log.filter((q) => q.table === 'weekly_plan_versions')).toHaveLength(reads + 1);
  });
  it('the run\'s time is in the list the week reads its runs from, as it was', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/activities/route.ts'), 'utf8');
    expect(/const listCols = `([^`]*)`/.exec(route)![1]).toMatch(/\bduration, moving_duration\b/);
  });
});
