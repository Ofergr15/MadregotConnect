// Row 113, `watch_club_after_academy`: somebody left the academy, and the club's workout takes the place of their old coach's.
// It takes workouts off a real watch, so most of this is what it does NOT do. The real sender on a Garmin in memory, synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES, isAdminOnlyFeature, isPersonalFeature } from '@/lib/features/flags';

const F = 'watch_club_after_academy';
let w: ReturnType<typeof watchWorld>;
/** The tables this step reads beside the watch's own. */
let more: ReturnType<typeof createMemoryDb>;
/** Every call that changes the account, or asks whether something is there, in order. */
const calls: string[] = [];
const g = { deleteFails: '', keeps: false, mute: false, refuse: '', noVerify: '' };
const young = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async createWorkout(x: { workoutName: string }) { if (g.refuse && x.workoutName === g.refuse) throw new Error('ERROR: (503), x, {}'); const id = await super.createWorkout(x); calls.push(`+${id}`); return id; }
    async deleteWorkout(id: string) { calls.push(`-${id}`); if (g.deleteFails) throw new Error(g.deleteFails); if (!g.keeps) await super.deleteWorkout(id); }
    async workoutExists(id: string) { calls.push(`?${id}`); if (g.mute) throw new Error('ERROR: (500), x, {}'); return super.workoutExists(id); }
    async verifyWorkoutOnAccount(id: string) { calls.push(`v${id}`); if (g.noVerify === id) throw new Error('not on account'); return super.verifyWorkoutOnAccount(id); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(young.ids), failed: false }) }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');

const WED = dateOf(3), THU = dateOf(4), FRI = dateOf(5);
let club: string, own: string, thu: string, fri: string;
const oldId = (rowId: string) => String(w.tables.workout_deliveries.find((r) => r.id === rowId)!.garmin_workout_id);
const row = (scope_type: string, scope_id: string, enabled = true) => ({ feature: F, scope_type, scope_id, enabled });
const turn = (...rows: object[]) => { w.tables.feature_enablements = rows as never; };
const send = (o: object = {}, days = [3, 4, 5]) => {
  calls.length = 0;
  return pushWeekToAthlete({
    supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: days.map((d) => w.workout(d, 'club')) as never,
    weekStartDate: WEEK, planId: club, paceTarget: false, notify: false, cleanDayOnce: true, ...o,
  });
};
const deleted = () => calls.filter((c) => c.startsWith('-')).map((c) => c.slice(1));
const events = () => more.tables.client_events.map((e) => String(e.message).split(' ').slice(0, 2).join(' '));
/** Nothing was taken off, and the send is what it always was. */
const nothingWent = async (o: object = {}) => {
  expect(await send(o)).toMatchObject({ status: 'success' });
  expect(deleted()).toEqual([]);
  expect(onAccount()).toEqual(expect.arrayContaining([`${THU} club`, `${THU} קודם`, `${FRI} club`, `${FRI} קודם`]));
  expect(w.tables.workout_deliveries.map((r) => r.id)).toEqual(expect.arrayContaining([thu, fri]));
};
/** The reads and writes of `table` whose columns start so fail (`columns` empty: its inserts). */
const breaks = (table: string, columns: string, code = '57014') => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== table) return q;
    const down: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code, message: 'no answer' } }).then(ok) : () => down) });
    if (!columns) { q.insert = (() => down) as never; return q; }
    const select = q.select.bind(q);
    q.select = ((c: string) => (c === columns ? down : select(c))) as never;
    return q;
  }) as never;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); // Wednesday
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  Object.assign(g, { deleteFails: '', keeps: false, mute: false, refuse: '', noVerify: '' });
  young.ids = [];
  w = watchWorld();
  more = createMemoryDb({ schema: {
    client_events: ['id', 'kind', 'route', 'message'], events: ['id', 'kind', 'date', 'end_date'], athlete_races: ['id', 'athlete_id', 'race_date'],
    academy_candidates: ['id', 'athlete_id'], academy_characterizations: ['id', 'candidate_id', 'target_race_date'],
    academy_goals: ['athlete_id', 'target_race_date'],
  } });
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => (t in more.tables ? more.client.from(t) : from(t))) as never;
  w.runner('a'); w.runner('b');
  own = w.plan('a', [3, 4, 5], 'own', { original_input: '[built in-app]' });
  w.delivery('a', own, 3); thu = w.delivery('a', own, 4); fri = w.delivery('a', own, 5);
  club = w.plan(null, [3, 4, 5], 'club');
  turn(row('athlete', 'a'));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('off by default, a list of people, and only an admin may write it', () => {
  expect(FEATURES[F].defaultEnabled).toBe(false);
  expect(isPersonalFeature(F)).toBe(true);
  expect(isAdminOnlyFeature(F)).toBe(true);
});

