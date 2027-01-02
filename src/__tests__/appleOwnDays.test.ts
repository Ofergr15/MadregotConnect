/**
 * The iPhone's queue leaves the runner's own days alone when the club's week is sent, as Garmin does: their coach's workout
 * already sent, and a rest day of their own week. GOLDEN: what a Garmin send asks, writes and answers, made by this very file
 * on 8ae6ad028, before the rule was shared.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => false }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));

const devices = vi.hoisted(() => ({ on: true }));
vi.mock('@/lib/watch/providers/apple', async (orig) => ({ ...(await orig<object>()), loadAppleAthleteIds: async (_db: unknown, ids: string[]) => new Set(devices.on ? ids : []) }));

const { deliverWeek } = await import('@/lib/watch');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { previewWatchEffect } = await import('@/lib/groups/pack-move');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { pendingWorkouts, ackDeliveries } = await import('@/lib/watch/pending');
const { keptOwnDay } = await import('@/lib/day-session/own-day');

type W = ReturnType<ReturnType<typeof watchWorld>['workout']>;
let n = 0, me = '', club = '';
const send = (provider: 'apple' | 'garmin', planId: string | null, workouts: W[], o: object = {}) => {
  const input = { supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: workouts as never, weekStartDate: WEEK, planId, paceTarget: false, notify: false, ...o };
  return provider === 'apple' ? deliverWeek('apple', input) : pushWeekToAthlete(input);
};
const days = (list: number[], name = 'club') => list.map((d) => w.workout(d, name));
const two = (d: number, name: string) => [1, 2].map((p) => ({ ...w.workout(d, `${name} ${p}`), workoutKey: `day-${d}-part-${p}-${p === 1 ? 'morning' : 'evening'}` }));
/** What the phone would be given, "2026-12-24 name". */
const queue = () => w.tables.workout_deliveries.filter((r) => r.provider === 'apple' && r.status === 'pending' && !r.superseded_at)
  .map((r) => `${r.workout_date} ${(r.workout_data as { name?: string; displayName?: string }).displayName ?? (r.workout_data as { name?: string }).name}`).sort();
const dates = () => queue().map((x) => x.slice(0, 10));
const failing = (table: string) => { const from = w.client.from.bind(w.client); w.client.from = ((t: string) => { if (t === table) throw new Error('down'); return from(t); }) as never; };

/** `times`: how many of the next changes of delivery rows are refused. */
const refuse = (times: number) => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t), update = q.update.bind(q);
    q.update = (patch: object) => (t === 'workout_deliveries' && times-- > 0 ? from('no_such_table').update(patch) : update(patch));
    return q;
  }) as never;
};
/** A race staff wrote for them: a row of its own that holds the club's week, with one day marked theirs. */
const race = (d: number) => w.plan(me, [], 'race', { created_at: '2026-12-18T00:00:00Z', parsed_workouts: { manual: true, personalDays: [d], workouts: [...days([3], 'club'), w.workout(d, 'race')] } });
const live = (d: number) => w.tables.workout_deliveries.filter((r) => r.workout_date === dateOf(d) && !r.superseded_at).map((r) => r.plan_id);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); // Wednesday = 3
  w = watchWorld(); me = `r${++n}`;
  w.runner(me, { garmin_auth: null, is_academy: true });
  club = w.plan(null, [3, 4, 5], 'club');
});
afterEach(() => vi.useRealTimers());

