// `pack_send_record`: a library workout sent to a pack leaves a record on Garmin, and the same workout sent again to the same
// day takes the place of its first copy. Everything else of the day stays. On an Apple Watch the rows are the workouts, so
// there a pack send and "אימון ליום אחד" stay beside each other with no switch. The real route and senders; Garmin is in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }) }));
const apple = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => apple.on }));

const { POST } = await import('@/app/api/garmin/push-workouts/route');
const { markPackSend } = await import('@/lib/garmin/pack-send');
const { packSendKey } = await import('@/lib/watch/pack-row');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { startDaySessionSend, removeFromOneWatch, watchHolders } = await import('@/lib/day-session/watch');
const { enqueueAppleWeek } = await import('@/lib/watch/providers/apple');

const THU = dateOf(4), FRI = dateOf(5);
const later = () => vi.setSystemTime(Date.now() + 60_000);
const rows = () => w.tables.workout_deliveries.filter((r) => r.athlete_id === 'a');
const keys = () => rows().map((r) => `${r.workout_key} ${r.status}`).sort();
const turn = (on: boolean) => { w.tables.feature_enablements = on ? [{ feature: 'pack_send_record', scope_type: 'club', scope_id: '*', enabled: true }] : []; };
/** What POST /api/coach/packs/overview hands to the push route (watchDoor.test.ts checks that it does). */
const send = async (lib: string, name: string, dow = 4, more: object = {}) => {
  later();
  const { workoutKey: _none, ...workout } = w.workout(dow, name);
  const body = { workouts: [{ ...workout, ...more }], athleteIds: ['a'], weekStartDate: WEEK };
  const res = await POST(markPackSend(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify(body) }), packSendKey(lib, dateOf(dow))) as never);
  const answer = await res.json();
  return answer.results?.[0] ?? { refused: res.status, code: answer.code };
};
const session = async (name: string) => { later(); await (await startDaySessionSend({ date: THU, title: name, steps: w.workout(4, name).steps } as never, ['a'], null)).work; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  apple.on = false;
  w = watchWorld(); w.runner('a'); turn(true);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Garmin', () => {
  it('off: no record, and a second send goes beside the first, as before', async () => {
    turn(false);
    await send('one', 'tempo'); await send('one', 'tempo');
    expect([onAccount(), rows()]).toEqual([[`${THU} tempo`, `${THU} tempo`], []]);
  });
  it('the same workout again: one on the watch, one record; edited in the library, the new version', async () => {
    expect(await send('one', 'tempo')).toMatchObject({ status: 'success' });
    expect(keys()).toEqual([`pack:one:${THU} success`]);
    expect(await send('one', 'tempo')).toMatchObject({ status: 'success' });
    expect(await send('one', 'tempo, longer')).toMatchObject({ status: 'success' });
    expect([onAccount(), keys()]).toEqual([[`${THU} tempo, longer`], [`pack:one:${THU} success`]]);
  });
  it('the switch changes the record alone: the note of the library workout goes to the watch with neither', async () => {
    const create = vi.spyOn(FakeGarminClient.prototype, 'createWorkout');
    for (const on of [false, true]) { turn(on); await send('one', 'tempo', 4, { description: 'for the coach' }); }
    expect(create.mock.calls.map(([x]) => x.description)).toEqual(Array(2).fill('Added by Madregot app'));
  });
  it('another library workout, or the same one on another day, goes beside', async () => {
    await send('one', 'tempo'); await send('two', 'hills'); await send('one', 'tempo', 5);
    expect(onAccount()).toEqual([`${THU} hills`, `${THU} tempo`, `${FRI} tempo`]);
  });
  it('the new one is not created: the first stays, on the watch and in the record', async () => {
    await send('one', 'tempo');
    garmin.fail = 'ERROR: (503), Service Unavailable, {}';
    expect(await send('one', 'tempo')).toMatchObject({ status: 'failed' });
    expect([onAccount(), keys()]).toEqual([[`${THU} tempo`], [`pack:one:${THU} success`]]);
  });
  it('the first can\'t be taken off: both stay, both are on record, and the next send leaves one', async () => {
    await send('one', 'tempo');
    const stuck = vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockRejectedValue(new Error('500'));
    expect(await send('one', 'tempo')).toMatchObject({ status: 'success', oldStays: [THU] });
    expect(keys()).toHaveLength(2);
    stuck.mockRestore();
    await send('one', 'tempo');
    expect([onAccount(), keys()]).toEqual([[`${THU} tempo`], [`pack:one:${THU} success`]]);
  });
  it('already run off the watch: it is not deleted, and not sent again', async () => {
    await send('one', 'tempo', 3); // today
    w.tables.athlete_activities.push({ id: 'run', athlete_id: 'a', garmin_workout_id: rows()[0].garmin_workout_id, start_time: `${dateOf(3)}T06:00:00Z` });
    expect(await send('one', 'tempo', 3)).toMatchObject({ refused: 409 });
    expect([onAccount(), garmin.creates]).toEqual([[`${dateOf(3)} tempo`], 1]);
  });
  it('the club\'s workout and a one-day session of the day stay, whichever goes first', async () => {
    const club = w.plan(null, [4], 'club');
    const week = () => { later(); return pushWeekToAthlete({ supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: [w.workout(4, 'club')] as never, weekStartDate: WEEK, planId: club, paceTarget: false, notify: false, cleanDayOnce: true }); };
    await week(); await session('one day'); await send('one', 'tempo'); await week(); await session('one day'); await send('one', 'tempo');
    expect(onAccount()).toEqual([`${THU} club`, `${THU} one day`, `${THU} tempo`].sort());
  });
  it('a trainee\'s personal workout takes the club\'s and the one-day session off, never the pack\'s', async () => {
    w.tables.athletes[0].is_academy = true;
    await session('one day'); await send('one', 'tempo');
    const own = w.plan('a', [4], 'own'); later();
    await pushWeekToAthlete({ supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: [w.workout(4, 'own')] as never, weekStartDate: WEEK, planId: own, paceTarget: false, notify: false, cleanDayOnce: true });
    expect(onAccount()).toEqual([`${THU} own`, `${THU} tempo`]);
  });
  it('taking the one-day session off leaves the pack\'s', async () => {
    await session('one day'); await send('one', 'tempo');
    expect(await removeFromOneWatch(THU, 'a')).toMatchObject({ status: 'removed' });
    expect([onAccount(), keys()]).toEqual([[`${THU} tempo`], [`pack:one:${THU} success`]]);
  });
});

