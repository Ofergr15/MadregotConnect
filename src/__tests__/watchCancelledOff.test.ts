// Row 174, `watch_cancelled_off`: a workout a coach cancelled from a week that was sent leaves the watch at the coach's next send.
// It takes workouts off a real watch, so most of this is what it does NOT do. The real sender on a Garmin in memory, synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES, isAdminOnlyFeature, isPersonalFeature } from '@/lib/features/flags';

const F = 'watch_cancelled_off';
type Entry = { workoutId: string; date: string | null };
let w: ReturnType<typeof watchWorld>;
/** The tables this step reads beside the watch's own. */
let more: ReturnType<typeof createMemoryDb>;
/** Every delete, look and log line, in order. */
const calls: string[] = [];
const g = { deleteFails: '', keeps: false, mute: false, calendar: null as null | 'down' | ((l: Entry[]) => Entry[]) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async deleteWorkout(id: string) { calls.push(`-${id}`); if (g.deleteFails) throw new Error(g.deleteFails); if (!g.keeps) await super.deleteWorkout(id); }
    async workoutExists(id: string) { calls.push(`?${id}`); if (g.mute) throw new Error('ERROR: (500), x, {}'); return super.workoutExists(id); }
    async workoutsInMonthOf(date: string) {
      if (g.calendar === 'down') throw new Error('ERROR: (500), x, {}');
      const list = await super.workoutsInMonthOf(date);
      return typeof g.calendar === 'function' ? g.calendar(list) : list;
    }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { pushToAthletes, pushSummary } = await import('@/lib/plan-builder/server');

const WED = dateOf(3), THU = dateOf(4), FRI = dateOf(5);
let plan: string;
const row = (scope_type: string, scope_id: string, enabled = true, feature = F) => ({ feature, scope_type, scope_id, enabled });
const turn = (...rows: object[]) => { w.tables.feature_enablements = rows as never; };
const planRow = (id = plan) => w.tables.weekly_plans.find((p) => p.id === id)!;
/** The stored week becomes these days. */
const week = (days: number[], name = 'own', id = plan) => { planRow(id).parsed_workouts = { workouts: days.map((d) => w.workout(d, name)) }; };
/** A coach's send of these days of the stored week. */
const send = (days = [3, 5], o: object = {}, name = 'own') => {
  calls.length = 0;
  return pushWeekToAthlete({
    supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: days.map((d) => w.workout(d, name)) as never,
    weekStartDate: WEEK, planId: plan, paceTarget: false, notify: false, cleanDayOnce: true, cancelled: 'take', ...o,
  });
};
const thu = () => w.tables.workout_deliveries.find((r) => r.workout_date === THU && r.status === 'success');
const deleted = () => calls.filter((c) => c.startsWith('-')).map((c) => c.slice(1));
const events = () => more.tables.client_events.map((e) => String(e.message).split(' ')[0]);
/** Thursday's old workout is there as it was, and the send is a success. */
const stays = async (days?: number[], o?: object) => {
  const id = thu()!.garmin_workout_id as string;
  const out = await send(days, o);
  expect(out).toMatchObject({ status: 'success' });
  expect(deleted()).not.toContain(id);
  expect(garmin.account.has(id)).toBe(true);
  expect(thu()).toMatchObject({ garmin_workout_id: id });
  return out;
};
/** The reads (or, with no `columns`, the inserts) of `table` fail. */
const breaks = (table: string, columns = '') => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== table) return q;
    const down: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'no answer' } }).then(ok) : () => down) });
    if (!columns) { q.insert = (() => down) as never; return q; }
    const select = q.select.bind(q);
    q.select = ((c: string) => (c.startsWith(columns) ? down : select(c))) as never;
    return q;
  }) as never;
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); // Wednesday
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  Object.assign(g, { deleteFails: '', keeps: false, mute: false, calendar: null });
  w = watchWorld();
  more = createMemoryDb({ schema: {
    client_events: ['id', 'kind', 'route', 'message', 'athlete_id'], events: ['id', 'kind', 'date', 'end_date'], athlete_races: ['id', 'athlete_id', 'race_date'],
    academy_candidates: ['id', 'athlete_id'], academy_characterizations: ['id', 'candidate_id', 'target_race_date'], academy_goals: ['athlete_id', 'target_race_date'],
  } });
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => (t in more.tables ? more.client.from(t) : from(t))) as never;
  w.runner('a', { is_academy: true, birth_date: '1990-05-05' }); w.runner('b');
  plan = w.plan('a', [3, 4, 5], 'own', { original_input: '[built in-app]' });
  // The week goes out whole, and then Thursday is cancelled.
  await send([3, 4, 5], { cancelled: undefined });
  for (const r of w.tables.workout_deliveries) r.created_at = '2026-12-23T09:00:00Z'; // an hour ago
  week([3, 5]);
  turn(row('athlete', 'a'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('off by default, a list of people, and only an admin may write it', () => {
  expect(FEATURES[F].defaultEnabled).toBe(false);
  expect(isPersonalFeature(F)).toBe(true);
  expect(isAdminOnlyFeature(F)).toBe(true);
});

describe('on, for this one account', () => {
  it('the cancelled day is emptied, on the watch and in our rows; the rest of the week stays', async () => {
    const old = thu()!;
    const out = await send();
    expect(out).toMatchObject({ status: 'success', sentDates: [WED, FRI] });
    expect(out).not.toHaveProperty('notRemoved');
    expect(out.cancelledOff).toEqual([THU]);
    expect(onAccount()).toEqual([`${WED} own`, `${FRI} own`]);
    expect(thu()).toBeUndefined();
    expect(events()).toEqual(['taking_off', 'removed']);
    const line = more.tables.client_events[0];
    expect(line).toMatchObject({ kind: F, athlete_id: 'a' });
    expect(line.message).toContain(`day=${THU} key=day-4-part-1-single plan=${plan} delivery=${old.id} garmin=${old.garmin_workout_id}`);
    const kept = JSON.parse(String(line.message).split(' workout=')[1]);
    expect(kept.workoutSegments[0].workoutSteps).toHaveLength(1);
    expect(kept.workoutName).toBe('Madregot'); // no name in the log
    // The last things done, in order: asked, taken off, asked again.
    expect(calls.slice(-3)).toEqual([`?${old.garmin_workout_id}`, `-${old.garmin_workout_id}`, `?${old.garmin_workout_id}`]);
  });

  it('a second send has nothing left to do', async () => {
    await send();
    more.tables.client_events.length = 0;
    await send();
    expect(events()).toEqual([]);
    expect(onAccount()).toEqual([`${WED} own`, `${FRI} own`]);
  });

  it('also when every day of the send is over', async () => {
    w.delivery('a', plan, 1, { workout_data: null });
    week([1], 'mon');
    w.tables.workout_deliveries = w.tables.workout_deliveries.filter((r) => r.workout_date === THU || r.workout_date === dateOf(1)) as never;
    expect(await send([1], {}, 'mon')).toEqual({ athleteId: 'a', athleteName: 'a', status: 'success', workoutIds: [], cancelledOff: [THU] }); // never "nothing to send"
    expect(thu()).toBeUndefined();
  });

  it('moved: goes only after the new day has it', async () => {
    week([3, 5, 6]);
    expect(await stays([3, 5])).toMatchObject({ notRemoved: [THU] }); // Saturday was not sent
    expect(events()).toEqual(['kept_week']);
    await send([3, 5, 6]);
    expect(thu()).toBeUndefined();
    expect(onAccount()).toEqual([`${WED} own`, `${FRI} own`, `${dateOf(6)} own`]);
  });

  it('moved over a day that still holds its earlier workout: nothing goes', async () => {
    planRow().parsed_workouts = { workouts: [w.workout(3, 'own'), { ...w.workout(5, 'own'), steps: [{ ...w.workout(5, 'x').steps[0], durationValue: 9000 }] }] };
    expect(await stays([3])).toMatchObject({ notRemoved: [THU] });
  });

  it('moved to a day that is over: stays', async () => {
    week([1, 3, 5]);
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['kept_moved']);
  });

  it("the club's week: a day that left every pack's copy goes, and one another pack still has stays", async () => {
    w.runner('c', { birth_date: '1990-05-05' });
    turn(row('athlete', 'c'));
    const club = w.plan(null, [3, 4, 5], 'club');
    const { packCopies, packWeekForWatch } = await import('@/lib/plans/pack-copies');
    const to = (days: number[]) => {
      const mine = packWeekForWatch(packCopies(planRow(club).parsed_workouts)!, 'group1').filter((x) => days.includes(x.dayOfWeek));
      return send(days, { athlete: { id: 'c', name: 'c', garmin_auth: { t: 1 } }, planId: club, plannedWorkouts: mine });
    };
    const has = () => w.tables.workout_deliveries.some((r) => r.athlete_id === 'c' && r.workout_date === THU);
    await to([3, 4, 5]);
    for (const r of w.tables.workout_deliveries) r.created_at = '2026-12-23T09:00:00Z';
    const lists = (one: number[], two: number[]) => ({ group1: { workouts: one.map((d) => w.workout(d, 'club')) }, group2: { workouts: two.map((d) => w.workout(d, 'club')) }, group3: { workouts: [] } });
    planRow(club).parsed_workouts = lists([3, 5], [3, 4, 5]);
    await to([3, 5]);
    expect(has()).toBe(true);
    planRow(club).parsed_workouts = lists([3, 5], [3, 5]);
    await to([3, 5]);
    expect(has()).toBe(false);
  });
});

describe('the stored week is not what was sent (a screen that was open since before)', () => {
  const SAT = dateOf(6);
  it('a day of the send that the stored week does not have: what was just put there stays', async () => {
    const out = await send([3, 4, 5]);
    expect(out).toMatchObject({ status: 'success', sentDates: [WED, THU, FRI] });
    expect(out).not.toHaveProperty('notRemoved');
    expect(out).not.toHaveProperty('cancelledOff');
    expect(onAccount()).toEqual([`${WED} own`, `${THU} own`, `${FRI} own`]);
    expect(out.workoutIds).toContain(thu()!.garmin_workout_id);
    expect(events()).toEqual([]);
  });
  it('and then nothing older goes either', async () => {
    w.delivery('a', plan, 6, { workout_data: thu()!.workout_data });
    expect(await send([3, 4, 5])).toMatchObject({ notRemoved: [SAT] });
    expect(onAccount()).toEqual([`${WED} own`, `${THU} own`, `${FRI} own`, `${SAT} קודם`]);
    expect(events()).toEqual(['kept_week']);
  });
  it.each([['a minute ago', '2026-12-23T09:59:00Z'], ['just inside the lock time', '2026-12-23T09:54:01Z'], ['no time', null], ['not a time', 'x']])('another request put it there, %s: nothing goes', async (_n, created_at) => {
    thu()!.created_at = created_at;
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['kept_week']);
  });
  it('put there before that: it goes', async () => {
    thu()!.created_at = '2026-12-23T09:54:00Z';
    await send();
    expect(thu()).toBeUndefined();
  });
  it('something of this send is not on record: nothing goes', async () => {
    const { cancelledOff } = await import('@/lib/watch/cancelled-off');
    const ask = (sent: string[]) => cancelledOff({ supabase: w.client as never, garmin: async () => new FakeGarminClient() as never, athleteId: 'a', paceProfile: {} as never, paceTarget: false, weekStartDate: WEEK, planId: plan, sent, mode: 'take' });
    expect(await ask(['not-on-record'])).toEqual({ gone: [], left: [THU] });
    expect(await ask([])).toEqual({ gone: [THU], left: [] });
  });
});