// 28.12: each push also reads whether the runner is on an easy week (lib/watch/easy-hold.ts), and once a minute whether anybody uses it; nothing else changed.
// First in the file: the list of youths is kept for a minute, and a test before this one would read it in its place.
const GOLDEN = '2c698cdaf1fca3b0';
it('Garmin: the same questions, the same rows, the same answers as before', async () => {
  me = 'g';
  Object.assign(w.tables.athletes[0], { id: me, name: me, garmin_auth: { t: 1 } });
  const own = w.plan(me, [4], 'own');
  const names = new Map([[own, 'OWN'], [club, 'CLUB']]);
  w.log.length = 0;
  const out: unknown[] = [];
  const step = async (r: Promise<unknown>) => { out.push(await r, onAccount()); };
  await step(send('garmin', club, days([3, 4, 5]), { cleanDayOnce: true }));
  await step(send('garmin', own, two(4, 'own'), { cleanDayOnce: true }));
  await step(send('garmin', club, days([3, 4, 5]), { cleanDayOnce: true }));
  await step(send('garmin', null, days([4, 5], 'one day'), { cleanDayOnce: true, deliveryKey: 'day' }));
  // A replaced row of the iPhone's still holds the day for a Garmin send, as it did.
  w.tables.workout_deliveries.filter((r) => r.plan_id === own).forEach((r) => { r.superseded_at = 'x'; });
  await step(send('garmin', club, days([4]), { cleanDayOnce: true }));
  const rows = w.tables.workout_deliveries.map((r) => [r.workout_date, r.workout_key, r.status, names.get(r.plan_id as string) ?? null, r.garmin_workout_id]);
  failing('weekly_plans');
  await step(send('garmin', club, days([3]), { cleanDayOnce: true }));
  let made = JSON.stringify({ out, rows, log: w.log });
  // Ids are made as the file runs: each is its place.
  const ids = [...new Set(made.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [])];
  ids.forEach((id, i) => { made = made.replaceAll(id, `id${i}`); });
  expect(onAccount().filter((x) => x.startsWith(dateOf(4)))).toHaveLength(2);
  const sha = createHash('sha256').update(made).digest('hex').slice(0, 16);
  if (process.env.PRINT_GOLDEN) console.log('MADE', sha, made.length);
  expect(sha).toBe(GOLDEN);
});

// 2.1: only the mark of the words (lib/garmin/watch-text) went from 3 to 4.
const GOLDEN_RACE = '02fae9662e952ec9';
it('Garmin: a race and the week beside it, and who keeps a day, are as before', async () => {
  me = 'h';
  Object.assign(w.tables.athletes[0], { id: me, name: me, garmin_auth: { t: 1 } });
  w.plan(me, [4, 5], 'own'); race(5);
  w.log.length = 0;
  const out: unknown[] = [];
  const step = async (r: Promise<unknown>) => { out.push(await r, onAccount()); };
  const club4 = () => send('garmin', club, days([4]), { cleanDayOnce: true });
  await step(club4());
  await step(pushOwnWeek(me, WEEK));
  await step(pushOwnWeek(me, WEEK));
  await step(club4());
  await step(keptOwnDay(w.client as never, [{ id: me, name: me, garmin_auth: { t: 1 } }], dateOf(4)));
  let made = JSON.stringify({ out, rows: w.tables.workout_deliveries, log: w.log });
  [...new Set(made.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [])].forEach((id, k) => { made = made.replaceAll(id, `id${k}`); });
  expect(onAccount()).toEqual([`${dateOf(4)} own`, `${dateOf(5)} race`]);
  const sha = createHash('sha256').update(made).digest('hex').slice(0, 16);
  if (process.env.PRINT_GOLDEN) console.log('RACE', sha, made.length);
  expect(sha).toBe(GOLDEN_RACE);
});