describe('on, for this one account', () => {
  it("the coming days keep the club's workout only; today keeps both", async () => {
    const [t, f] = [oldId(thu), oldId(fri)];
    expect(await send()).toMatchObject({ status: 'success', sentDates: [WED, THU, FRI] });
    expect(onAccount()).toEqual([`${WED} club`, `${WED} קודם`, `${THU} club`, `${FRI} club`]);
    expect(deleted()).toEqual([t, f]);
    expect(w.tables.workout_deliveries.filter((r) => r.plan_id === own).map((r) => r.workout_date)).toEqual([WED]);
    expect(w.tables.weekly_plans.some((p) => p.id === own)).toBe(true);
  });

  it('the new one is there, and read back, before the old one goes; and it is written down before and after', async () => {
    const t = oldId(thu);
    await send({}, [4]);
    expect(calls).toEqual(['+w1', 'vw1', 'vw1', `?${t}`, `-${t}`, `?${t}`]);
    expect(events()).toEqual([`taking_off day=${THU}`, `removed day=${THU}`]);
    expect(more.tables.client_events[0]).toMatchObject({ kind: 'watch_left_academy', message: expect.stringContaining(`key=day-4-part-1-single plan=${own} delivery=${thu} garmin=${t}`) });
    expect(JSON.stringify(more.tables.client_events)).not.toContain('athlete');
  });

  it('a second send finds nothing more to take off but its own earlier copies', async () => {
    await send(); const n = more.tables.client_events.length;
    await send();
    expect(more.tables.client_events).toHaveLength(n);
    expect(onAccount()).toEqual([`${WED} club`, `${WED} קודם`, `${THU} club`, `${FRI} club`]);
  });

  it('with the new-before-old order too', async () => {
    await send({ newFirst: true });
    expect(onAccount()).toEqual([`${WED} club`, `${WED} קודם`, `${THU} club`, `${FRI} club`]);
  });

  it("a day the club's week has nothing on keeps the old one", async () => {
    await send({}, [4]);
    expect(onAccount()).toEqual([`${WED} קודם`, `${THU} club`, `${FRI} קודם`]);
  });

  it("the runner's own phone is a day ahead: that day has begun, and stays", async () => {
    const f = oldId(fri);
    await send({ today: THU });
    expect(deleted()).toEqual([f]);
    expect(onAccount()).toEqual(expect.arrayContaining([`${THU} קודם`, `${THU} club`, `${FRI} club`]));
    expect(onAccount()).not.toContain(`${FRI} קודם`);
  });
});

describe('who it is not for: both workouts stay', () => {
  it.each([
    ['no row', []],
    ['the row says off', [row('athlete', 'a', false)]],
    ['the whole club', [row('club', '*')]],
    ['a role', [row('role', 'athlete')]],
    ['a pack', [row('squad', 'g1')]],
    ['the academy', [row('academy', 'academy')]],
    ['another person', [row('athlete', 'b')]],
    ['two people', [row('athlete', 'a'), row('athlete', 'b')]],
  ])('%s', async (_n, rows) => { turn(...rows); await nothingWent(); expect(more.tables.client_events).toEqual([]); });

  it('a youth by their row, that the kept list does not know yet', async () => { w.tables.athletes[0].is_youth = true; await nothingWent(); });

  it('under 21 or not is empty', async () => { w.tables.athletes[0].is_youth = null; await nothingWent(); });

  it('still in the academy, or a youth by the list: the club does not send these days at all', async () => {
    w.tables.athletes[0].is_academy = true;
    await send(); expect(calls).toEqual([]);
    w.tables.athletes[0].is_academy = false; young.ids = ['a'];
    await send(); expect(calls).toEqual([]);
  });

  it("not the club's week: a one-day session leaves it", async () => {
    await send({ planId: null, deliveryKey: 'day-session' }, [4]);
    expect(deleted()).toEqual([]);
    expect(onAccount()).toContain(`${THU} קודם`);
  });
});