describe('whose it is', () => {
  it.each<[string, () => object[]]>([
    ['no row', () => []],
    ['a row that is off', () => [row('athlete', 'a', false)]],
    ['two people', () => [row('athlete', 'a'), row('athlete', 'b')]],
    ['somebody else', () => [row('athlete', 'b')]],
    ['wide rows', () => [row('squad', 'g1'), row('academy', 'academy'), row('role', 'athlete'), row('club', '*')]],
    ['the other switch', () => [row('athlete', 'a', true, 'watch_club_after_academy')]],
  ])('%s = off, and the answer is what it was', async (_n, rows) => {
    turn(...rows());
    expect(await stays()).not.toHaveProperty('notRemoved');
    expect(events()).toEqual([]);
  });
  it("a send that is not a coach's does nothing", async () => { await stays([3, 5], { cancelled: undefined }); });
  it.each([['under 21', { is_youth: true }], ['no mark', { is_youth: null }], ['not 21 by the birth date', { birth_date: '2008-01-01' }]])('%s: stays', async (_n, o) => {
    Object.assign(w.tables.athletes[0], o);
    await stays();
    expect(events()).toEqual([]);
  });
  it.each([[null], [''], ['1990'], ['not a date']])('a birth date that proves nothing (%s): stays', async (birth_date) => {
    w.tables.athletes[0].birth_date = birth_date;
    await stays();
    expect(events()).toEqual([]);
  });
});