describe('the iPhone\'s queue', () => {
  it('the club\'s week goes to the days that are not the runner\'s own', async () => {
    const own = w.plan(me, [4], 'own');
    expect(await send('apple', own, days([4], 'own'))).toEqual({ athleteId: me, athleteName: me, provider: 'apple', status: 'success', queued: true });
    const before = queue();
    expect(await send('apple', club, days([3, 4, 5]))).toMatchObject({ status: 'success', queued: true, sentDates: [dateOf(3), dateOf(5)] });
    expect(dates()).toEqual([dateOf(3), dateOf(4), dateOf(5)]);
    expect(queue()).toEqual(expect.arrayContaining(before));
    expect(w.tables.workout_deliveries.filter((r) => r.workout_date === dateOf(4)).map((r) => r.plan_id)).toEqual([own]);
  });

  it('a rest day of their own week, sent or not, is theirs too', async () => {
    w.plan(me, [], 'own', { parsed_workouts: { workouts: [{ ...w.workout(4, 'rest'), steps: [] }] } });
    await send('apple', club, days([3, 4, 5]));
    expect(dates()).toEqual([dateOf(3), dateOf(5)]);
  });

  it('every day is theirs: success with nothing new, and nothing is written', async () => {
    const own = w.plan(me, [4, 5], 'own');
    await send('apple', own, days([4, 5], 'own'));
    const rows = structuredClone(w.tables.workout_deliveries);
    expect(await send('apple', club, days([4, 5]))).toEqual({ athleteId: me, athleteName: me, provider: 'apple', status: 'success', workoutIds: [], sentDates: [] });
    expect(w.tables.workout_deliveries).toEqual(rows);
  });

  it('a session with no plan leaves their day alone as well', async () => {
    const own = w.plan(me, [4], 'own');
    await send('apple', own, days([4], 'own'));
    await send('apple', null, days([4], 'one day'));
    expect(w.tables.workout_deliveries.map((r) => r.plan_id)).toEqual([own]);
  });

  it('two workouts of one day of their own both stay, and a second send of them changes nothing', async () => {
    const own = w.plan(me, [4], 'own');
    await send('apple', own, two(4, 'own'));
    await send('apple', club, days([4, 5]));
    await send('apple', own, two(4, 'own'));
    expect(dates()).toEqual([dateOf(4), dateOf(4), dateOf(5)]);
    expect(w.tables.workout_deliveries.filter((r) => r.superseded_at)).toEqual([]);
  });

  it('two workouts of the club\'s day both go, or neither', async () => {
    const own = w.plan(me, [4], 'own');
    await send('apple', own, days([4], 'own'));
    await send('apple', club, [...two(4, 'club'), ...two(5, 'club')]);
    expect(dates()).toEqual([dateOf(4), dateOf(5), dateOf(5)]);
  });

  it('a day their own workout has left is the club\'s again', async () => {
    const own = w.plan(me, [4], 'own');
    await send('apple', own, days([4], 'own'));
    w.tables.workout_deliveries[0].superseded_at = NOW.toISOString();
    await send('apple', club, days([4]));
    expect(w.tables.workout_deliveries.filter((r) => !r.superseded_at).map((r) => r.plan_id)).toEqual([club]);
  });

  it('who left the academy is back on the club\'s week', async () => {
    const own = w.plan(me, [4], 'own');
    await send('apple', own, days([4], 'own'));
    w.tables.athletes[0].is_academy = false;
    await send('apple', club, days([4]));
    expect(w.tables.workout_deliveries.map((r) => r.plan_id)).toEqual([own, club]);
  });

  it('no week of their own: the whole week, and the answer of before', async () => {
    expect(await send('apple', club, days([3, 4, 5]))).toEqual({ athleteId: me, athleteName: me, provider: 'apple', status: 'success', queued: true });
    expect(dates()).toEqual([dateOf(3), dateOf(4), dateOf(5)]);
  });

  it('whose day it is was not read: nothing is queued, and it can be sent again', async () => {
    const from = w.client.from;
    failing('weekly_plans');
    expect(await send('apple', club, days([3, 4, 5]))).toMatchObject({ status: 'failed', notReadOnly: true });
    expect(queue()).toEqual([]);
    w.client.from = from;
    await send('apple', club, days([3, 4, 5]));
    expect(dates()).toEqual([dateOf(3), dateOf(4), dateOf(5)]);
  });
});

