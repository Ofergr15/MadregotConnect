// "What should be on this runner's watch and is not" reads the runner's OWN week: the 20:00
// reminder, the feed's card and the send after a reconnect. A trainee's failed workout counts,
// and nobody in the academy only is told about the club's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ notified: [] as string[], youth: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (o: { athleteId: string }) => { h.notified.push(o.athleteId); }), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(h.youth), failed: false }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { missingForAthletes } = await import('@/lib/watch/missing');
const { sendEveningWatchReminders } = await import('@/lib/watch/evening-reminder');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');

const today = dateOf(3);
const missing = async (id: string) => (await missingForAthletes([w.tables.athletes.find((a) => a.id === id)! as never], WEEK, today, w.client as never)).get(id)!;
const FAILED = { status: 'failed', garmin_workout_id: null, error_message: '401 Unauthorized' };
/** The club's week, sent: somebody else has it. */
const clubSent = () => { const id = w.plan(null, [3, 4, 5], 'מועדון'); w.runner('other'); w.delivery('other', id, 4); return id; };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); h.notified = []; h.youth = []; });
afterEach(() => vi.useRealTimers());

describe('an academy-only trainee', () => {
  const trainee = (o = {}) => w.runner('t', { is_academy: true, group_id: null, ...o });

  it("whose own week did not reach the watch: their days are missing, and a reconnect sends them", async () => {
    clubSent();
    const own = w.plan(trainee(), [1, 4, 6], 'אישי');
    w.delivery('t', own, 0, { ...FAILED, workout_key: null });
    expect(await missing('t')).toMatchObject({ expected: [dateOf(4), dateOf(6)], missing: [dateOf(4), dateOf(6)], reason: 'failed', fixable: true });
    expect(await sendWaitingAfterReconnect('t')).toBe(2);
    // A send of a whole week still takes the days that passed too, as before (the trial leaves them out).
    expect(onAccount()).toEqual(expect.arrayContaining([`${dateOf(4)} אישי`, `${dateOf(6)} אישי`]));
  });

  it("with nothing tomorrow is not reminded in the evening of the club's workout", async () => {
    clubSent();
    w.plan(trainee({ garmin_auth: null }), [6], 'אישי');
    w.runner('member', { garmin_auth: null });
    expect(await sendEveningWatchReminders(w.client as never, NOW)).toBe(1);
    expect(h.notified).toEqual(['member']);
  });

  it('with no week of their own is missing nothing, and nor is a youth', async () => {
    const club = clubSent();
    w.delivery(trainee(), club, 4, FAILED);
    w.runner('y'); h.youth = ['y'];
    for (const id of ['t', 'y']) expect(await missing(id)).toMatchObject({ expected: [], missing: [] });
  });

  it("whose own workout is tomorrow and is not on the watch is reminded", async () => {
    w.plan(trainee({ garmin_auth: null }), [4], 'אישי');
    await sendEveningWatchReminders(w.client as never, NOW);
    expect(h.notified).toEqual(['t']);
  });

  it('days the coach saved and did not send are not "missing" while the watch is connected, and go on a reconnect', async () => {
    const own = w.plan(trainee(), [4, 6], 'אישי', { status: 'partial' });
    w.delivery('t', own, 4);
    expect((await missing('t')).missing).toEqual([]);
    expect(await sendWaitingAfterReconnect('t')).toBe(1);
  });
});