describe('what stays', () => {
  it.each<[string, () => void]>([
    ['a week that was taken back', () => { planRow().status = 'draft'; }],
    ['a week with nothing in it', () => { planRow().parsed_workouts = { workouts: [] }; }],
    ['a week that cannot be read as one', () => { planRow().parsed_workouts = {}; }],
    ['a week written by hand', () => { planRow().parsed_workouts = { ...(planRow().parsed_workouts as object), manual: true, personalDays: [3] }; }],
    ['a newer row of the week', () => { w.plan('a', [3, 4, 5], 'new', { created_at: '2026-12-21T00:00:00Z' }); }],
    ['a race of theirs', () => { more.tables.athlete_races.push({ id: 'r', athlete_id: 'a', race_date: THU }); }],
    ["a race of the club's calendar", () => { more.tables.events.push({ id: 'e', kind: 'race', date: THU, end_date: null }); }],
    ['a day written by hand', () => { w.plan('a', [4], 'race', { original_input: 'personal-workout' }, { manual: true, personalDays: [4] }); }],
    ['a week by hand that does not name its days', () => { w.plan('a', [4], 'race', { original_input: 'personal-workout' }, { manual: true }); }],
    ['one with the mark of a run', () => { thu()!.device_confirmed_at = '2026-12-23T08:00:00Z'; }],
    ['one with an activity from it', () => { w.tables.athlete_activities.push({ id: 'x', athlete_id: 'a', garmin_workout_id: thu()!.garmin_workout_id, start_time: '2026-12-23T04:00:00Z' }); }],
    ['one with a run tied to it', () => { w.tables.activity_plan_matches.push({ id: 'm', weekly_plan_id: plan, athlete_id: 'a', workout_key: 'day-4-part-1-single' }); }],
    ['one that was not confirmed', () => { thu()!.workout_key = null; }],
    ["another plan's", () => { thu()!.plan_id = w.plan('a', [4], 'before', { created_at: '2026-12-01T00:00:00Z' }); }],
    ['a one-day session', () => { Object.assign(thu()!, { plan_id: null, workout_key: `day:${THU}` }); }],
    ['one that stands on two rows', () => { w.delivery('b', null, 4, { garmin_workout_id: thu()!.garmin_workout_id, status: 'pending' }); }],
    ['one a coach moved here for this runner', () => { thu()!.workout_key = 'day-6-part-1-single'; }],
  ])('%s', async (_n, change) => {
    change();
    expect(await stays()).not.toHaveProperty('notRemoved');
    expect(events()).toEqual([]);
  });

  it("today's stays, also by the runner's own phone", async () => {
    week([5]);
    const wed = w.tables.workout_deliveries.find((r) => r.workout_date === WED)!.garmin_workout_id as string;
    await stays([5], { today: THU });
    expect(garmin.account.has(wed)).toBe(true);
  });

  it("what the runner or somebody else made on that day stays, and ours goes", async () => {
    garmin.account.set('mine', { date: THU, name: 'own', target: null }); // the same name
    await send();
    expect(onAccount()).toEqual([`${WED} own`, `${THU} own`, `${FRI} own`]);
    expect(garmin.account.has('mine')).toBe(true);
  });

  it.each<[string, (l: Entry[], id: string) => Entry[], string]>([
    ['the runner moved it', (l, id) => l.map((e) => (e.workoutId === id ? { ...e, date: FRI } : e)), 'kept_day'],
    ['it is on two days', (l, id) => [...l, { workoutId: id, date: FRI }], 'kept_day'],
    ['it is on no day', (l, id) => l.filter((e) => e.workoutId !== id), 'kept_day'],
    ['a session of the week is not on its day', (l, id) => l.filter((e) => e.workoutId === id), 'kept_week'],
  ])('%s: stays, and the coach is told', async (_n, change, line) => {
    const id = thu()!.garmin_workout_id as string;
    g.calendar = (l) => change(l, id);
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual([line]);
  });

  it('the day has another workout now: what an earlier send left beside it stays', async () => {
    week([3, 4, 5]);
    thu()!.workout_key = 'day-4-part-2-evening';
    expect(await stays([3, 5])).not.toHaveProperty('notRemoved');
    expect(events()).toEqual([]);
  });

  it('steps we could not write down: stays', async () => {
    (thu()!.workout_data as { workoutSegments: Array<{ workoutSteps: Array<{ type: string }> }> }).workoutSegments[0].workoutSteps[0].type = 'Other';
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['kept_steps']);
  });

  it('the runner took it off already: nothing is deleted at Garmin, our row goes, and the log says it', async () => {
    const id = thu()!.garmin_workout_id as string;
    garmin.account.delete(id);
    const out = await send();
    expect(out).not.toHaveProperty('notRemoved');
    expect(out).not.toHaveProperty('cancelledOff'); // we took nothing off
    expect(deleted()).not.toContain(id);
    expect(events()).toEqual(['already_gone']);
    expect(JSON.parse(String(more.tables.client_events[0].message).split(' workout=')[1]).workoutSegments).toHaveLength(1);
    expect(thu()).toBeUndefined();
  });

  it('"not there", and the calendar has it: our row stays, and the coach is told', async () => {
    const id = thu()!.garmin_workout_id as string;
    garmin.account.delete(id);
    g.calendar = (l) => [...l, { workoutId: id, date: THU }];
    expect(await send()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['kept_unclear']);
    expect(thu()).toMatchObject({ garmin_workout_id: id });
  });

  it('"not there", and the calendar was not read: our row stays', async () => {
    garmin.account.delete(thu()!.garmin_workout_id as string);
    g.calendar = 'down';
    expect(await send()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual([]);
    expect(thu()).toBeDefined();
  });

  it('"not there", and the calendar shows nothing of this week: it may be another account, so our row stays', async () => {
    w.delivery('a', plan, 1, { workout_data: null });
    week([1], 'mon');
    garmin.account.clear();
    expect(await send([1], {}, 'mon')).toMatchObject({ notRemoved: [THU, FRI] });
    expect(events()).toEqual(['kept_unclear', 'kept_unclear']);
    expect(thu()).toBeDefined();
  });

  it('the runner took it off already, and the line was not written: our row stays', async () => {
    garmin.account.delete(thu()!.garmin_workout_id as string);
    breaks('client_events');
    await send();
    expect(thu()).toBeDefined();
  });

  it('Garmin is not connected any more: nothing goes, and the log says it', async () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'athletes') return q;
      const select = q.select.bind(q);
      q.select = ((c: string) => (c === 'garmin_auth' ? { eq: () => ({ maybeSingle: async () => ({ data: { garmin_auth: null }, error: null }) }) } : select(c))) as never;
      return q;
    }) as never;
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['kept_no_account']);
  });

  it('its day began while this ran: stays', async () => {
    g.calendar = (l) => { vi.setSystemTime(new Date(`${THU}T01:00:00Z`)); return l; };
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events().at(-1)).toBe('kept_today');
    expect(events()).not.toContain('removed');
  });
});