it.each([[true, 'personal_week', []], [false, 'resend', [4]]])('a move to another pack does not promise a new workout on their own day (iPhone: %s)', async (on, reason, resendDays) => {
  devices.on = on;
  const longer = { ...w.workout(4, 'club'), steps: [{ ...w.workout(4, 'club').steps[0], durationValue: 9000 }] };
  w.tables.weekly_plans[0].parsed_workouts = { group1: { workouts: days([4]) }, group2: { workouts: [longer] }, group3: { workouts: days([4]) } };
  const own = w.plan(me, [4], 'own');
  await send('apple', own, days([4], 'own'));
  w.tables.workout_deliveries[0].status = 'success';
  expect(await previewWatchEffect(w.client as never, { athleteId: me, fromGroupId: 'g1', toGroupId: 'g2', fromDate: dateOf(3) })).toMatchObject({ reason, resendDays });
  devices.on = true;
});

describe('the runner\'s own workout after the club\'s', () => {
  let own = '';
  const phone = () => pendingWorkouts(w.client as never, me, NOW);
  beforeEach(async () => { own = w.plan(me, [4], 'own'); await send('apple', club, days([3, 4, 5])); });
  const clubRow = () => w.tables.workout_deliveries.find((r) => r.plan_id === club && r.workout_date === dateOf(4))!;

  it('still queued: the club\'s goes that day only, and theirs is there', async () => {
    expect(await send('apple', own, days([4], 'own'))).toMatchObject({ status: 'success', queued: true });
    expect([live(3), live(4), live(5)]).toEqual([[club], [own], [club]]);
    // And a later club send does not bring it back.
    await send('apple', club, days([3, 4, 5]));
    expect(live(4)).toEqual([own]);
  });

  it('already on the phone: it is told to remove that one, of this runner and date, in the answer that brings the new one', async () => {
    w.runner('other', { garmin_auth: null });
    const input = { supabase: w.client as never, athlete: w.tables.athletes[1] as never, plannedWorkouts: days([4]) as never, weekStartDate: WEEK, planId: club, paceTarget: false, notify: false };
    await deliverWeek('apple', input);
    const had = await phone();
    await ackDeliveries(w.client as never, me, { scheduled: had.workouts.map((x) => x.deliveryId) });
    expect(clubRow().status).toBe('success');
    await send('apple', own, days([4], 'own'));
    const now = await phone();
    expect(now.remove).toEqual([{ deliveryId: clubRow().id, planId: clubRow().provider_plan_id, date: dateOf(4) }]);
    expect(now.workouts.filter((x) => x.date === dateOf(4)).map((x) => x.status)).toEqual(['pending']);
    expect((await pendingWorkouts(w.client as never, 'other', NOW)).remove).toEqual([]);
    await ackDeliveries(w.client as never, me, { removed: now.remove.map((x) => x.deliveryId) });
    expect((await phone()).remove).toEqual([]);
  });

  it('a one-day session goes too; a pack\'s library workout stays beside', async () => {
    await send('apple', null, days([5], 'one day'));
    await send('apple', null, days([5], 'library'), { deliveryKey: 'pack:lib:x' });
    w.tables.weekly_plans.at(-1)!.parsed_workouts = { workouts: days([5], 'own') };
    await send('apple', own, days([5], 'own'));
    expect(live(5)).toEqual([null, own]);
    expect(w.tables.workout_deliveries.find((r) => r.plan_id === null && !r.superseded_at)!.workout_key).toMatch(/^pack:/);
  });

  it('both workouts of their own day are queued in the place of both of the club\'s', async () => {
    await send('apple', club, two(4, 'club'));
    await send('apple', own, two(4, 'own'));
    expect(live(4)).toEqual([own, own]);
  });

  it('their rest day takes the club\'s off, as on Garmin', async () => {
    await send('apple', own, [{ ...w.workout(4, 'rest'), steps: [] }]);
    expect(live(4)).toEqual([]);
    expect([live(3), live(5)]).toEqual([[club], [club]]);
  });

  it('one that was already run stays', async () => {
    clubRow().device_confirmed_at = NOW.toISOString();
    await send('apple', own, days([4], 'own'));
    expect(live(4)).toEqual([club, own]);
  });

  it.each(['weekly_plans', 'workout_deliveries'])('%s not read: nothing changes', async (table) => {
    const rows = structuredClone(w.tables.workout_deliveries), from = w.client.from;
    failing(table);
    expect(await send('apple', own, days([4], 'own'))).toMatchObject({ status: 'failed', notReadOnly: true });
    w.client.from = from;
    expect(w.tables.workout_deliveries.filter((r) => r.status !== 'failed')).toEqual(rows);
  });

  it('the new one is not queued: the club\'s stays', async () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => { const q = from(t); if (t === 'workout_deliveries') q.insert = () => from('no_such_table').insert({}); return q; }) as never;
    expect(await send('apple', own, days([4], 'own'))).toMatchObject({ status: 'failed' });
    expect(live(4)).toEqual([club]);
  });

  it('the club\'s could not be taken off: the new one steps back, and the next send does it all', async () => {
    refuse(1);
    expect(await send('apple', own, days([4], 'own'))).toMatchObject({ status: 'failed' });
    expect(live(4).filter((p) => p === club)).toEqual([club]);
    expect(queue().filter((x) => x.startsWith(dateOf(4)))).toHaveLength(1);
    expect(await send('apple', own, days([4], 'own'))).toMatchObject({ status: 'success' });
    expect(queue().filter((x) => x.startsWith(dateOf(4)))).toHaveLength(1);
    expect(live(4)).toContain(own);
  });

  it('nor could the new one: both are there, never none, and the next send heals it', async () => {
    refuse(2);
    await send('apple', own, days([4], 'own'));
    expect(queue().filter((x) => x.startsWith(dateOf(4)))).toHaveLength(2);
    await send('apple', own, days([4], 'own'));
    expect(queue().filter((x) => x.startsWith(dateOf(4)))).toHaveLength(1);
  });
});

