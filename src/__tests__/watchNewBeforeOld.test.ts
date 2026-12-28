// `watch_new_before_old`: the new workout is on the Garmin account before the earlier one goes, on every way a workout is sent.
// Off (the default) the earlier one goes first, as always. The real senders on a Garmin in memory. Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { onMovedClock } from './helpers/moved-clock';
import { isAdminOnlyFeature, FEATURES } from '@/lib/features/flags';

let w: ReturnType<typeof watchWorld>;
/** Every call that changes the account, in order. */
const calls: string[] = [];
const checked: string[] = [];
/** The same without the dates. */
const onOff = () => calls.filter((c) => !c.startsWith('@'));
/** `mute`: it can't say whether a workout is there. Garmin refuses: a delete of these ids (or of all), and a create of the workout with this name. */
const g = { stuck: [] as string[], allStuck: false, refuse: '', mute: false, why: 'ERROR: (500), x, {}' };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class extends FakeGarminClient {
    async createWorkout(x: { workoutName: string }) { if (g.refuse && x.workoutName === g.refuse) throw new Error('ERROR: (503), Service Unavailable, {}'); const id = await super.createWorkout(x); calls.push(`+${id}`); return id; }
    async deleteWorkout(id: string) { calls.push(`-${id}`); if (g.allStuck || g.stuck.includes(id)) throw new Error(g.why); return super.deleteWorkout(id); }
    async workoutExists(id: string) { if (g.mute) throw new Error('ERROR: (500), x, {}'); return super.workoutExists(id); }
    async verifyWorkoutOnAccount(id: string) { checked.push(id); return super.verifyWorkoutOnAccount(id); }
    async scheduleWorkout(id: string, date: string) { calls.push(`@${id}`); return super.scheduleWorkout(id, date); }
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { startDaySessionSend, watchStatus } = await import('@/lib/day-session/watch');

const THU = dateOf(4), FRI = dateOf(5), SAT = dateOf(6);
const turn = (on: boolean) => { w.tables.feature_enablements = on ? [{ feature: 'watch_new_before_old', scope_type: 'athlete', scope_id: 'a', enabled: true }] : []; };
const rows = () => w.tables.workout_deliveries;
const onRecord = () => rows().filter((r) => r.garmin_workout_id).map((r) => `${r.garmin_workout_id} ${r.status}`).sort();
type Day = [number, string, object?];
const put = (planId: string, days: Day[], o: object = {}) => {
  vi.setSystemTime(Date.now() + 60_000);
  calls.length = checked.length = 0;
  return pushWeekToAthlete({
    supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: days.map(([d, n, more]) => ({ ...w.workout(d, n), ...more })) as never,
    weekStartDate: WEEK, planId, paceTarget: false, notify: false, cleanDayOnce: true, ...o,
  });
};
const session = async (name: string) => {
  vi.setSystemTime(Date.now() + 60_000);
  calls.length = checked.length = 0;
  const s = await startDaySessionSend({ date: THU, title: name, steps: w.workout(4, name).steps } as never, ['a'], null);
  await s.work;
  return s;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a'); turn(true);
  Object.assign(g, { stuck: [], allStuck: false, refuse: '', mute: false, why: 'ERROR: (500), x, {}' });
  calls.length = checked.length = 0;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('the switch is off by default, and only an admin may turn it on', () => {
  expect(FEATURES.watch_new_before_old.defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature('watch_new_before_old')).toBe(true);
});

describe('off: as always', () => {
  beforeEach(() => turn(false));
  it('a day and a one-day session: the earlier one goes first, and a failed create leaves the day empty', async () => {
    const id = w.plan(null, [4], 'club');
    await put(id, [[4, 'one']]); await put(id, [[4, 'two']]);
    expect(onOff()).toEqual(['-w1', '+w2']);
    g.refuse = 'three';
    await put(id, [[4, 'three']]);
    expect(onAccount()).toEqual([]);
    g.refuse = '';
    await session('one'); await session('two');
    expect(onOff()).toEqual(['-w3', '+w4']);
  });
});

// The club's week, an academy week, one day of either, a resend and a changed day all go through this one sender.
describe.each([['the club\'s plan', null], ['a trainee\'s own plan', 'a']])('%s', (_name, who) => {
  let id: string;
  beforeEach(async () => { id = w.plan(who, [4, 5], 'plan'); await put(id, [[4, 'thu'], [5, 'fri']]); });

  it('one day sent again: the new one first, then the earlier one; the other day is not touched', async () => {
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'success', workoutIds: ['w3'], sentDates: [THU] });
    expect(onOff()).toEqual(['+w3', '-w1']);
    expect([onAccount(), onRecord()]).toEqual([[`${THU} thu 2`, `${FRI} fri`], ['w2 success', 'w3 success']]);
  });
  it('the create fails: the earlier one stays with its record, and the next try replaces it', async () => {
    g.refuse = 'thu 2';
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'failed' });
    expect(onOff()).toEqual([]);
    expect([onAccount(), onRecord()]).toEqual([[`${THU} thu`, `${FRI} fri`], ['w1 success', 'w2 success']]);
    g.refuse = '';
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'success' });
    expect(onOff()).toEqual(['+w3', '-w1']);
    expect(rows()).toHaveLength(2);
  });
  it('the delete fails: the answer says so, and the next try takes the earlier one off and leaves the new one', async () => {
    g.stuck = ['w1'];
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'success', oldStays: [THU] });
    expect(onRecord()).toEqual(['w1 success', 'w2 success', 'w3 success']);
    // Still refused: said again, and no third copy.
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'success', oldStays: [THU], workoutIds: ['w3'] });
    g.stuck = [];
    const last = await put(id, [[4, 'thu 2']]);
    expect(last).toMatchObject({ status: 'success', workoutIds: ['w3'], sentDates: [THU] });
    expect(last.oldStays).toBeUndefined();
    expect(onOff()).toEqual(['-w1']);
    expect([onAccount(), onRecord()]).toEqual([[`${THU} thu 2`, `${FRI} fri`], ['w2 success', 'w3 success']]);
  });
  it('two are there and the workout was changed again, or the runner deleted the new one: a new one goes, and both earlier ones after it', async () => {
    g.stuck = ['w1'];
    await put(id, [[4, 'thu 2']]);
    g.stuck = [];
    await put(id, [[4, 'thu 3']]);
    // The leftover first, so there are never three; then the new one, and the one it replaces.
    expect(onOff()).toEqual(['-w1', '+w4', '-w3']);
    g.stuck = ['w4'];
    await put(id, [[4, 'thu 4']]);
    g.stuck = []; garmin.account.delete('w5');
    await put(id, [[4, 'thu 4']]);
    expect(onAccount()).toEqual([`${THU} thu 4`, `${FRI} fri`]);
  });
  it('the whole week goes day by day: what is done stays done, and the day whose create fails keeps what it had', async () => {
    g.refuse = 'sat';
    expect(await put(id, [[3, 'wed'], [4, 'thu 2'], [6, 'sat']])).toMatchObject({ status: 'failed' });
    expect(onAccount()).toEqual([`${dateOf(3)} wed`, `${THU} thu 2`, `${FRI} fri`]);
    g.refuse = 'fri 2';
    await put(id, [[3, 'wed'], [4, 'thu 2'], [5, 'fri 2'], [6, 'sat']]);
    expect(onAccount()).toEqual([`${dateOf(3)} wed`, `${THU} thu 2`, `${FRI} fri`]);
    g.refuse = '';
    expect(await put(id, [[3, 'wed'], [4, 'thu 2'], [5, 'fri'], [6, 'sat']])).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${dateOf(3)} wed`, `${THU} thu 2`, `${FRI} fri`, `${SAT} sat`]);
    expect(rows().map((r) => r.status)).toEqual(Array(4).fill('success'));
    // Each day by itself: its new one, read back, and then its earlier one.
    expect(onOff().map((c) => c[0]).join('')).toBe('+-+-+-+');
    expect(checked).toHaveLength(4);
  });
  it('a later create fails and nothing stands where the new one went (no date, or taken off by the runner): the new one stays', async () => {
    rows().find((r) => r.garmin_workout_id === 'w1')!.status = 'failed';
    garmin.account.delete('w1'); garmin.account.delete('w2');
    g.refuse = 'sat';
    await put(id, [[4, 'thu 2'], [5, 'fri 2'], [6, 'sat']]);
    expect(onAccount()).toEqual([`${THU} thu 2`, `${FRI} fri 2`]);
    g.refuse = '';
    await put(id, [[4, 'thu 2'], [5, 'fri 2'], [6, 'sat']]);
    expect(onAccount()).toEqual([`${THU} thu 2`, `${FRI} fri 2`, `${SAT} sat`]);
    expect(rows()).toHaveLength(3);
  });
  it('a session moved to another day: it is there on its new day before it goes from the old one, also past a rest row', async () => {
    const key = { workoutKey: 'day-4-part-1-single' };
    g.refuse = 'thu, moved';
    const move: Day[] = [[4, 'rest', { workoutKey: 'day-5-part-1-single', steps: [] }], [5, 'thu, moved', key]];
    expect(await put(id, move)).toMatchObject({ status: 'failed' });
    expect(onAccount()).toEqual([`${THU} thu`, `${FRI} fri`]);
    g.refuse = '';
    expect(await put(id, move)).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${FRI} thu, moved`]);
    expect(onOff()[0]).toBe('+w3');
  });
  it('a day that became rest is cleared as before, and a refusal there is not called "beside the new one"', async () => {
    g.stuck = ['w1'];
    expect((await put(id, [[4, 'rest', { steps: [] }]])).oldStays).toBeUndefined();
    expect(onRecord()).toContain('w1 success');
    g.stuck = [];
    await put(id, [[4, 'rest', { steps: [] }]]);
    expect(onAccount()).toEqual([`${FRI} fri`]);
  });
  it('two workouts on one day: neither is taken for the earlier copy of the other', async () => {
    const two: Day[] = [[4, 'am'], [4, 'pm', { workoutKey: 'day-4-part-2-single' }]];
    await put(id, two);
    g.allStuck = true; await put(id, two); g.allStuck = false;
    await put(id, two);
    expect(onAccount()).toEqual([`${THU} am`, `${THU} pm`, `${FRI} fri`]);
    expect(calls.filter((c) => c.startsWith('+'))).toEqual([]);
  });
});