describe('not read, not written, not clear', () => {
  it.each<[string, string]>([
    ['feature_enablements', 'scope_id, enabled'], ['athletes', 'id, group_id, is_youth'], ['weekly_plans', 'id, athlete_id, status'], ['workout_deliveries', 'id, plan_id, workout_date, workout_key'],
    ['workout_deliveries', 'id, garmin_workout_id'], ['activity_plan_matches', 'weekly_plan_id'], ['events', 'date'], ['athlete_races', 'race_date'],
  ])('%s (%s) not read: nothing goes', async (table, columns) => {
    // The send's own reads begin with other columns; one that does not fails the send, which is a no as well.
    const id = thu()!.garmin_workout_id as string;
    breaks(table, columns);
    await send();
    expect(garmin.account.has(id)).toBe(true);
    expect(deleted()).not.toContain(id);
  });

  it('the line was not written: nothing goes, and the coach is told', async () => {
    breaks('client_events');
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
  });

  it('the line reads back cut: nothing goes, and the coach is told', async () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => (t === 'client_events' ? { insert: () => ({ select: async () => ({ data: [{ message: 'taking_off' }], error: null }), then: (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok) }) } : from(t))) as never;
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
  });

  it('the calendar was not read: nothing goes, and the coach is told', async () => {
    g.calendar = 'down';
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
  });

  it("Garmin refuses: the row stays, the coach is told, and the coach's next send takes it off", async () => {
    const from = w.client.from.bind(w.client);
    const id = thu()!.garmin_workout_id as string;
    g.deleteFails = 'ERROR: (403), x, {}';
    // Nothing of the send itself is there to delete.
    expect(await send([])).toMatchObject({ status: 'success', notRemoved: [THU] });
    expect(deleted()).toEqual([id]); // asked once
    expect(events()).toEqual(['taking_off', 'not_clear']);
    expect(thu()).toMatchObject({ garmin_workout_id: id, status: 'success' });
    g.deleteFails = '';
    w.client.from = from as never;
    expect(await send()).not.toHaveProperty('notRemoved');
    expect(thu()).toBeUndefined();
  });

  it('Garmin says yes and still has it: not_clear', async () => {
    g.keeps = true;
    expect(await send([])).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['taking_off', 'not_clear']);
    expect(thu()).toBeDefined();
  });

  it('what stayed is said also when every day of the send is over', async () => {
    w.delivery('a', plan, 1, { workout_data: null });
    week([1], 'mon');
    g.deleteFails = 'ERROR: (500), x, {}';
    const out = await send([1], {}, 'mon');
    expect(out).toMatchObject({ status: 'success', notRemoved: [THU, FRI] });
    expect(events()).toEqual(['taking_off', 'not_clear']); // the first refusal ends it
    expect(out).not.toHaveProperty('nothingSent');
  });

  it('a send that failed takes nothing off', async () => {
    const id = thu()!.garmin_workout_id as string;
    garmin.fail = 'ERROR: (400), x, {}';
    expect(await send()).toMatchObject({ status: 'failed' });
    expect(garmin.account.has(id)).toBe(true);
  });
});

