import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';
import { takenBackIds } from '@/lib/plans/given-plan';

/**
 * `important` (item 159) through the doors that write a week: an app or an open planner page from before the mark saves
 * without it, and the mark stays; one that knows it can take it off. Memory database, synthetic weeks, nothing sent.
 */
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-11T06:00:00+03:00'));
afterAll(() => { vi.useRealTimers(); });
const WEEK = '2026-10-18';
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {}, notifyAthletes: async () => [] }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => ({ status: 'success' }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'me', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: 'me' } }) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const plans = await import('@/app/api/plans/route');
const S = await import('@/lib/plan-builder/server');
const { clubWeekVersion, storedWeekVersion } = await import('@/lib/plans/week-guard');

const run = (dayOfWeek: number, name: string, m = 8000, over: Partial<ParsedWorkout> = {}) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }], ...over }) as ParsedWorkout;
const packs = (...one: ParsedWorkout[]) => splitIntoGroups({ workouts: one } as never);
const call = async (method: 'POST' | 'PUT', arg: object) => {
  const r = await plans[method](new Request('http://x/api/plans', { method, body: JSON.stringify(arg) }) as never);
  expect(r.status).toBeLessThan(300);
  return (await r.json()).plan;
};
const post = (parsed_workouts: object, over: object = {}) => call('POST', { coach_id: COACH_ID, week_start_date: WEEK, status: 'draft', parsed_workouts, ...over });
const marks = (w: { workouts: ParsedWorkout[] }) => w.workouts.map((x) => x.important);
const rowOf = (who: string | null) => db.tables.weekly_plans.find((r) => (r.athlete_id ?? null) === who)!.parsed_workouts;
const T = uid();
const c = () => db.client as never;

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }) } });
  Object.assign(db.client, { rpc: async () => ({ data: true, error: null }), storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.athletes.push({ id: T, coach_id: COACH_ID, name: 'x', group_id: null, status: 'active', approved: true, is_academy: true });
});

describe('/api/plans', () => {
  it('the club\'s week: POST and PUT without the mark keep it in every pack; false takes it off', async () => {
    const made = await post(packs(run(2, 'tue', 8000, { important: true }), run(5, 'fri')));
    const all = () => ['group1', 'group2', 'group3'].map((g) => marks(rowOf(null)[g]));
    expect(all()).toEqual(Array(3).fill([true, undefined]));
    await post(packs(run(2, 'tue', 9000), run(5, 'fri')));
    expect(all()).toEqual(Array(3).fill([true, undefined]));
    await call('PUT', { plan_id: made.id, parsed_workouts: packs(run(2, 'tue', 10000), run(5, 'fri')) });
    expect(all()).toEqual(Array(3).fill([true, undefined]));
    await call('PUT', { plan_id: made.id, parsed_workouts: packs(run(2, 'tue', 10000, { important: false }), run(5, 'fri', 8000, { important: true })) });
    expect(all()).toEqual(Array(3).fill([false, true]));
  });
  it('only the mark was changed: saved, with the version the page had; that page may save again with either version', async () => {
    const made = await post(packs(run(2, 'tue')));
    const after = await call('PUT', { plan_id: made.id, parsed_workouts: packs(run(2, 'tue', 8000, { important: true })), weekVersion: made.weekVersion });
    expect(marks(rowOf(null).group1)).toEqual([true]);
    expect(after.weekVersion).not.toBe(made.weekVersion);
    for (const weekVersion of [made.weekVersion, after.weekVersion]) await call('PUT', { plan_id: made.id, parsed_workouts: packs(run(2, 'tue', 9000, { important: true })), weekVersion });
  });
  it.each([['the club', null], ['a trainee', T]])('%s: a page open since before another coach\'s mark: its "no" is stopped once, a page that doesn\'t know the mark is not', async (_n, who) => {
    const week = (over: Partial<ParsedWorkout>, m = 8000) => (who ? { workouts: [run(2, 'tue', m, over)] } : packs(run(2, 'tue', m, over)));
    const made = await post(week({}), who ? { athlete_id: who } : {});
    const seen = who ? storedWeekVersion(rowOf(who)) : made.weekVersion;
    await call('PUT', { plan_id: made.id, parsed_workouts: week({ important: true }), weekVersion: seen });
    const mine = () => { const s = rowOf(who); return marks(s.group1 ?? s); };
    const old = (over: Partial<ParsedWorkout>, m: number, weekVersion: string) => plans.PUT(new Request('http://x/api/plans', { method: 'PUT', body: JSON.stringify({ plan_id: made.id, parsed_workouts: week(over, m), weekVersion }) }) as never);
    const stopped = await old({ important: false }, 8000, seen);
    const said = await stopped.json();
    expect([stopped.status, said.code, said.days, mine()]).toEqual([409, 'week_changed', [2], [true]]);
    expect([(await old({}, 9000, seen)).status, mine()]).toEqual([200, [true]]);
    const now = who ? storedWeekVersion(rowOf(who)) : clubWeekVersion(rowOf(who));
    expect([(await old({ important: false }, 9000, now)).status, mine()]).toEqual([200, [false]]);
  });
  it('a trainee\'s own week too', async () => {
    await post({ workouts: [run(2, 'tue', 8000, { important: true })] }, { athlete_id: T });
    await post({ workouts: [run(2, 'tue', 9000)] }, { athlete_id: T });
    expect(marks(rowOf(T))).toEqual([true]);
  });
});