describe('a one-day session', () => {
  it('the new one first; its record and the earlier one\'s are never both missing', async () => {
    await session('one'); await session('two');
    expect(onOff()).toEqual(['+w2', '-w1']);
    expect([onAccount(), onRecord(), rows().length]).toEqual([[`${THU} two`], ['w2 success'], 1]);
  });
  it('the create fails: the earlier one stays with its record, the coach sees a failure, and the next try replaces it', async () => {
    await session('one');
    g.refuse = 'two';
    expect((await session('two')).failed).toEqual(['a']);
    expect([onOff(), onAccount(), onRecord()]).toEqual([[], [`${THU} one`], ['w1 success']]);
    expect((await watchStatus(THU)).runners).toMatchObject([{ state: 'failed' }]);
    g.refuse = '';
    await session('two');
    expect([onOff(), onAccount(), rows().length]).toEqual([['+w2', '-w1'], [`${THU} two`], 1]);
  });
  it('the delete fails: arrived, the earlier copy is told, and the next try takes off that one alone', async () => {
    await session('one');
    g.stuck = ['w1'];
    await session('two');
    expect(onRecord()).toEqual(['w1 failed', 'w2 success']);
    expect(await watchStatus(THU)).toMatchObject({ runners: [{ state: 'ok' }], oldCopies: [{ athleteId: 'a' }] });
    await session('two');
    expect(onRecord()).toEqual(['w1 failed', 'w2 success']);
    g.stuck = [];
    await session('two');
    expect([onOff(), onAccount(), onRecord()]).toEqual([['-w1'], [`${THU} two`], ['w2 success']]);
    expect((await watchStatus(THU)).oldCopies).toEqual([]);
  });
  it('the day is the runner\'s own by now: nothing goes, and the earlier copy is taken off, as before', async () => {
    w.tables.athletes[0].is_academy = true;
    await session('one');
    w.delivery('a', w.plan('a', [4], 'own'), 4);
    await session('two');
    expect([onOff(), onAccount()]).toEqual([['-w1'], [`${THU} קודם`]]);
    expect(rows()).toHaveLength(1);
  });
});