describe('what stays on the watch', () => {
  const old = (id: string) => w.tables.workout_deliveries.find((r) => r.id === id)!;
  /** Only Thursday's stays; Friday's goes as always. */
  const thursdayStays = async () => {
    const [t, f] = [oldId(thu), oldId(fri)];
    await send();
    expect(deleted()).toEqual([f]);
    expect(garmin.account.has(t)).toBe(true);
    expect(old(thu)).toBeTruthy();
  };

  it('marked as run on the watch', async () => { old(thu).device_confirmed_at = '2026-12-22T06:00:00Z'; await thursdayStays(); });
  it('a run came from it', async () => { w.tables.athlete_activities.push({ id: 'r1', athlete_id: 'a', garmin_workout_id: oldId(thu) }); await thursdayStays(); });
  it('a run is tied to that session of their week', async () => { w.tables.activity_plan_matches.push({ id: 'm1', athlete_id: 'a', weekly_plan_id: own, workout_key: 'day-4-part-1-single' }); await thursdayStays(); });
  it.each(['pending', 'failed'])('its row is %s: not known to be there', async (status) => { old(thu).status = status; await thursdayStays(); });
  it('its Garmin id is on another row too', async () => { w.delivery('b', null, 4, { garmin_workout_id: oldId(thu) }); await thursdayStays(); });
  it('a race of theirs', async () => { more.tables.athlete_races.push({ id: 'x', athlete_id: 'a', race_date: THU }); await thursdayStays(); });
  it("a race of the club's calendar that began the day before", async () => { more.tables.events.push({ id: 'e', kind: 'race', date: WED, end_date: THU }); await thursdayStays(); });
  it('the race they told the academy about', async () => {
    more.tables.academy_candidates.push({ id: 'c', athlete_id: 'a' });
    more.tables.academy_characterizations.push({ id: 'h', candidate_id: 'c', target_race_date: THU });
    await thursdayStays();
  });
  it('the race that is only in their goal', async () => { more.tables.academy_goals.push({ athlete_id: 'a', target_race_date: THU }); await thursdayStays(); });
  it('no table of goals yet: no goal, and the rest goes on', async () => {
    breaks('academy_goals', 'target_race_date', '42P01');
    const [t, f] = [oldId(thu), oldId(fri)];
    await send();
    expect(deleted()).toEqual([t, f]);
  });
  it("the club's workout was found there from before, and the runner had taken it off the day: their old coach's stays", async () => {
    turn();
    await send({ newFirst: true });
    const mine = w.tables.workout_deliveries.find((r) => r.plan_id === club && r.workout_date === THU)!;
    garmin.account.get(String(mine.garmin_workout_id))!.date = '';
    turn(row('athlete', 'a'));
    const made = garmin.creates;
    const began = w.tables.workout_deliveries.filter((r) => r.plan_id === club).map((r) => String(r.created_at)).sort()[0];
    expect(await send({ newFirst: true, since: began })).toMatchObject({ status: 'success' });
    expect(garmin.creates).toBe(made); // found, all three
    expect(deleted()).toEqual([]);
    expect(onAccount()).toEqual(expect.arrayContaining([`${THU} קודם`, `${FRI} קודם`]));
    expect(more.tables.client_events).toEqual([]);
  });
  it("somebody else's goal, and a goal with no date, keep nothing", async () => {
    more.tables.academy_goals.push({ athlete_id: 'b', target_race_date: THU }, { athlete_id: 'a', target_race_date: null });
    const [t, f] = [oldId(thu), oldId(fri)];
    await send();
    expect(deleted()).toEqual([t, f]);
  });
  it('a day written by hand for them, not sent yet', async () => { w.plan('a', [4], 'race', {}, { manual: true, personalDays: [4] }); await thursdayStays(); });
  it('a week by hand that does not say which days: nothing goes', async () => { w.plan('a', [4], 'race', {}, { manual: true }); await nothingWent(); });
  it('a workout of a one-day session, of a pack, and one the runner made', async () => {
    w.delivery('a', null, 4, { workout_key: 'day-session', garmin_workout_id: 'session' });
    garmin.account.set('session', { date: THU, name: 'session', target: null });
    garmin.account.set('mine', { date: THU, name: 'mine', target: null });
    await send();
    expect(onAccount()).toEqual(expect.arrayContaining([`${THU} mine`, `${THU} session`]));
  });
  it('the runner took it off already: nothing is asked of Garmin, and the row stays', async () => {
    garmin.account.delete(oldId(thu));
    const f = oldId(fri);
    await send();
    expect(deleted()).toEqual([f]);
    expect(old(thu)).toBeTruthy();
  });
});