describe('the clock and the lock', () => {
  it("the clock's retry only says that it is there", async () => {
    expect(await stays([3, 5], { cancelled: 'say' })).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual([]);
  });

  it('another send holds a day of the week: nothing goes, and the coach is told', async () => {
    const rpc = w.client.rpc;
    w.client.rpc = (async (fn: string, a: { p_name: string; p_holder: string }) => (fn === 'cron_lock_acquire' && a.p_name.endsWith(THU) ? { data: false, error: null } : rpc(fn, a))) as never;
    expect(await stays()).toMatchObject({ notRemoved: [THU] });
    expect(events()).toEqual(['kept_busy']);
  });

  it('no lease at all: the send goes as before, and nothing is taken off', async () => {
    w.client.rpc = (async () => ({ data: null, error: { code: '42883' } })) as never;
    expect(await stays()).toMatchObject({ sentDates: [WED, FRI], notRemoved: [THU] });
  });
});

describe("the plan builder's own send", () => {
  const publish = (o: object = {}) => {
    calls.length = 0;
    const { workouts } = planRow().parsed_workouts as { workouts: unknown[] };
    return pushToAthletes(w.client as never, { id: 'v', plan_id: plan, week_start: WEEK, athlete_id: 'a', state: 'published', published_at: '2026-12-23T09:00:00Z', body: { workouts } } as never, [w.tables.athletes[0]], undefined, o);
  };
  const line = async () => (await pushSummary(w.client as never, 'v')).athletes[0];

  it('with pace alarms on the steps: the cancelled day leaves the watch, and the line is a plain "sent"', async () => {
    expect(thu()).toBeDefined();
    await publish();
    expect(events()).toEqual(['taking_off', 'removed']);
    expect(onAccount()).toEqual([`${WED} own`, `${FRI} own`]);
    expect(await line()).toMatchObject({ state: 'sent', errorCode: null, takenOff: { days: [THU], message: 'אימון שבוטל ירד מ-Garmin Connect: 24.12', messageEn: 'A cancelled workout was taken off Garmin Connect: 24.12' } });
    expect(await line()).not.toHaveProperty('oldStays');
  });

  it('it stayed: the coach reads the day beside "sent"', async () => {
    g.calendar = 'down';
    await publish();
    expect(await line()).toMatchObject({ state: 'sent', oldStays: true, code: 'old-not-removed', days: [THU] });
  });

  it('nothing new went and it stayed: the words do not say that something arrived', async () => {
    w.delivery('a', plan, 1, { workout_data: null });
    week([1], 'mon');
    g.calendar = 'down';
    await publish();
    expect(await line()).toMatchObject({ state: 'sent', oldStays: true, code: 'old-not-removed-rest', days: [THU, FRI], nothingNew: true });
  });

  it('one went and one stayed: both are said, each with its own day', async () => {
    week([3]);
    (w.tables.workout_deliveries.find((r) => r.workout_date === FRI)!.workout_data as { workoutSegments: unknown[] }).workoutSegments = [];
    await publish();
    expect(await line()).toMatchObject({ state: 'sent', oldStays: true, code: 'old-not-removed', days: [FRI], takenOff: { days: [THU] } });
  });

  it('nothing new went and a cancelled one did: it is "sent" with the day, not "nothing to send"', async () => {
    w.delivery('a', plan, 1, { workout_data: null });
    week([1], 'mon');
    await publish();
    expect(await line()).toMatchObject({ state: 'sent', errorCode: null, takenOff: { days: [THU, FRI], messageEn: 'Cancelled workouts were taken off Garmin Connect: 24.12, 25.12' } });
    // Counted as sent, as before, and said beside it.
    expect(await line()).toMatchObject({ nothingNew: true });
    expect(await pushSummary(w.client as never, 'v')).toMatchObject({ sent: 1, nothingNew: 1 });
  });

  it('something new went: nothing is said of it, on the line or in the count', async () => {
    await publish();
    expect(await line()).toMatchObject({ state: 'sent', takenOff: { days: [THU] } });
    expect(await line()).not.toHaveProperty('nothingNew');
    expect(await pushSummary(w.client as never, 'v')).not.toHaveProperty('nothingNew');
  });

  it('a week of rest alone: "sent", and that nothing new was', async () => {
    turn();
    calls.length = 0;
    const rest = { ...w.workout(3, 'rest'), workoutType: 'rest', steps: [] };
    await pushToAthletes(w.client as never, { id: 'v', plan_id: plan, week_start: WEEK, athlete_id: 'a', state: 'published', published_at: '2026-12-23T09:00:00Z', body: { workouts: [rest] } } as never, [w.tables.athletes[0]], undefined, {});
    expect(await line()).toMatchObject({ state: 'sent', errorCode: null, nothingNew: true });
    expect(await line()).not.toHaveProperty('oldStays');
  });

  it('lines written before it was kept: only the one that said so says it', async () => {
    await publish();
    const said = async (error: string | null, error_code: string | null = null) => { Object.assign(w.tables.plan_push_status[0], { error, error_code }); return line(); };
    expect(await said(null)).not.toHaveProperty('nothingNew');
    expect(await said(`taken off: ${THU}`)).not.toHaveProperty('nothingNew');
    expect(await said(`still on Garmin: ${FRI} (nothing new); taken off: ${THU}`, 'old_not_removed')).toMatchObject({ nothingNew: true, code: 'old-not-removed-rest', days: [FRI], takenOff: { days: [THU] } });
  });

  it("the clock's retry deletes nothing that was cancelled", async () => {
    const id = thu()!.garmin_workout_id;
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: plan, state: 'published', week_start: WEEK, athlete_id: 'a', published_at: '2026-12-23T09:00:00Z' });
    await publish({ onlyLive: true });
    expect(onAccount()).toEqual([`${WED} own`, `${THU} own`, `${FRI} own`]);
    expect(deleted()).not.toContain(id);
    expect(events()).toEqual([]);
    expect(await line()).toMatchObject({ state: 'sent', oldStays: true, days: [THU] });
  });
});