describe('the day of a race staff wrote for them', () => {
  it('their coach\'s week leaves it alone, and one made only of that day sends nothing', async () => {
    const own = w.plan(me, [4, 5], 'own'), r = race(5);
    await send('apple', r, days([5], 'race'));
    expect(await send('apple', own, days([4, 5], 'own'))).toMatchObject({ status: 'success', queued: true, sentDates: [dateOf(4)] });
    expect([live(4), live(5)]).toEqual([[own], [r]]);
    expect(await send('apple', own, days([5], 'own'))).toEqual({ athleteId: me, athleteName: me, provider: 'apple', status: 'success', workoutIds: [], nothingSent: true });
  });

  it('the race after the week takes the ordinary workout off its day', async () => {
    const own = w.plan(me, [4, 5], 'own'), r = race(5);
    await send('apple', own, days([4, 5], 'own'));
    await send('apple', r, days([5], 'race'));
    expect([live(4), live(5)]).toEqual([[own], [r]]);
  });

  it('a race taken back leaves the day to the week', async () => {
    const own = w.plan(me, [5], 'own'), r = race(5);
    await send('apple', r, days([5], 'race'));
    w.tables.workout_deliveries[0].superseded_at = NOW.toISOString();
    await send('apple', own, days([5], 'own'));
    expect(live(5)).toEqual([own]);
  });

  it('the runner sends their week: the race goes with it, first, as on Garmin', async () => {
    const own = w.plan(me, [4, 5], 'own'), r = race(5);
    expect(await pushOwnWeek(me, WEEK)).toMatchObject({ status: 'ok', provider: 'apple' });
    expect([live(3), live(4), live(5)]).toEqual([[], [own], [r]]);
  });
});

it('who keeps their own day of a one-day session: the iPhone\'s runners too, and not one whose workout was replaced', async () => {
  const own = w.plan(me, [4], 'own');
  await send('apple', own, days([4], 'own'));
  const who = () => keptOwnDay(w.client as never, [{ id: me, name: me, garmin_auth: null }], dateOf(4));
  expect(await who()).toEqual([{ athleteId: me, name: me }]);
  w.tables.workout_deliveries[0].superseded_at = NOW.toISOString();
  expect(await who()).toEqual([]);
});
