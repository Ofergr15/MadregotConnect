// A pack move on a week that is already on the watch: nothing goes without its replacement, and both
// the coach and the runner read what stayed and what was not sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: async () => {} }));

const { afterPackMove, previewWatchEffect } = await import('@/lib/groups/pack-move');
const { summariseMove } = await import('@/lib/groups/pack-move-api');

const db = () => w.client as never;
type W = ReturnType<ReturnType<typeof watchWorld>['workout']>;
const run = (d: number, name: string, metres = 5000): W => { const x = w.workout(d, name); x.steps[0].durationValue = metres; return x; };
const rest = (d: number): W => ({ ...w.workout(d, 'מנוחה'), steps: [] });
const club = (one: W[], two: W[]) => w.plan(null, [], '', {}, { group1: { workouts: one }, group2: { workouts: two }, group3: { workouts: two } });
const move = { athleteId: 'a', fromGroupId: 'g1', toGroupId: 'g2', fromDate: '2026-12-23' };
const ask = async () => summariseMove({ packs: [], ...move, watch: await previewWatchEffect(db(), move), pending: null }).watch;
const told = async (l = 'en') => { await afterPackMove(db(), { ...move, by: 'coach' }); return (notify.mock.calls[0][0] as { copy: (l: string) => { body: string } }).copy(l).body; };
const rows = () => w.tables.workout_deliveries.filter((r) => r.garmin_workout_id).map((r) => `${r.workout_date} ${r.status}`).sort();

const THU = '2026-12-24', FRI = '2026-12-25';
const NOT_THU = "Not updated on your watch: Thursday. Your new pack's workouts are in the app.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); notify.mockClear();
  w.runner('a', { group_id: 'g2' }); vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the new pack rests on Thursday and runs on Friday', () => {
  it.each([['a written rest day', true], ['no row at all', false]])('%s: Thursday stays, Friday is not sent, both are named', async (_n, written) => {
    w.delivery('a', club([run(4, 'דבוקה 1')], [...(written ? [rest(4)] : []), run(5, 'דבוקה 2')]), 4);
    const q = await ask();
    expect(q).toMatchObject({ reason: 'not_updated', resendDays: [], leftDays: [4], missingDays: [5] });
    expect(q.summaryHe).toBe('לא נשלח מחדש. נשארים בשעון אימונים של הדבוקה הקודמת: יום חמישי. לא נשלחים לשעון אימונים של הדבוקה החדשה: יום שישי.');
    expect(await told()).toBe("Not updated on your watch: Thursday, Friday. Your new pack's workouts are in the app.");
    expect([onAccount(), garmin.creates, rows()]).toEqual([[`${THU} קודם`], 0, [`${THU} success`]]);
  });
});

it('Thursday is another workout and Friday is new: Thursday is replaced, Friday is named', async () => {
  w.delivery('a', club([run(4, 'דבוקה 1', 8000)], [run(4, 'דבוקה 2'), run(5, 'דבוקה 2')]), 4);
  expect(await ask()).toMatchObject({ reason: 'resend', resendDays: [4], leftDays: [], missingDays: [5] });
  expect(await told()).toBe("Not updated on your watch: Friday. Your new pack's workouts are in the app. The other days that changed were updated.");
  expect([onAccount(), rows()]).toEqual([[`${THU} דבוקה 2`], [`${THU} success`]]);
});

it('two sessions on the watch and one in the new pack: the day stays, and is named', async () => {
  const second = { ...run(4, 'דבוקה 1 ערב'), workoutKey: 'day-4-part-2-double' };
  const id = club([run(4, 'דבוקה 1', 8000), second], [run(4, 'דבוקה 2')]);
  w.delivery('a', id, 4); w.delivery('a', id, 4, { workout_key: 'day-4-part-2-double' });
  expect(await ask()).toMatchObject({ resendDays: [], leftDays: [4] });
  expect(await told()).toBe(NOT_THU);
  expect(onAccount()).toHaveLength(2);
});