describe('a trainee who also has a club pack', () => {
  it("their own week's days, not the club's; the club's copy on the watch does not stand for theirs", async () => {
    const club = clubSent();
    w.plan(w.runner('t', { is_academy: true }), [4], 'אישי');
    w.delivery('t', club, 4);
    expect(await missing('t')).toMatchObject({ expected: [dateOf(4)], missing: [dateOf(4)] });
  });

  it("the evening reminder looks at their own week: the club's workout tomorrow is not theirs", async () => {
    clubSent();
    w.plan(w.runner('rest', { is_academy: true, garmin_auth: null }), [6], 'אישי');
    w.plan(w.runner('runs', { is_academy: true, garmin_auth: null }), [4], 'אישי');
    await sendEveningWatchReminders(w.client as never, NOW);
    expect(h.notified).toEqual(['runs']);
  });

  it("a one-day club session on a day of their own week: a reconnect sends their workout", async () => {
    clubSent();
    w.plan(w.runner('t', { is_academy: true }), [4], 'אישי');
    w.delivery('t', null, 4, { ...FAILED, workout_key: `day:${dateOf(4)}` });
    w.tables.day_sessions.push({ session_date: dateOf(4), published_at: '2026-12-20T00:00:00Z' });
    expect(await sendWaitingAfterReconnect('t')).toBe(1);
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${dateOf(4)} קודם`]); // 'קודם' is the other runner's
  });

  it("could not read whether their week was given: nothing is claimed, not even the club's", async () => {
    clubSent();
    w.plan(w.runner('t', { is_academy: true }), [4], 'אישי', { status: 'draft' });
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => { if (t === 'weekly_plan_versions') throw new Error('down'); return from(t); }) as never;
    expect(await missing('t')).toMatchObject({ expected: [], missing: [] });
  });
});

describe('two workouts on one day, and only one arrived', () => {
  const EVENING = 'day-4-part-2-evening';
  const twoOnThursday = (who: string | null) => {
    const id = w.plan(who, [4, 5], 'יום');
    const blob = w.tables.weekly_plans.find((p) => p.id === id)!.parsed_workouts as { workouts: unknown[] };
    blob.workouts.push({ ...w.workout(4, 'ערב'), workoutKey: EVENING });
    w.runner('other');
    for (const d of [4, 5]) w.delivery('other', id, d);
    return id;
  };

  it('the day is missing when the other one failed, and is whole once both are there', async () => {
    const club = twoOnThursday(null);
    w.runner('m');
    for (const d of [4, 5]) w.delivery('m', club, d);
    expect((await missing('m')).missing).toEqual([]); // nothing says the evening one was ever due
    const failed = w.delivery('m', club, 4, { ...FAILED, workout_key: EVENING });
    expect(await missing('m')).toMatchObject({ missing: [dateOf(4)], reason: 'failed' });
    Object.assign(w.tables.workout_deliveries.find((r) => r.id === failed)!, { status: 'success' });
    expect((await missing('m')).missing).toEqual([]);
  });

  it('a watch that was off when the second one was sent: a reminder, and a reconnect sends the day', async () => {
    const own = twoOnThursday(w.runner('t', { is_academy: true, garmin_auth: null }));
    for (const d of [4, 5]) w.delivery('t', own, d);
    await sendEveningWatchReminders(w.client as never, NOW);
    expect(h.notified).toEqual(['t']);
    w.tables.athletes.find((a) => a.id === 't')!.garmin_auth = { t: 1 };
    expect(await sendWaitingAfterReconnect('t')).toBe(1);
    expect(onAccount().filter((x) => x.startsWith(dateOf(4)) && !x.endsWith('קודם'))).toEqual([`${dateOf(4)} יום`, `${dateOf(4)} ערב`]);
  });

  it.each([['connected', { t: 1 }], ['not connected', null]])('one of the two was put on another day for the runner and is there: nothing is missing (%s)', async (_n, garmin_auth) => {
    const club = twoOnThursday(null);
    w.runner('m', { garmin_auth });
    for (const d of [4, 5]) w.delivery('m', club, d);
    w.delivery('m', club, 5, { workout_key: EVENING });
    expect((await missing('m')).missing).toEqual([]);
  });

  it('a failed second try of the workout that is there is not a missing one', async () => {
    const club = twoOnThursday(null);
    w.runner('m');
    for (const d of [4, 5]) w.delivery('m', club, d);
    w.delivery('m', club, 4, FAILED);
    expect((await missing('m')).missing).toEqual([]);
  });

  it('a workout that failed and is no longer in the plan holds nothing back', async () => {
    const club = twoOnThursday(null);
    w.runner('m');
    for (const d of [4, 5]) w.delivery('m', club, d);
    w.delivery('m', club, 4, { workout_key: EVENING });
    w.delivery('m', club, 4, { ...FAILED, workout_key: 'day-4-part-3-gone' });
    expect((await missing('m')).missing).toEqual([]);
  });
});

describe("a club runner's week", () => {
  it("is the club's, once it went out; a week taken back is not expected", async () => {
    const club = clubSent();
    w.runner('m');
    expect((await missing('m')).missing).toEqual([dateOf(3), dateOf(4), dateOf(5)]);
    w.tables.weekly_plans.find((p) => p.id === club)!.status = 'draft';
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: club, state: 'unpublished', week_start: WEEK, athlete_id: null, published_at: '2026-12-19T00:00:00Z', source: { takenBackAt: '2026-12-23T09:00:00Z' } });
    expect((await missing('m')).missing).toEqual([]);
  });

  it('with a week written by hand: its days, delivered by either', async () => {
    const club = clubSent();
    w.plan(w.runner('m'), [4, 5, 6], 'ביד', { status: 'draft' }, { manual: true });
    w.delivery('m', club, 4);
    expect((await missing('m')).missing).toEqual([dateOf(5), dateOf(6)]);
  });
});

// "Tomorrow's workout is not on your watch yet" went every evening to people who never had Garmin.
describe('the evening reminder is not for somebody who never had Garmin', () => {
  const remind = async () => { await sendEveningWatchReminders(w.client as never, NOW); return h.notified; };
  const never = { garmin_auth: null, garmin_authed_at: null };

  it('never connected: not told, about the club\'s week or their own', async () => {
    clubSent();
    w.runner('never', never);
    w.plan(w.runner('t', { is_academy: true, ...never }), [4], 'אישי');
    expect(await remind()).toEqual([]);
  });

  it('whoever had it once is: by either stamp, or by a workout that reached their Garmin', async () => {
    const club = clubSent();
    w.runner('authed', { garmin_auth: null });
    w.runner('connected', { ...never, garmin_connected_at: '2026-10-01T08:00:00Z' });
    w.delivery(w.runner('older', never), club, 1);
    w.delivery(w.runner('notYet', never), club, 1, FAILED);
    expect(await remind()).toEqual(['authed', 'connected', 'older']);
  });

  it('an expired link is reminded as before, whatever the stamps say', async () => {
    const club = clubSent();
    w.delivery(w.runner('expired', { garmin_authed_at: null }), club, 4, FAILED);
    expect(await remind()).toEqual(['expired']);
  });

  it('it could not be read: the evening is not taken and nobody is told; the next run tells them once', async () => {
    clubSent();
    w.runner('authed', { garmin_auth: null });
    const from = w.client.from, claim = vi.fn(async () => true);
    w.client.from = ((t: string) => { const q = from.call(w.client, t); const select = q.select.bind(q); q.select = ((c: string, ...r: unknown[]) => select(/garmin_authed_at/.test(c) ? 'not_there' : c, ...(r as []))) as never; return q; }) as never;
    await expect(sendEveningWatchReminders(w.client as never, NOW, claim)).rejects.toThrow();
    expect([claim.mock.calls.length, h.notified]).toEqual([0, []]);
    w.client.from = from;
    expect(await remind()).toEqual(['authed']);
  });
});