describe('the plan builder', () => {
  const draft = (who: string | null, ...w: ParsedWorkout[]) => S.saveDraft(c(), WEEK, { workouts: w } as never, 'me', who);
  it.each([['the club', null], ['a trainee', T]])('%s: a draft saved again without the mark keeps it, and it is published with it', async (_n, who) => {
    await draft(who, run(2, 'tue', 8000, { important: true }));
    const d = await draft(who, run(2, 'tue', 9000));
    expect(marks(d.body)).toEqual([true]);
    await S.publishVersion(c(), d, S.defaultOpts({ notify: false } as never), 'me');
    const stored = rowOf(who);
    expect(marks(stored.group1 ?? stored)).toEqual([true]);
    // The next draft begins on the week that is out.
    expect(marks((await draft(who, run(2, 'tue', 7000))).body)).toEqual([true]);
  });
  it.each([['the club', null], ['a trainee', T]])('%s: marked on the website while an older app has a draft: the published week, and its version, keep the mark', async (_n, who) => {
    const made = await post(who ? { workouts: [run(2, 'tue')] } : packs(run(2, 'tue')), { status: 'pushed', ...(who ? { athlete_id: who } : {}) });
    await draft(who, run(2, 'tue', 9000));
    const row = db.tables.weekly_plans.find((r) => r.id === made.id)!;
    row.parsed_workouts = who ? { workouts: [run(2, 'tue', 8000, { important: true })] } : packs(run(2, 'tue', 8000, { important: true }));
    const d = await draft(who, run(2, 'tue', 9000));
    await S.publishVersion(c(), d, S.defaultOpts({ notify: false } as never), 'me');
    const stored = rowOf(who);
    expect(marks(stored.group1 ?? stored)).toEqual([true]);
    expect(marks(db.tables.weekly_plan_versions.find((v) => v.id === d.id)!.body)).toEqual([true]);
  });
  it('a trainee marked on the website while a page that knows the mark has a draft that says "no": the publish is stopped, and the next one goes', async () => {
    await post({ workouts: [run(2, 'tue')] }, { status: 'pushed', athlete_id: T });
    await draft(T, run(2, 'tue', 8000, { important: false }));
    db.tables.weekly_plans.find((r) => r.athlete_id === T)!.parsed_workouts = { workouts: [run(2, 'tue', 8000, { important: true })] };
    const publish = async () => S.publishVersion(c(), (await S.draftFor(c(), WEEK, T))!, S.defaultOpts({ notify: false } as never), 'me');
    await expect(publish()).rejects.toMatchObject({ code: 'week_changed', week: { days: [2] } });
    expect(marks(rowOf(T))).toEqual([true]);
    await publish();
    expect(marks(rowOf(T))).toEqual([false]);
  });
  it('a week that was taken back and then marked is still taken back', async () => {
    const d = await draft(T, run(2, 'tue'));
    await S.publishVersion(c(), d, S.defaultOpts({ notify: false } as never), 'me');
    await S.unpublish(c(), WEEK, T);
    const row = db.tables.weekly_plans.find((r) => r.athlete_id === T)!;
    row.parsed_workouts = { workouts: rowOf(T).workouts.map((x: ParsedWorkout) => ({ ...x, important: true })) };
    expect([...await takenBackIds(c(), [row] as never)]).toEqual([row.id]);
  });
  it('a trainee who starts from the club\'s week, in an app that drops the mark', async () => {
    db.tables.athletes[0].is_academy = false;
    await post(packs(run(2, 'tue', 8000, { important: true })), { status: 'pushed' });
    expect(marks((await draft(T, run(2, 'tue'))).body)).toEqual([true]);
  });
  it('last week copied brings its own marks, not this week\'s', async () => {
    db.tables.weekly_plan_versions.push({ id: uid(), week_start: '2026-10-11', athlete_id: null, version: 1, state: 'published', published_at: '2026-10-09T10:00:00Z', source: null, body: { workouts: [run(2, 'tue'), run(5, 'fri', 8000, { important: true })] } });
    await draft(null, run(2, 'tue', 8000, { important: true }));
    expect(marks((await S.copyLastWeek(c(), WEEK, 'me'))!.body)).toEqual([undefined, true]);
  });
});

it('a trainee\'s week written again by the academy (another pace, another day) keeps the marks', async () => {
  await post({ workouts: [run(2, 'tue', 8000, { important: true })] }, { athlete_id: T });
  const from = rowOf(T).workouts;
  const w = await S.writeIndividualWeek(c(), { athleteId: T, weekStart: WEEK, parsed: { workouts: [run(2, 'tue', 8000), run(4, 'new')] } as never, status: 'pushed', from });
  expect(w.error).toBeNull();
  expect(marks(rowOf(T))).toEqual([true, undefined]);
});