it('a day both packs run that was never sent is not named', async () => {
  w.delivery('a', club([run(4, 'דבוקה 1', 8000), run(5, 'דבוקה 1', 8000)], [run(4, 'דבוקה 2'), run(5, 'דבוקה 2')]), 4);
  expect(await ask()).toMatchObject({ resendDays: [4], leftDays: [], missingDays: [] });
  expect(await told()).toMatch(/^This week's remaining workouts were updated/);
  expect(onAccount()).toEqual([`${THU} דבוקה 2`]);
});

describe('Garmin refuses', () => {
  const P = FakeGarminClient.prototype;
  const two = () => { const id = club([run(4, 'א', 8000), run(5, 'א', 8000)], [run(4, 'ב'), run(5, 'ב')]); w.delivery('a', id, 4); w.delivery('a', id, 5); };
  const asBefore = async () => {
    expect(await told()).toBe("Not updated on your watch: Thursday, Friday. Your new pack's workouts are in the app.");
    expect([onAccount(), rows()]).toEqual([[`${THU} קודם`, `${FRI} קודם`], [`${THU} success`, `${FRI} success`]]);
  };
  it('the first workout: the old ones stay', async () => { two(); garmin.fail = 'Garmin 500'; await asBefore(); });
  it('the second workout: the first new one is taken off again', async () => {
    two(); const real = P.createWorkout; let n = 0;
    vi.spyOn(P, 'createWorkout').mockImplementation(async function (this: FakeGarminClient, x: unknown) { if (++n === 2) throw new Error('429'); return real.call(this, x); });
    await asBefore();
  });
  it('to put it on its day', async () => { two(); vi.spyOn(P, 'scheduleWorkout').mockRejectedValue(new Error('500')); await asBefore(); });
  it('to show it when it is read back', async () => { two(); vi.spyOn(P, 'verifyWorkoutOnAccount').mockRejectedValue(new Error('404')); await asBefore(); });
  it('to delete the old one: the runner reads that both are there', async () => {
    w.delivery('a', club([run(4, 'א', 8000)], [run(4, 'ב')]), 4);
    vi.spyOn(P, 'deleteWorkout').mockRejectedValue(new Error('500'));
    expect(await told()).toBe("This week's remaining workouts were updated on your watch for your new pack. The earlier workout is still on the watch too: Thursday.");
    expect(onAccount()).toEqual([`${THU} ב`, `${THU} קודם`]);
  });
  it('to delete one the runner already deleted: that is no leftover', async () => {
    w.delivery('a', club([run(4, 'א', 8000)], [run(4, 'ב')]), 4); garmin.account.clear();
    vi.spyOn(P, 'deleteWorkout').mockRejectedValue(new Error('404'));
    expect(await told()).toMatch(/for your new pack\.$/);
    expect([onAccount(), rows()]).toEqual([[`${THU} ב`], [`${THU} success`]]);
  });
});

it.each([['of that day', 1], ['of the same session on another day', 2]])('the earlier copies %s can\'t be read: nothing is created', async (_n, neqs) => {
  w.delivery('a', club([run(4, 'א', 8000)], [run(4, 'ב')]), 4);
  const from = w.client.from; let failed = 0;
  w.client.from = (t: string) => {
    const q = from(t);
    if (t !== 'workout_deliveries') return q;
    const { select, neq } = q; let mine = false, n = 0;
    q.select = (...a: never[]) => { mine = String(a[0]).startsWith('id, garmin_workout_id, workout_date'); return select.apply(q, a); };
    // The read of the day has one `neq`, the read of the other days two.
    q.neq = (...a: never[]) => {
      const r = neq.apply(q, a); n++;
      if (mine && String(a[0]) === 'garmin_workout_id' && n === neqs) { failed++; q.then = (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok); }
      return r;
    };
    return q;
  };
  expect(await told()).toBe(NOT_THU);
  expect([failed, onAccount(), garmin.creates]).toEqual([1, [`${THU} קודם`], 0]);
});

it('only a library workout sent to the pack is on the watch: nothing of the week to fix', async () => {
  club([run(4, 'א', 8000)], [run(4, 'ב')]);
  w.delivery('a', null, 4, { workout_key: `pack:lib:${THU}` });
  expect(await ask()).toMatchObject({ reason: 'nothing_on_watch', onWatchDays: [], resendDays: [] });
});

it('the old workout is still there while the new one is being created', async () => {
  w.delivery('a', club([run(4, 'א', 8000)], [run(4, 'ב')]), 4);
  const real = FakeGarminClient.prototype.createWorkout; let during: string[] = [];
  vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(async function (this: FakeGarminClient, x: unknown) { during = onAccount(); return real.call(this, x); });
  await told();
  expect(during).toEqual([`${THU} קודם`]);
  expect(onAccount()).toEqual([`${THU} ב`]);
});

it('a trainee with an own workout that week: it stays, and the club\'s other days are not announced', async () => {
  w.tables.athletes[0].is_academy = true;
  club([run(4, 'א')], [rest(4), run(5, 'ב')]);
  w.delivery('a', w.plan('a', [4], 'אישי'), 4);
  expect(await ask()).toMatchObject({ reason: 'personal_week', resendDays: [], leftDays: [], missingDays: [] });
  expect(await told()).toBe('The workouts on your watch stay as they are.');
});

it('the watch could not be read: no promise about the paces', async () => {
  w.delivery('a', club([run(4, 'א', 8000)], [run(4, 'ב')]), 4);
  const from = w.client.from;
  w.client.from = (t: string) => { const q = from(t); if (t === 'weekly_plans') q.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) as never; return q; };
  expect(await told()).toBe('The workouts on your watch stay as they are.');
});