describe('one of two on a day, with `watch_second_workout`', () => {
  const S = 'watch_second_workout';
  const part = (name: string, partIndex: number, metres: number) => ({ ...w.workout(4, name), partIndex, partKind: 'main', steps: [{ ...w.workout(4, name).steps[0], durationValue: metres }] });
  const keyed = (list: object[]) => list.map((x, i) => ({ ...x, partIndex: i + 1, workoutKey: `day-4-part-${i + 1}-main` }));
  const THIS = 'day-4-part-1-main', OTHER = 'day-4-part-2-main';
  /** The stored week becomes Wednesday and these on Thursday. The coach sends `days` of it. */
  const goes = (list: object[], days = [3], o: object = {}) => {
    const stored = [w.workout(3, 'own'), ...keyed(list)];
    planRow().parsed_workouts = { workouts: stored };
    return send([], { plannedWorkouts: stored.filter((x) => days.includes((x as { dayOfWeek: number }).dayOfWeek)), ...o });
  };
  const rowOf = (key: string) => w.tables.workout_deliveries.find((r) => r.workout_key === key)!;
  const held = () => w.tables.workout_deliveries.filter((r) => r.workout_date === THU && garmin.account.has(r.garmin_workout_id as string)).map((r) => r.workout_key).sort();
  let one: object, two: object;
  beforeEach(async () => {
    garmin.account.clear();
    w.tables.workout_deliveries = [] as never;
    one = part('one', 1, 5000); two = part('two', 2, 9000);
    await goes([one, two], [3, 4], { cancelled: undefined });
    for (const r of w.tables.workout_deliveries) r.created_at = '2026-12-23T09:00:00Z';
    expect(held()).toEqual([THIS, OTHER]);
    turn(row('athlete', 'a'), row('athlete', 'a', true, S));
  });

  it('the second was cancelled, and another day is sent: it goes, and the first is not touched', async () => {
    const first = rowOf(THIS).garmin_workout_id as string;
    expect((await goes([one])).cancelledOff).toEqual([THU]);
    expect(held()).toEqual([THIS]);
    expect(garmin.account.has(first)).toBe(true);
    expect(onAccount()).toEqual([`${WED} own`, `${THU} one`]);
  });

  it.each<[string, () => void]>([
    ['the switch is off', () => turn(row('athlete', 'a'))],
    ['`watch_cancelled_off` is off', () => turn(row('athlete', 'a', true, S))],
    ['it was run', () => { rowOf(OTHER).device_confirmed_at = '2026-12-23T09:30:00Z'; }],
    ['it was put there a moment ago', () => { rowOf(OTHER).created_at = '2026-12-23T09:59:50Z'; }],
    ['the one that is left is not on the watch', () => { rowOf(THIS).status = 'failed'; }],
    ['the one that is left has changed since', () => { one = part('one', 1, 7000); }],
  ])('%s: it stays', async (_n, set) => {
    set();
    await goes([one]);
    expect(garmin.account.has(rowOf(OTHER).garmin_workout_id as string)).toBe(true);
  });

  it('the first was cancelled, so the second has its place in the week: neither goes', async () => {
    await goes([two]);
    expect(held()).toEqual([THIS, OTHER]);
  });
});