// C-11 (pushWeekRemovedAndReplaced has it with the switch off): what Garmin answers to a second delete is not known.
describe.each([['off', false], ['on', true]])('a copy that a failed send had taken off already, switch %s', (_name, on) => {
  it.each([{}, { neverBeside: true }])('is not asked about again, and its row goes (%o)', async (o) => {
    const id = w.plan(null, [4], 'club');
    await put(id, [[4, 'one']]);
    turn(false); g.refuse = 'two';
    await put(id, [[4, 'two']]);
    expect(rows().find((r) => r.garmin_workout_id === 'w1')).toMatchObject({ status: 'failed', error_message: 'replaced by a push that then failed' });
    turn(on); g.allStuck = g.mute = true;
    // Still refused: the row stays as it was.
    await put(id, [[4, 'two']], o);
    expect([onOff(), onRecord()]).toEqual([[], ['w1 failed']]);
    g.refuse = '';
    const res = await put(id, [[4, 'two']], o);
    expect([res.status, res.oldStays, onOff(), onRecord(), rows().length]).toEqual(['success', undefined, ['+w2'], ['w2 success'], 1]);
  });
});

// A runner who is tried again (Garmin was down, or the week changed while they waited): never two of a day on the calendar.
describe('tried again, never beside', () => {
  const again = { neverBeside: true };
  let id: string;
  beforeEach(async () => { id = w.plan(null, [4, 5], 'club'); await put(id, [[4, 'thu'], [5, 'fri']]); });
  /** Of the calendar: a workout with no date is on no day. */
  const onDays = () => onAccount().filter((x) => x.startsWith('2026'));

  it('accepted with no date, then the earlier one goes, then it gets its day', async () => {
    expect(await put(id, [[4, 'thu 2'], [5, 'fri 2']], again)).toMatchObject({ status: 'success' });
    expect(calls).toEqual(['+w3', '-w1', '@w3', '+w4', '-w2', '@w4']);
    expect([onAccount(), rows().length]).toEqual([[`${THU} thu 2`, `${FRI} fri 2`], 2]);
  });
  it('the create fails: the day keeps the earlier one', async () => {
    g.refuse = 'thu 2';
    expect(await put(id, [[4, 'thu 2']], again)).toMatchObject({ status: 'failed' });
    expect([onAccount(), onRecord()]).toEqual([[`${THU} thu`, `${FRI} fri`], ['w1 success', 'w2 success']]);
  });
  it('the earlier one can\'t be taken off: failed, nothing beside it, and the new one is not left behind', async () => {
    g.stuck = ['w1'];
    expect(await put(id, [[4, 'thu 2']], again)).toMatchObject({ status: 'failed' });
    expect(calls).toEqual(['+w3', '-w1', '-w3']);
    expect([onAccount(), onRecord()]).toEqual([[`${THU} thu`, `${FRI} fri`], ['w1 success', 'w2 success']]);
    g.stuck = [];
    expect(await put(id, [[4, 'thu 2']], again)).toMatchObject({ status: 'success' });
    expect([onAccount(), rows().length]).toEqual([[`${THU} thu 2`, `${FRI} fri`], 2]);
  });
  it('no delete works at all: at most one more in the library, on no day and on record, however many tries', async () => {
    g.allStuck = true;
    for (let i = 0; i < 3; i++) expect(await put(id, [[4, 'thu 2']], again)).toMatchObject({ status: 'failed' });
    expect([onDays(), garmin.creates]).toEqual([[`${THU} thu`, `${FRI} fri`], 3]);
    expect(onRecord()).toEqual(['w1 success', 'w2 success', 'w3 failed']);
    g.allStuck = false;
    expect(await put(id, [[4, 'thu 2']], again)).toMatchObject({ status: 'success' });
    expect([onAccount(), onRecord()]).toEqual([[`${THU} thu 2`, `${FRI} fri`], ['w2 success', 'w4 success']]);
  });
  it('a leftover of an earlier version that can\'t be taken off (the half-sent week): no third one', async () => {
    g.stuck = ['w1'];
    await put(id, [[4, 'thu 2']]); // not a retry: beside, and told
    g.stuck = ['w1', 'w3'];
    expect(await put(id, [[4, 'thu 3']], again)).toMatchObject({ status: 'failed' });
    expect(onDays()).toEqual([`${THU} thu`, `${THU} thu 2`, `${FRI} fri`]);
    g.stuck = [];
    expect(await put(id, [[4, 'thu 3']], again)).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${THU} thu 3`, `${FRI} fri`]);
  });
  it('two workouts on one day: the second one\'s earlier copy waits for its own turn', async () => {
    const pm = { workoutKey: 'day-4-part-2-single' };
    await put(id, [[4, 'am'], [4, 'pm', pm]]);
    g.refuse = 'pm 2';
    expect(await put(id, [[4, 'am 2'], [4, 'pm 2', pm]], again)).toMatchObject({ status: 'failed' });
    expect(onAccount()).toEqual([`${THU} am 2`, `${THU} pm`, `${FRI} fri`]);
    g.refuse = '';
    await put(id, [[4, 'am 2'], [4, 'pm 2', pm]], again);
    expect(onAccount()).toEqual([`${THU} am 2`, `${THU} pm 2`, `${FRI} fri`]);
  });
  it('a trainee\'s own workout: the club\'s goes last, so the day keeps it while the earlier one is stuck', async () => {
    const own = w.plan('a', [4], 'own');
    w.delivery('a', own, 5, { workout_key: 'day-4-part-1-single', garmin_workout_id: 'x' });
    garmin.account.set('x', { date: FRI, name: 'own', target: null });
    g.stuck = ['x'];
    expect(await put(own, [[4, 'own']], again)).toMatchObject({ status: 'failed' });
    expect(onAccount()).toEqual([`${THU} thu`, `${FRI} fri`, `${FRI} own`]);
    g.stuck = [];
    expect(await put(own, [[4, 'own']], again)).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${THU} own`, `${FRI} fri`]);
  });
});