describe('Apple, with no switch', () => {
  const queue = (name: string, lib?: string) => { later(); return enqueueAppleWeek({ supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: [w.workout(4, name)] as never, weekStartDate: WEEK, planId: null, paceTarget: false, ...(lib ? { deliveryKey: packSendKey(lib, THU) } : {}) }); };
  const live = () => rows().filter((r) => !r.superseded_at).map((r) => r.workout_key).sort();
  const DAY = 'day-4-part-1-single', ONE = `pack:one:${THU}:${DAY}`, TWO = `pack:two:${THU}:${DAY}`;
  beforeEach(() => { apple.on = true; turn(false); });

  it('a pack send and a one-day session stay beside each other, whichever goes first', async () => {
    expect(await queue('one day')).toMatchObject({ inserted: 1, superseded: 0 });
    expect(await queue('tempo', 'one')).toMatchObject({ inserted: 1, superseded: 0 });
    expect(await queue('one day, changed')).toMatchObject({ inserted: 1, superseded: 1 });
    expect(live()).toEqual([DAY, ONE]);
  });
  it('the same library workout again is kept as it is, a changed one is replaced, another one goes beside', async () => {
    await queue('tempo', 'one');
    expect(await queue('tempo', 'one')).toMatchObject({ inserted: 0, kept: 1, superseded: 0 });
    expect(await queue('tempo, longer', 'one')).toMatchObject({ inserted: 1, superseded: 1 });
    expect(await queue('hills', 'two')).toMatchObject({ inserted: 1, superseded: 0 });
    expect(live()).toEqual([ONE, TWO]);
  });
  it('the one-day screen: whoever has only the pack\'s does not have the session, and taking the session off leaves the pack\'s', async () => {
    await queue('tempo', 'one');
    expect(await watchHolders(THU)).toEqual([]);
    await queue('one day');
    expect(await watchHolders(THU)).toMatchObject([{ athleteId: 'a', apple: true }]);
    expect(await removeFromOneWatch(THU, 'a')).toMatchObject({ status: 'removed' });
    expect(live()).toEqual([ONE]);
  });
  it('moved from Apple to Garmin, the session only on the Garmin: taking it off leaves the pack\'s row', async () => {
    await queue('tempo', 'one');
    await session('one day');
    expect(await watchHolders(THU)).toMatchObject([{ athleteId: 'a', apple: false }]);
    expect(await removeFromOneWatch(THU, 'a')).toMatchObject({ status: 'removed' });
    expect([onAccount(), live()]).toEqual([[], [ONE]]);
  });
  it('the push route gives an Apple runner the pack\'s key', async () => {
    w.tables.athletes[0].garmin_auth = null;
    (w.tables as Record<string, unknown[]>).athlete_devices = [];
    const from = w.client.from;
    w.client.from = (t: string) => { if (t !== 'athlete_devices') return from(t); const q: Record<string, unknown> = {}; for (const m of ['select', 'in', 'is', 'eq']) q[m] = () => q; q.then = (ok: (x: unknown) => unknown) => Promise.resolve({ data: [{ athlete_id: 'a' }], error: null }).then(ok); return q; };
    expect(await send('one', 'tempo')).toMatchObject({ status: 'success' });
    expect(live()).toEqual([ONE]);
  });
});