describe('not read, or not clear: nothing goes', () => {
  it.each([
    ['the switch', 'feature_enablements', 'scope_id, enabled'],
    ['the runner', 'athletes', 'id, is_academy, is_youth'],
    ['under 21 or not', 'athletes', 'is_youth'],
    ['their weeks', 'weekly_plans', 'id, athlete_id, original_input, parsed_workouts'],
    ['the rows', 'workout_deliveries', 'id, plan_id, workout_date, workout_key, garmin_workout_id, status, error_message, device_confirmed_at'],
    ['whose the ids are', 'workout_deliveries', 'id, garmin_workout_id'],
    ['their runs', 'athlete_activities', 'garmin_workout_id'],
    ['what the runs are tied to', 'activity_plan_matches', 'weekly_plan_id, workout_key'],
    ["the club's races", 'events', 'date, end_date'],
    ['their races', 'athlete_races', 'race_date'],
    ['their goal', 'academy_goals', 'target_race_date'],
    ['the academy card', 'academy_candidates', 'id'],
    ['the record of what goes', 'client_events', ''],
  ])('%s', async (_n, table, columns) => { breaks(table, columns); await nothingWent(); });

  it('Garmin does not say whether it is there', async () => { g.mute = true; await nothingWent(); });

  it("the club's workout of the day is not on the account", async () => {
    g.noVerify = 'w2'; // Thursday's; the send itself reads the last one back
    await nothingWent();
  });

  it('the send failed: the old ones stay', async () => {
    g.refuse = 'club';
    const [t, f] = [oldId(thu), oldId(fri)];
    expect(await send()).toMatchObject({ status: 'failed' });
    expect(garmin.account.has(t) && garmin.account.has(f)).toBe(true);
  });

  it.each(['ERROR: (429), Too Many Requests, {}', 'timeout of 30000ms exceeded', 'ERROR: (500), x, {}'])('the delete is refused (%s): one try, the row stays, and the send is still a success', async (why) => {
    const t = oldId(thu); g.deleteFails = why;
    expect(await send()).toMatchObject({ status: 'success', sentDates: [WED, THU, FRI] });
    expect(deleted()).toEqual([t]);
    expect(events()).toEqual([`taking_off day=${THU}`, `not_clear day=${THU}`]);
    expect(w.tables.workout_deliveries.find((r) => r.id === thu)).toMatchObject({ status: 'success' });
  });

  it('Garmin says yes and still has it: the row stays, and the next day is not touched', async () => {
    const t = oldId(thu); g.keeps = true;
    await send();
    expect(deleted()).toEqual([t]);
    expect(w.tables.workout_deliveries.map((r) => r.id)).toEqual(expect.arrayContaining([thu, fri]));
  });
});