describe('day by day', () => {
  let id: string;
  const RATE = 'ERROR: (429), Too Many Requests, {}';
  beforeEach(async () => { id = w.plan(null, [4, 5, 6], 'club'); await put(id, [[4, 'thu'], [5, 'fri'], [6, 'sat']]); });

  it.each([RATE, 'timeout of 30000ms exceeded'])('after "%s" to a delete nothing more is deleted, and the days to come keep what they have', async (why) => {
    g.allStuck = true; g.why = why;
    expect(await put(id, [[4, 'thu 2'], [5, 'fri 2'], [6, 'sat 2']])).toMatchObject({ status: 'failed', error: why });
    expect(onOff()).toEqual(['+w4', '-w1']);
    expect(onAccount()).toEqual([`${THU} thu`, `${THU} thu 2`, `${FRI} fri`, `${SAT} sat`]);
    // Tried again: of the day that has its new one only the earlier one is taken off.
    g.allStuck = false;
    expect(await put(id, [[4, 'thu 2'], [5, 'fri 2'], [6, 'sat 2']])).toMatchObject({ status: 'success' });
    expect(onOff()).toEqual(['-w1', '+w5', '-w2', '+w6', '-w3']);
    expect([onAccount(), rows().length]).toEqual([[`${THU} thu 2`, `${FRI} fri 2`, `${SAT} sat 2`], 3]);
  });
  it('a 429 in the middle: the next try does not make the finished day again', async () => {
    vi.spyOn(FakeGarminClient.prototype, 'scheduleWorkout').mockImplementation(async (wid: string, on: string) => {
      if (wid === 'w5') throw new Error(RATE);
      garmin.account.get(wid)!.date = on;
    });
    const first = await put(id, [[4, 'thu 2'], [5, 'fri 2'], [6, 'sat 2']]);
    expect(first).toMatchObject({ status: 'failed', error: RATE, began: new Date().toISOString() });
    expect(onOff()).toEqual(['+w4', '-w1', '+w5']);
    expect(await put(id, [[4, 'thu 2'], [5, 'fri 2'], [6, 'sat 2']], { since: first.began })).toMatchObject({ status: 'success', workoutIds: ['w4', 'w6', 'w7'], sentDates: [THU, FRI, SAT] });
    expect(onOff()).toEqual(['-w5', '+w6', '-w2', '+w7', '-w3']);
    expect([onAccount(), rows().length]).toEqual([[`${THU} thu 2`, `${FRI} fri 2`, `${SAT} sat 2`], 3]);
  });
  it('the runner took it off the calendar and it stayed on the account: a send that a person presses puts it back, also after Garmin was down', async () => {
    for (const [o, now] of [[{}, 'w4'], [{ neverBeside: true }, 'w5']] as const) {
      garmin.account.get(rows().find((r) => r.workout_date === THU)!.garmin_workout_id as string)!.date = '';
      expect(await put(id, [[4, 'thu']], o)).toMatchObject({ status: 'success', workoutIds: [now], sentDates: [THU] });
      expect(onAccount()).toEqual([`${THU} thu`, `${FRI} fri`, `${SAT} sat`]);
    }
    expect(rows()).toHaveLength(3);
  });
  it('a single copy is taken only by the clock\'s next try, and when it is of that send, confirmed, the same, and there', async () => {
    const clock = { since: String(rows().find((r) => r.garmin_workout_id === 'w1')!.created_at) };
    expect(await put(id, [[4, 'thu']], clock)).toMatchObject({ status: 'success', workoutIds: ['w1'] });
    expect(onOff()).toEqual([]);
    rows().find((r) => r.garmin_workout_id === 'w1')!.status = 'pending';
    await put(id, [[4, 'thu']], clock);
    expect(onOff()).toEqual(['+w4', '-w1']);
    garmin.account.delete('w4');
    await put(id, [[4, 'thu']], clock);
    expect(onOff()).toEqual(['+w5', '-w4']);
    // From before that send: the day is done again.
    await put(id, [[4, 'thu']], { since: new Date(Date.now() + 1000).toISOString() });
    expect(onOff()).toEqual(['+w6', '-w5']);
    turn(false);
    await put(id, [[4, 'thu']], clock);
    expect(onOff()).toEqual(['-w6', '+w7']);
  });
  it('a press whose new one could not be read back: the older copy of the same workout is not taken for it', async () => {
    garmin.account.get('w1')!.date = '';
    const read = vi.spyOn(FakeGarminClient.prototype, 'verifyWorkoutOnAccount').mockRejectedValue(new Error(RATE));
    const first = await put(id, [[4, 'thu'], [5, 'fri']]);
    expect(first).toMatchObject({ status: 'failed' });
    read.mockRestore();
    expect(await put(id, [[4, 'thu'], [5, 'fri']], { since: first.began })).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${THU} thu`, `${FRI} fri`, `${SAT} sat`]);
  });
  it('the last day, then a 429: it arrived, and the answer says what stayed', async () => {
    g.allStuck = true; g.why = RATE;
    expect(await put(id, [[6, 'sat 2']])).toMatchObject({ status: 'success', oldStays: [SAT] });
    expect(onOff()).toEqual(['+w4', '-w3']);
  });
  it('the put-back stops too: a create that ends in a 429 deletes nothing, and the next send leaves one of each', async () => {
    const pm = { workoutKey: 'day-4-part-2-single' };
    const once = vi.spyOn(FakeGarminClient.prototype, 'createWorkout');
    // The morning is created, and the evening gets the 429.
    once.mockImplementationOnce(async () => { garmin.account.set('am', { date: '', name: 'am 2', target: null }); return 'am'; }).mockRejectedValueOnce(new Error(RATE));
    expect(await put(id, [[4, 'am 2'], [4, 'pm 2', pm]])).toMatchObject({ status: 'failed' });
    expect(calls.filter((c) => c.startsWith('-'))).toEqual([]);
    expect(onAccount()).toContain(`${THU} am 2`);
    once.mockRestore();
    await put(id, [[4, 'am 2'], [4, 'pm 2', pm]]);
    expect(onAccount()).toEqual([`${THU} am 2`, `${THU} pm 2`, `${FRI} fri`, `${SAT} sat`]);
  });
  it('two days that change places are finished together', async () => {
    const swap: Day[] = [[4, 'fri, on thu', { workoutKey: 'day-5-part-1-single' }], [5, 'thu, on fri', { workoutKey: 'day-4-part-1-single' }]];
    g.refuse = 'thu, on fri';
    expect(await put(id, swap)).toMatchObject({ status: 'failed' });
    expect(onAccount()).toEqual([`${THU} thu`, `${FRI} fri`, `${SAT} sat`]);
    g.refuse = '';
    expect(await put(id, swap)).toMatchObject({ status: 'success' });
    expect(onAccount()).toEqual([`${THU} fri, on thu`, `${FRI} thu, on fri`, `${SAT} sat`]);
  });
  it('a day that can\'t be read back is put back, and nothing earlier is deleted', async () => {
    vi.spyOn(FakeGarminClient.prototype, 'verifyWorkoutOnAccount').mockRejectedValue(new Error('not on account'));
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'failed' });
    expect([onOff(), onAccount()]).toEqual([['+w4', '-w4'], [`${THU} thu`, `${FRI} fri`, `${SAT} sat`]]);
  });
  it('failed deletes never add up: at most two of a session, however many times it is changed and sent', async () => {
    g.allStuck = true;
    await put(id, [[4, 'v2']]);
    for (const v of ['v3', 'v4', 'v5']) expect(await put(id, [[4, v]])).toMatchObject({ status: 'failed' });
    expect(onAccount().filter((x) => x.startsWith(THU))).toEqual([`${THU} thu`, `${THU} v2`]);
    g.allStuck = false;
    await put(id, [[4, 'v5']]);
    expect(onAccount().filter((x) => x.startsWith(THU))).toEqual([`${THU} v5`]);
  });
});

describe('a one-day session with a leftover', () => {
  it('never a third one, and the leftover (its row says failed) counts as standing when a send is put back', async () => {
    await session('one');
    g.allStuck = true;
    await session('two');
    expect((await session('three')).failed).toEqual(['a']);
    expect(onAccount()).toEqual([`${THU} one`, `${THU} two`]);
    // Only the leftover is on the day, and what is sent can't be read back: the day is as it was.
    g.allStuck = false;
    garmin.account.delete('w2');
    w.tables.workout_deliveries.splice(0, rows().length, ...rows().filter((r) => r.garmin_workout_id === 'w1'));
    vi.spyOn(FakeGarminClient.prototype, 'verifyWorkoutOnAccount').mockRejectedValue(new Error('not on account'));
    await session('three');
    expect(onAccount()).toEqual([`${THU} one`]);
  });
});

describe('a personal workout in the place of the club\'s', () => {
  let own: string;
  beforeEach(async () => { await put(w.plan(null, [4], 'club'), [[4, 'club']]); w.tables.athletes[0].is_academy = true; own = w.plan('a', [4], 'own'); });
  it('it is there before the club\'s goes, and one that is not created leaves the club\'s', async () => {
    g.refuse = 'own';
    expect(await put(own, [[4, 'own']])).toMatchObject({ status: 'failed' });
    expect([onOff(), onAccount(), onRecord()]).toEqual([[], [`${THU} club`], ['w1 success']]);
    g.refuse = '';
    expect(await put(own, [[4, 'own']])).toMatchObject({ status: 'success' });
    expect([onOff(), onAccount(), rows().length]).toEqual([['+w2', '-w1'], [`${THU} own`], 1]);
  });
  it('the club\'s can\'t be taken off: both, and said; off: the club\'s goes first, as always', async () => {
    g.stuck = ['w1'];
    expect(await put(own, [[4, 'own']])).toMatchObject({ status: 'success', oldStays: [THU] });
    g.stuck = []; turn(false);
    await put(own, [[4, 'own 2']]);
    expect(onOff()).toEqual(['-w1', '-w2', '+w3']);
  });
  it('a rest day of their own takes it off, as always', async () => {
    await put(own, [[4, 'rest', { steps: [] }]]);
    expect(onAccount()).toEqual([]);
  });
});

it('tried again: what can\'t be taken off asks for another try, also with no other switch; "connect Garmin again" does not', async () => {
  const id = w.plan(null, [4], 'club');
  await put(id, [[4, 'thu']]);
  g.allStuck = true;
  expect(await put(id, [[4, 'thu 2']], { neverBeside: true })).toMatchObject({ status: 'failed', again: true });
  expect((await put(id, [[4, 'thu 2']])).again).toBeUndefined();
  g.why = 'ERROR: (401), Unauthorized, {}';
  expect((await put(id, [[4, 'thu 3']], { neverBeside: true })).again).toBeUndefined();
  g.allStuck = false;
  await put(id, [[4, 'thu 3']], { neverBeside: true });
  expect(onAccount()).toEqual([`${THU} thu 3`]);
  // Nothing is left to do: the try after that creates nothing and deletes nothing.
  await put(id, [[4, 'thu 3']], { neverBeside: true, since: String(rows()[0].created_at) });
  expect(onOff()).toEqual([]);
});

it('the switch that does not answer within two seconds is off', async () => {
  const { newBeforeOld } = await import('@/lib/watch/new-first');
  const slow = { from: () => new Promise(() => {}) };
  const chain: Record<string, unknown> = { then: () => {} };
  for (const m of ['select', 'in', 'eq', 'limit', 'maybeSingle']) chain[m] = () => chain;
  slow.from = () => chain as never;
  expect(await onMovedClock(() => newBeforeOld(slow as never, 'a'))).toEqual({ value: false, ms: 2000 });
});

// "timeout" is also what a slow database says. Only Garmin's own errors mean that Garmin takes no more.
describe('the database is slow while Garmin answers', () => {
  const SLOW = 'canceling statement due to statement timeout';
  let id: string;
  /** What the database refuses: the row of a workout that was created, or the "arrived" on it. */
  const refuse = (what: 'insert' | 'promote') => {
    const from = w.client.from.bind(w.client);
    vi.spyOn(w.client, 'from').mockImplementation(((table: string) => {
      const q = from(table);
      if (table !== 'workout_deliveries') return q;
      const error = { data: null, error: { message: SLOW } };
      const insert = q.insert.bind(q), update = q.update.bind(q);
      if (what === 'insert') q.insert = ((x: { garmin_workout_id?: string }) => (x.garmin_workout_id ? { select: () => ({ single: async () => error }) } : insert(x))) as never;
      else q.update = ((x: { status?: string }) => (x.status === 'success' ? { in: async () => error } : update(x))) as never;
      return q;
    }) as never);
  };
  beforeEach(async () => { id = w.plan(null, [4, 5], 'club'); await put(id, [[4, 'thu']]); });

  it('the row is not saved: the new workout, which nobody could find later, is deleted, and the day is as it was', async () => {
    refuse('insert');
    expect(await put(id, [[4, 'thu 2'], [5, 'fri']])).toMatchObject({ status: 'failed', error: expect.stringContaining(SLOW) });
    expect([onOff(), onAccount(), onRecord()]).toEqual([['+w2', '-w2'], [`${THU} thu`], ['w1 success']]);
    // Also where the day had nothing.
    expect(await put(id, [[5, 'fri']])).toMatchObject({ status: 'failed' });
    expect([onOff(), onAccount()]).toEqual([['+w3', '-w3'], [`${THU} thu`]]);
  });
  it('and Garmin wants no more calls: it is asked once all the same, and nothing else is', async () => {
    await put(id, [[4, 'am', { workoutKey: 'day-4-part-2-single' }], [4, 'thu']]);
    g.allStuck = true; g.why = 'ERROR: (429), Too Many Requests, {}';
    refuse('insert');
    expect(await put(id, [[4, 'thu 2'], [5, 'fri']])).toMatchObject({ status: 'failed', error: expect.stringContaining(SLOW) });
    expect(onOff()).toEqual(['+w4', '-w4']);
  });
  it('"arrived" is not saved: the new one goes back off, and the earlier one stays', async () => {
    refuse('promote');
    expect(await put(id, [[4, 'thu 2']])).toMatchObject({ status: 'failed', error: expect.stringContaining(SLOW) });
    expect([onOff(), onAccount(), onRecord()]).toEqual([['+w2', '-w2'], [`${THU} thu`], ['w1 success']]);
  });
  it('a send that keeps no record, and Garmin does not give the date: the new one does not stay in the library', async () => {
    vi.spyOn(FakeGarminClient.prototype, 'scheduleWorkout').mockRejectedValueOnce(new Error('timeout of 30000ms exceeded'));
    expect(await put(null as never, [[5, 'fri']])).toMatchObject({ status: 'failed' });
    expect([onOff(), onAccount()]).toEqual([['+w2', '-w2'], [`${THU} thu`]]);
  });
});
