// Row 113, `watch_club_after_academy`: somebody left the academy, and the club's workout takes the place of their old coach's.
// It takes workouts off a real watch, so most of this is what it does NOT do. The real sender on a Garmin in memory, synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES, isAdminOnlyFeature, isPersonalFeature } from '@/lib/features/flags';

const F = 'watch_club_after_academy';
type Entry = { workoutId: string; date: string | null };
let w: ReturnType<typeof watchWorld>;
/** The tables this step reads beside the watch's own. */
let more: ReturnType<typeof createMemoryDb>;
/** Every call that changes the account, or asks whether something is there, in order. */
const calls: string[] = [];
const g = { deleteFails: '', keeps: false, mute: false, refuse: '', noVerify: '', calendar: null as null | 'down' | `down ${string}` | ((l: Entry[]) => Entry[]) };
const young = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async createWorkout(x: { workoutName: string }) { if (g.refuse && x.workoutName === g.refuse) throw new Error('ERROR: (503), x, {}'); const id = await super.createWorkout(x); calls.push(`+${id}`); return id; }
    async deleteWorkout(id: string) { calls.push(`-${id}`); if (g.deleteFails) throw new Error(g.deleteFails); if (!g.keeps) await super.deleteWorkout(id); }
    async workoutExists(id: string) { calls.push(`?${id}`); if (g.mute) throw new Error('ERROR: (500), x, {}'); return super.workoutExists(id); }
    async workoutsInMonthOf(date: string) {
      calls.push(`c${date.slice(0, 7)}`);
      if (g.calendar === 'down' || g.calendar === `down ${date.slice(0, 7)}`) throw new Error('ERROR: (500), x, {}');
      const list = await super.workoutsInMonthOf(date);
      return typeof g.calendar === 'function' ? g.calendar(list) : list;
    }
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
/** The workout of a delivery row, as it was sent. */
const asSent = (dow: number, text = '4:30-4:40') => ({
  workoutName: `קודם ${dow}`, description: 'Added by Madregot app', sportType: { sportTypeId: 1, sportTypeKey: 'running' }, watchText: 3,
  workoutSegments: [{ segmentOrder: 1, sportType: { sportTypeId: 1, sportTypeKey: 'running' }, workoutSteps: [{ type: 'ExecutableStepDTO', stepId: 1, stepOrder: 1, childStepId: null, stepType: { stepTypeId: 3, stepTypeKey: 'interval' }, endCondition: { conditionTypeId: 3, conditionTypeKey: 'distance' }, endConditionValue: 5000, targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' }, description: text }] }],
});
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
  Object.assign(g, { deleteFails: '', keeps: false, mute: false, refuse: '', noVerify: '', calendar: null });
  young.ids = [];
  w = watchWorld();
  more = createMemoryDb({ schema: {
    client_events: ['id', 'kind', 'route', 'message', 'athlete_id'], events: ['id', 'kind', 'date', 'end_date'], athlete_races: ['id', 'athlete_id', 'race_date'],
    academy_candidates: ['id', 'athlete_id'], academy_characterizations: ['id', 'candidate_id', 'target_race_date'],
    academy_goals: ['athlete_id', 'target_race_date'],
  } });
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => (t in more.tables ? more.client.from(t) : from(t))) as never;
  w.runner('a'); w.runner('b');
  own = w.plan('a', [3, 4, 5], 'own', { original_input: '[built in-app]' });
  w.delivery('a', own, 3, { workout_data: asSent(3) }); thu = w.delivery('a', own, 4, { workout_data: asSent(4) }); fri = w.delivery('a', own, 5, { workout_data: asSent(5) });
  Object.assign(w.tables.athletes[0], { availability: 'active', birth_date: '1990-05-05' });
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
    expect(calls).toEqual(['+w1', 'vw1', 'vw1', `?${t}`, 'c2026-11', 'c2027-01', 'c2026-12', `-${t}`, `?${t}`]);
    expect(events()).toEqual([`taking_off day=${THU}`, `removed day=${THU}`]);
    expect(more.tables.client_events[0]).toMatchObject({ kind: 'watch_left_academy', message: expect.stringContaining(`key=day-4-part-1-single plan=${own} delivery=${thu} garmin=${t}`) });
    expect(more.tables.client_events.every((e) => e.athlete_id === 'a' && !String(e.message).includes('athlete'))).toBe(true);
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
    ['the runner', 'athletes', 'id, is_academy, is_youth, birth_date'],
    ['injured or on a break', 'athletes', 'id, availability, availability_set_by, availability_since, academy_pause_reason'],
    ['under 21 or not', 'athletes', 'is_youth'],
    ['their weeks', 'weekly_plans', 'id, athlete_id, original_input, parsed_workouts'],
    ['the rows', 'workout_deliveries', 'id, plan_id, workout_date, workout_key, garmin_workout_id, status, error_message, device_confirmed_at, workout_data'],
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

describe('injured, or on a break', () => {
  const is = (o: object) => { Object.assign(w.tables.athletes[0], o); };
  const pause = (from: string, until: string | null) => is({ availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from, until }) });
  /** Nothing was asked of Garmin about it, and nothing is on record. */
  const untouched = async () => { await nothingWent(); expect(more.tables.client_events).toEqual([]); };

  it('injured: both stay', async () => { is({ availability: 'injured' }); await untouched(); });
  it('paused with no dates: both stay', async () => { is({ availability: 'paused' }); await untouched(); });
  it('on a break now, over before the days of the workouts: both stay all the same', async () => { pause('2026-12-21', WED); await untouched(); });
  it('a break that begins on Friday: Friday stays, Thursday goes', async () => {
    pause(FRI, null);
    const t = oldId(thu);
    await send();
    expect(deleted()).toEqual([t]);
  });
  it('a break that is over: as anybody', async () => {
    pause('2026-12-10', '2026-12-15');
    const [t, f] = [oldId(thu), oldId(fri)];
    await send();
    expect(deleted()).toEqual([t, f]);
  });
});

describe('under 21 by the birth date', () => {
  const born = (birth_date: string | null) => { w.tables.athletes[0].birth_date = birth_date; };
  it.each([['20 years old', '2006-01-10'], ['21 tomorrow', '2005-12-24'], ['a date that has not come yet', '2030-01-01'], ['one that is no date', 'x']])('%s, with no mark: both stay', async (_n, day) => { born(day); await nothingWent(); expect(more.tables.client_events).toEqual([]); });
  it('21 today: as anybody, and nothing is said of the birth date', async () => {
    born('2005-12-23');
    const [t, f] = [oldId(thu), oldId(fri)];
    await send();
    expect(deleted()).toEqual([t, f]);
    expect(JSON.stringify(more.tables.client_events)).not.toMatch(/birth|2005/);
  });
  it.each([['none', null], ['an empty one', '']])('%s: the mark decides as before, and the line says so', async (_n, day) => {
    born(day);
    const t = oldId(thu);
    await send({}, [4]);
    expect(deleted()).toEqual([t]);
    expect(more.tables.client_events.map((e) => String(e.message).includes(' birth=unknown'))).toEqual([true, true]);
  });
  it('none, and marked: both stay', async () => { born(null); w.tables.athletes[0].is_youth = true; await nothingWent(); });
});

describe("Garmin's own calendar", () => {
  /** Thursday stays, with a line that says why; Friday goes. */
  const thursdayKept = async () => {
    const f = oldId(fri);
    await send();
    expect(deleted()).toEqual([f]);
    expect(w.tables.workout_deliveries.some((r) => r.id === thu)).toBe(true);
    expect(events()).toEqual([`kept_day day=${THU}`, `taking_off day=${FRI}`, `removed day=${FRI}`]);
  };
  it('the runner moved the old one to another day', async () => { garmin.account.get(oldId(thu))!.date = dateOf(6); await thursdayKept(); });
  it('the runner moved it to another month', async () => { garmin.account.get(oldId(thu))!.date = '2027-01-02'; await thursdayKept(); });
  it('the runner put it on one more day too', async () => { const t = oldId(thu); g.calendar = (l) => [...l, { workoutId: t, date: dateOf(6) }]; await thursdayKept(); });
  it("the club's one is not on that day, whatever the send said", async () => { g.calendar = (l) => l.filter((c) => !(c.workoutId.startsWith('w') && c.date === THU)); await thursdayKept(); });
  it("the club's one is on another day", async () => { g.calendar = (l) => l.map((c) => (c.workoutId.startsWith('w') && c.date === THU ? { ...c, date: dateOf(6) } : c)); await thursdayKept(); });
  it.each([['before', '2026-11-30'], ['after', '2027-01-02']])('the runner put it on a day of the month %s too: it stays', async (_n, day) => {
    const t = oldId(thu);
    g.calendar = (l) => (l.some((c) => c.date?.startsWith('2026-12')) ? l : [{ workoutId: t, date: day }]);
    await thursdayKept();
  });
  it.each(['2026-11', '2027-01', '2026-12'])('the month %s is not read: both stay on every day', async (month) => {
    g.calendar = `down ${month}`;
    await nothingWent();
    expect(more.tables.client_events).toEqual([]);
  });
  it('an entry of the old one with a day we cannot read, beside the good one: it stays', async () => { const t = oldId(thu); g.calendar = (l) => [...l, { workoutId: t, date: null }]; await thursdayKept(); });
  it("the same for the club's one", async () => { g.calendar = (l) => [...l, ...l.filter((c) => c.workoutId.startsWith('w') && c.date === THU).map((c) => ({ ...c, date: null }))]; await thursdayKept(); });
  it('an entry of another workout with no day changes nothing', async () => {
    g.calendar = (l) => [...l, { workoutId: 'another', date: null }];
    const [t, f] = [oldId(thu), oldId(fri)];
    await send();
    expect(deleted()).toEqual([t, f]);
  });

  it('an empty calendar: both stay on every day', async () => { g.calendar = () => []; await nothingWent(); expect(events()).toEqual([`kept_day day=${THU}`, `kept_day day=${FRI}`]); });
  it('not read: both stay on every day, and nothing is written', async () => { g.calendar = 'down'; await nothingWent(); expect(more.tables.client_events).toEqual([]); });

  it.each([['2026-12-24', '2026/month/11'], ['2027-01-02', '2027/month/0']])('asks for the month of %s, once, and only reads', async (day, path) => {
    const { GarminClient } = await vi.importActual<typeof import('@/lib/garmin/client')>('@/lib/garmin/client');
    const client = new GarminClient({ email: 'a@example.test', tokens: {}, lastAuth: '' });
    const get = vi.fn(async (_url: string) => ({ calendarItems: [{ workoutId: 9, date: day }] }));
    const post = vi.fn();
    (client as unknown as { http: () => unknown }).http = () => ({ get, post });
    expect(await client.workoutsInMonthOf(day)).toEqual([{ workoutId: '9', date: day }]);
    expect(get.mock.calls).toEqual([[`https://connectapi.garmin.com/calendar-service/year/${path}`]]);
    expect(post).not.toHaveBeenCalled();
  });

  it('reads what Garmin sends: ids as text; no id is left out, an id with no day is kept as such, and no list is an error', async () => {
    const { readCalendarWorkouts } = await import('@/lib/garmin/delivery');
    expect(readCalendarWorkouts({ calendarItems: [{ itemType: 'workout', workoutId: 123, date: '2026-12-24' }, { itemType: 'activity', id: 5, date: '2026-12-24' }, { workoutId: 7 }, null] }))
      .toEqual([{ workoutId: '123', date: '2026-12-24' }, { workoutId: '7', date: null }]);
    for (const answer of [null, {}, '', { calendarItems: null }]) expect(() => readCalendarWorkouts(answer)).toThrow();
  });
});

describe('the structure of the workout is kept before our row goes', () => {
  const data = () => w.tables.workout_deliveries.find((r) => r.id === thu)!;
  const line = () => String(more.tables.client_events[0].message);
  const saved = () => JSON.parse(line().split(' workout=')[1]);
  const step = (o: object = {}) => ({ ...asSent(4).workoutSegments[0].workoutSteps[0], ...o });
  const withSteps = (...workoutSteps: object[]) => ({ ...asSent(4), workoutSegments: [{ ...asSent(4).workoutSegments[0], workoutSteps }] });

  it('in the line that is written first: kinds, distances, times and paces, and our own name in place of the coach\'s', async () => {
    await send({}, [4]);
    const { watchText: _mark, ...sent } = asSent(4);
    expect(saved()).toEqual({ ...sent, workoutName: 'Madregot' });
    expect(line()).toContain(' words_left_out=no ');
    expect(w.tables.workout_deliveries.some((r) => r.id === thu)).toBe(false);
    expect(more.tables.client_events[1].message).not.toContain('workout=');
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('workoutName');
  });

  it('our own marks are not in it: the words it was sent with, and whose account it was', async () => {
    data().workout_data = { ...asSent(4), garminAccountRef: 'abc123', garminAccountLeft: 'def456' };
    await send({}, [4]);
    expect(JSON.stringify(more.tables.client_events)).not.toMatch(/watchText|garminAccount|abc123|def456/);
  });

  it('no free text of any place in the workout goes in, and the line says only that some was left out', async () => {
    data().workout_data = {
      ...withSteps(
        step({ description: 'SECRET1 4:30-4:40 אחרי הניתוח, דנה', note: 'SECRET2' }),
        { ...step({ stepId: 2, stepOrder: 2, description: 'SECRET3 דופק 150-160' }), type: 'RepeatGroupDTO', numberOfIterations: 3, stepType: { stepTypeId: 6, stepTypeKey: 'repeat', x: 'SECRET4' }, workoutSteps: [step({ stepId: 3, stepOrder: 3, childStepId: 2, description: 'SECRET5' })] },
      ),
      workoutName: 'SECRET6', description: 'SECRET7 שפעת', sportType: { sportTypeId: 1, sportTypeKey: 'SECRET8' }, author: 'SECRET9',
    };
    const t = oldId(thu);
    await send({}, [4]);
    expect(deleted()).toEqual([t]); // a heart rate or an injury in words is no reason to keep it any more: none of it is copied
    const all = JSON.stringify(more.tables.client_events);
    expect(all).not.toMatch(/SECRET|[\u0590-\u05ff]|150|160/);
    expect(line()).toContain(' words_left_out=yes ');
    expect(saved().workoutSegments[0].workoutSteps).toMatchObject([
      { description: '4:30-4:40', endConditionValue: 5000 },
      { type: 'RepeatGroupDTO', numberOfIterations: 3, endConditionValue: 3, workoutSteps: [{ stepId: 3, childStepId: 2, stepType: { stepTypeKey: 'interval' }, endConditionValue: 5000 }] },
    ]);
  });

  it('a pace the watch beeps at is kept, as numbers', async () => {
    data().workout_data = withSteps(step({ targetType: { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' }, targetValueOne: 3.7, targetValueTwo: 3.5 }));
    await send({}, [4]);
    expect(saved().workoutSegments[0].workoutSteps[0]).toMatchObject({ targetType: { workoutTargetTypeKey: 'pace.zone' }, targetValueOne: 3.7, targetValueTwo: 3.5 });
  });

  it('every kind of step the converter makes comes out as it went in', async () => {
    const { convertToGarminWorkout } = await vi.importActual<typeof import('@/lib/garmin/converter')>('@/lib/garmin/converter');
    const part = (type: string, durationType: string, durationValue?: number) => ({ order: 1, type, durationType, durationValue, targetType: 'open' });
    const made = convertToGarminWorkout({ dayOfWeek: 4, name: 'x', description: '', steps: [
      part('warmup', 'time', 600), { ...part('active', 'distance', 0), repeatCount: 4, repeatSteps: [part('interval', 'distance', 1000), part('recovery', 'time', 90), part('rest', 'open')] }, part('cooldown', 'open'),
    ] } as never, {} as never);
    data().workout_data = made;
    await send({}, [4]);
    const plain = JSON.parse(JSON.stringify(made));
    for (const s of plain.workoutSegments[0].workoutSteps.flatMap((x: { workoutSteps?: object[] }) => [x, ...(x.workoutSteps ?? [])])) delete s.description;
    expect(saved()).toEqual({ ...plain, workoutName: 'Madregot' });
  });

  it('what is kept can be given to Garmin again, on its day', async () => {
    await send({}, [4]);
    const again = new FakeGarminClient();
    await again.scheduleWorkout(await again.createWorkout(saved()), THU);
    expect(onAccount()).toContain(`${THU} Madregot`);
  });

  it.each([
    ['nothing', () => null], ['an empty one', () => ({})], ['no steps', () => withSteps()],
    ['a kind of step that is not ours', () => withSteps(step({ stepType: { stepTypeId: 9, stepTypeKey: 'other' } }))],
    ['a target that is not ours', () => withSteps(step(), step({ targetType: { workoutTargetTypeId: 4, workoutTargetTypeKey: 'heart.rate.zone' } }))],
    ['a repeat of nothing', () => withSteps(step({ type: 'RepeatGroupDTO', numberOfIterations: 3, workoutSteps: [] }))],
  ])('our row holds %s: it could not be put back, so it stays', async (_n, make) => {
    data().workout_data = make();
    const f = oldId(fri);
    await send();
    expect(deleted()).toEqual([f]);
    expect(events()[0]).toBe(`kept_steps day=${THU}`);
  });

  it('every line is the runner\'s row, so deleting the person deletes it (purgeAthlete.test.ts)', async () => {
    data().workout_data = null; // so that there is a line of each sort
    await send();
    expect(events()).toEqual([`kept_steps day=${THU}`, `taking_off day=${FRI}`, `removed day=${FRI}`]);
    expect(more.tables.client_events.map((e) => e.athlete_id)).toEqual(['a', 'a', 'a']);
  });

  it('the line came back cut: nothing goes', async () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t);
      if (t !== 'client_events') return q;
      const insert = q.insert.bind(q);
      q.insert = ((rows: Array<{ message: string }>) => insert(rows.map((r) => ({ ...r, message: r.message.slice(0, 200) })))) as never;
      return q;
    }) as never;
    await nothingWent();
  });
});