it('Hebrew', async () => {
  w.delivery('a', club([run(4, 'א')], [rest(4)]), 4);
  expect(await told('he')).toBe('ללא עדכון בשעון: יום חמישי. האימונים של הדבוקה החדשה מופיעים באפליקציה.');
});

describe('moved back while the first move is still being sent', () => {
  const P = FakeGarminClient.prototype;
  const NAMES = ['דבוקה 1', 'דבוקה 2', 'דבוקה 3'];
  const three = () => {
    const [group1, group2, group3] = NAMES.map((n, i) => ({ workouts: [run(4, n, 8000 - i * 1000), run(5, n, 8000 - i * 1000)] }));
    const id = w.plan(null, [], '', {}, { group1, group2, group3 });
    w.delivery('a', id, 4); w.delivery('a', id, 5);
  };
  /** What each send creates, in order. `during`: once, while the first workout is being created. */
  const watchSends = (during?: (n: number) => Promise<void>) => {
    const real = P.createWorkout; const made: string[] = [];
    vi.spyOn(P, 'createWorkout').mockImplementation(async function (this: FakeGarminClient, x: unknown) {
      made.push((x as { workoutName: string }).workoutName); await during?.(made.length); return real.call(this, x);
    });
    return made;
  };
  const to = async (fromGroupId: string, toGroupId: string) => { w.tables.athletes[0].group_id = toGroupId; await afterPackMove(db(), { ...move, fromGroupId, toGroupId, by: 'coach' }); };

  it('the ordinary move makes the sends it made before: each day once, for the new pack', async () => {
    three(); const made = watchSends();
    await to('g1', 'g2');
    expect([made, garmin.creates]).toEqual([['דבוקה 2', 'דבוקה 2'], 2]);
    expect(onAccount()).toEqual([`${THU} דבוקה 2`, `${FRI} דבוקה 2`]);
    expect((notify.mock.calls[0][0] as { copy: (l: string) => { body: string } }).copy('en').body).toMatch(/^This week's remaining workouts were updated/);
  });
  it('the undo: its own send is refused, and the days go again for the pack they are in, once', async () => {
    three(); const made = watchSends(async (n) => { if (n === 1) await to('g2', 'g1'); });
    await to('g1', 'g2');
    expect(made).toEqual(['דבוקה 2', 'דבוקה 2', 'דבוקה 1', 'דבוקה 1']);
    expect(onAccount()).toEqual([`${THU} דבוקה 1`, `${FRI} דבוקה 1`]);
  });
  it('moved on during the send to a pack that differs on one more day: that day goes too, though the first send had no need of it', async () => {
    const pack = (thu: number, fri: number, n: string) => ({ workouts: [run(4, n, thu), run(5, n, fri)] });
    const id = w.plan(null, [], '', {}, { group1: pack(8000, 8000, NAMES[0]), group2: pack(7000, 8000, NAMES[1]), group3: pack(6000, 6000, NAMES[2]) });
    w.delivery('a', id, 4); w.delivery('a', id, 5);
    const made = watchSends(async (n) => { if (n === 1) await to('g2', 'g3'); });
    await to('g1', 'g2');
    expect(made).toEqual(['דבוקה 2', 'דבוקה 3', 'דבוקה 3']);
    expect(onAccount()).toEqual([`${THU} דבוקה 3`, `${FRI} דבוקה 3`]);
  });
  it('moved once more during that second send: no third one', async () => {
    three(); const made = watchSends(async (n) => { if (n === 1) await to('g2', 'g1'); if (n === 3) w.tables.athletes[0].group_id = 'g3'; });
    await to('g1', 'g2');
    expect(made).toHaveLength(4);
  });
  it('the pack is not read after the send: as before', async () => {
    three(); const made = watchSends();
    const from = w.client.from;
    w.client.from = (t: string) => {
      const q = from(t); if (t !== 'athletes') return q;
      const { select } = q;
      q.select = (...a: never[]) => { const r = select.apply(q, a); if (String(a[0]) === 'group_id' && made.length) q.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) as never; return r; };
      return q;
    };
    await to('g1', 'g2');
    expect(made).toEqual(['דבוקה 2', 'דבוקה 2']);
    expect(onAccount()).toEqual([`${THU} דבוקה 2`, `${FRI} דבוקה 2`]);
  });
});
