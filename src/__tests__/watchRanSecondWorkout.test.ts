// A second workout on a day somebody already ran on: its place on the day is part of a session's key (lib/plans/normalize-plan),
// so adding, reordering or removing one gives the workout that was run another key. The real sender on a Garmin in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { stayedAnswer } = await import('@/lib/watch/old-stays');
const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
const { addToDay } = await import('@/lib/academy/day-send');
const { lastPartOnRecord } = await import('@/lib/watch/ran');
// The sender loads these when it first needs them, seconds on a busy machine. Loaded here, that is not taken from one test's five
// seconds: after a send that was cut off in the middle, every test that follows fails too.
await Promise.all([import('@/lib/watch/changes'), import('@/lib/watch/cancelled-off'), import('@/lib/plan-builder/server'), import('@/lib/plan-builder/timed-stopped'), import('@/lib/academy/club-week-start')]);

const F = 'watch_ran_by_content';
const on = (enabled = true) => { w.tables.feature_enablements = [{ feature: F, scope_type: 'athlete', scope_id: 'a', enabled }] as never; };
/** As a coach writes it: no key, no place on the day. `km` makes two workouts of one name differ. */
const session = (name: string, km = 5, day = 3): ParsedWorkout => {
  const { workoutKey: _key, ...plain } = w.workout(day, name);
  return { ...plain, steps: [{ ...plain.steps[0], durationValue: km * 1000 }] } as never;
};
const stored = (...list: ParsedWorkout[]) => normalizeParsedWorkouts({ workouts: list }).workouts;
let plan: string;
const send = (list: ParsedWorkout[], o: object = {}) => pushWeekToAthlete({
  supabase: w.client as never, athlete: { id: 'a', name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: list,
  weekStartDate: WEEK, planId: plan, paceTarget: false, notify: false, cleanDayOnce: true, ...o,
});
const rows = () => w.tables.workout_deliveries;
/** A run came from the workout of this name. */
const run = (name: string) => {
  const id = [...garmin.account].find(([, x]) => x.name === name)![0];
  rows().find((r) => r.garmin_workout_id === id)!.device_confirmed_at = '2026-12-23T06:00:00Z';
  return id;
};
const today = () => onAccount().filter((x) => x.startsWith(dateOf(3))).map((x) => x.slice(11));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); plan = w.plan('a', [3], 'x'); });
afterEach(() => vi.useRealTimers());

describe('the second of the day was run and taken out, and another one is added', () => {
  const left = async () => {
    const both = stored(session('א'), session('ב', 3));
    await send(both);
    const id = run('ב');
    return { a: both[0], bKey: both[1].workoutKey, id };
  };

  it('the new one gets a key of its own and reaches the watch', async () => {
    const { a, bKey, id } = await left();
    const recorded = await lastPartOnRecord(w.client as never, 'a', plan, 3);
    expect(recorded).toBe(2);
    const now = stored(...addToDay([a], session('ג', 4), recorded));
    expect(now.map((x) => x.workoutKey)).toEqual([a.workoutKey, 'day-3-part-3-main']);
    expect(now[1].workoutKey).not.toBe(bKey);
    const r = await send(now, { sayHeld: true });
    expect(r).toMatchObject({ status: 'success' });
    expect(r).not.toHaveProperty('heldKeys');
    expect(today()).toEqual(expect.arrayContaining(['א', 'ב', 'ג']));
    expect(garmin.account.has(id)).toBe(true);
  });

  it('by content it is not known that it is new: nothing is sent or taken off, and the day is named', async () => {
    on();
    const { a, id } = await left();
    const r = await send(stored(...addToDay([a], session('ג', 4), 2)), { sayHeld: true });
    expect(r).toMatchObject({ nothingSent: true, behind: true, ranUnclear: [dateOf(3)] });
    expect(today()).toEqual(['א', 'ב']);
    expect(garmin.account.has(id)).toBe(true);
  });

  it('one that is taken for the one that was run is named by the send that asks, and only by it', async () => {
    const { a, bKey } = await left();
    const now = stored(...addToDay([a], session('ג', 4)));
    expect(now[1].workoutKey).toBe(bKey);
    expect(await send(now)).not.toHaveProperty('heldKeys');
    expect(await send(now, { sayHeld: 'keys' })).toMatchObject({ status: 'success', heldKeys: [bKey] });
    expect(today()).not.toContain('ג');
  });

  /** The day as the week editor saves it: the new one has the key of the one that was run. */
  const edited = (a: ParsedWorkout, second: ParsedWorkout) => stored(a, { ...second, partIndex: 2 });

  it('the week editor gave it that key: the day is named, and what is sent and what stays is the same', async () => {
    const { a, bKey, id } = await left();
    const now = edited(a, session('ג', 4));
    expect(now[1].workoutKey).toBe(bKey);
    const plain = await send(now);
    expect(plain).not.toHaveProperty('ranUnclear');
    const seen = [today(), rows().length];
    const r = await send(now, { sayHeld: true });
    expect(r).toMatchObject({ status: 'success', ranUnclear: [dateOf(3)], sentDates: [dateOf(3)] });
    // The other one of the day went: the day is named, and is not one where nothing went.
    const said = stayedAnswer(r) as { message: string };
    expect(said).toMatchObject({ code: 'ran-unclear', days: [dateOf(3)], unclearDays: [], message: expect.stringContaining('אחד מאימוני היום לא נשלח') });
    expect(said.message).not.toContain('השעון לא עודכן');
    expect(r).not.toHaveProperty('heldKeys');
    expect(r.workoutIds).toHaveLength(plain.workoutIds!.length);
    expect([today(), rows().length]).toEqual(seen);
    expect(garmin.account.has(id)).toBe(true);
  });

  it.each<[string, () => ParsedWorkout, () => void]>([
    ['its steps were changed, and its name was not', () => session('ב', 9), () => {}],
    ['its name was changed, and its steps were not', () => session('שם אחר', 3), () => {}],
    ['the day became rest', () => ({ ...session('מנוחה'), steps: [] }) as ParsedWorkout, () => {}],
    ['nothing on record says what was sent', () => session('ג', 4), () => { for (const r of rows()) r.workout_data = null; }],
  ])('as before when it is the one that was run, or it is not known: %s', async (_n, second, before) => {
    const { a } = await left();
    before();
    expect(await send(edited(a, second()), { sayHeld: true })).not.toHaveProperty('ranUnclear');
  });

  it('nothing else to send: no "sent", and the day is named', async () => {
    const { a } = await left();
    run('א');
    expect(await send(edited(a, session('ג', 4)), { sayHeld: true })).toMatchObject({ nothingSent: true, behind: true, ranUnclear: [dateOf(3)] });
  });

  it('the builder says it on its line too', async () => {
    const { a } = await left();
    const now = edited(a, session('ג', 4));
    w.tables.weekly_plans.find((p) => p.id === plan)!.parsed_workouts = { workouts: now };
    const { pushToAthletes, pushSummary } = await import('@/lib/plan-builder/server');
    await pushToAthletes(w.client as never, { id: 'v', week_start: WEEK, plan_id: plan, athlete_id: 'a', state: 'published', published_at: '2026-12-23T09:00:00Z', body: { workouts: now } } as never, [w.tables.athletes[0]]);
    expect((await pushSummary(w.client as never, 'v')).athletes[0]).toMatchObject({ state: 'sent', oldStays: true, code: 'ran-unclear', days: [dateOf(3)], unclearDays: [], message: expect.stringContaining('אחד מאימוני היום לא נשלח') });
  });

  it('counts what was run with no watch, only of this day, this plan and this runner', async () => {
    const match = (workout_key: string, o: object = {}) => w.tables.activity_plan_matches.push({ id: workout_key, weekly_plan_id: plan, athlete_id: 'a', workout_key, ...o } as never);
    match('day-3-part-2-main'); match('day-4-part-6-main'); match('day-3-part-7-main', { athlete_id: 'b' }); match('day-3-part-8-main', { weekly_plan_id: 'other' });
    expect(await lastPartOnRecord(w.client as never, 'a', plan, 3)).toBe(2);
    expect(await lastPartOnRecord(w.client as never, 'a', plan, 5)).toBe(0);
  });
});

describe('the morning workout was run, and then its day changes', () => {
  it('another one is added after it: the one that was run is not sent again, the new one is', async () => {
    on();
    const was = stored(session('בוקר קל'));
    await send(was);
    const id = run('בוקר קל');
    await send(stored(session('בוקר קל'), session('שני', 3)));
    expect(today()).toEqual(['בוקר קל', 'שני']);
    expect(garmin.account.has(id)).toBe(true);
  });

  it('another one is added before it, in a week that was stored', async () => {
    on();
    const was = stored(session('ראשון'));
    await send(was);
    const id = run('ראשון');
    await send(stored(session('חדש', 3), was[0]));
    expect(today()).toEqual(['חדש', 'ראשון']);
    expect(garmin.account.has(id)).toBe(true);
  });

  it('the two change places', async () => {
    on();
    const [a, b] = stored(session('א'), session('ב', 3));
    await send([a, b]);
    const id = run('א');
    await send(stored({ ...b, partIndex: 1 }, { ...a, partIndex: 2 }));
    expect(today()).toEqual(['א', 'ב']);
    expect(garmin.account.has(id)).toBe(true);
    expect(rows()).toHaveLength(2);
  });

  it('the second was run and is left alone on its day with its number: another key ending, and it is not sent again', async () => {
    on();
    const [a, b] = stored(session('א'), session('ב', 3));
    await send([a, b]);
    const id = run('ב');
    const { workoutKey: _key, partKind: _kind, partCount: _count, ...left } = b;
    const [alone] = stored(left as ParsedWorkout);
    expect([b.workoutKey, alone.workoutKey]).toEqual(['day-3-part-2-main', 'day-3-part-2-single']);
    const creates = garmin.creates;
    await send([alone]);
    expect(garmin.creates).toBe(creates);
    expect(today().filter((x) => x === 'ב')).toHaveLength(1);
    expect(garmin.account.has(id)).toBe(true);
  });

  it('the first is removed and the second was run', async () => {
    on();
    const [a, b] = stored(session('א'), session('ב', 3));
    await send([a, b]);
    const id = run('ב');
    const { partIndex: _i, partKind: _k, ...left } = b;
    await send(stored(left as ParsedWorkout));
    expect(today().filter((x) => x === 'ב')).toHaveLength(1);
    expect(garmin.account.has(id)).toBe(true);
  });
});

describe('what was run, and is not clear or is another one', () => {
  it('its words were changed too: by its name it is still the one that was run', async () => {
    on();
    await send(stored(session('בוקר')));
    run('בוקר');
    await send(stored(session('בוקר', 8), session('שני', 3)));
    expect(today()).toEqual(['בוקר', 'שני']);
  });

  it('nothing says which one it is: nothing of the day is sent or taken off, other days go, and the answer names the day', async () => {
    on();
    await send(stored(session('בוקר')));
    const id = run('בוקר');
    const r = await send(stored(session('אחר', 8), session('שני', 3), session('חמישי', 5, 4)));
    expect(r).toMatchObject({ status: 'success', ranUnclear: [dateOf(3)] });
    expect(today()).toEqual(['בוקר']);
    expect(onAccount()).toContain(`${dateOf(4)} חמישי`);
    expect(garmin.account.has(id)).toBe(true);
  });

  it('nothing but that day: nothing is touched, and it is no "sent"', async () => {
    on();
    await send(stored(session('בוקר')));
    run('בוקר');
    expect(await send(stored(session('אחר', 8), session('שני', 3)))).toMatchObject({ nothingSent: true, behind: true, workoutIds: [], ranUnclear: [dateOf(3)] });
    expect(today()).toEqual(['בוקר']);
  });

  it('an unclear day with a second workout on the watch keeps it', async () => {
    on();
    await send(stored(session('א'), session('ב', 3)));
    run('א');
    await send(stored(session('ג', 4), session('ד', 6)));
    expect(today()).toEqual(['א', 'ב']);
    expect(rows()).toHaveLength(2);
  });

  it('the one that was run is out of the week: the other one is updated once', async () => {
    on();
    const [a, b] = stored(session('א'), session('ב', 3));
    await send([a, b]);
    run('א');
    await send([b]);
    expect(today()).toEqual(['א', 'ב']);
    expect(rows()).toHaveLength(2);
  });

  it('only the words of the one workout changed: not sent again, as before', async () => {
    on();
    await send(stored(session('בוקר')));
    run('בוקר');
    expect(await send(stored(session('חדש', 9)))).toMatchObject({ nothingSent: true });
    expect(today()).toEqual(['בוקר']);
  });

  it('two of the same workout, one run: the other one still goes', async () => {
    on();
    await send(stored(session('קל')));
    run('קל');
    await send(stored(session('קל'), session('קל')));
    expect(today()).toEqual(['קל', 'קל']);
    await send(stored(session('קל'), session('קל')));
    expect(today()).toEqual(['קל', 'קל']);
  });

  it('the rows were not read: the send fails before anything is touched', async () => {
    on();
    await send(stored(session('א'), session('ב', 3)));
    run('א');
    const real = w.client.from;
    w.client.from = ((t: string) => {
      const q = real(t);
      if (t !== 'workout_deliveries') return q;
      const select = q.select.bind(q);
      q.select = ((c: string) => (c.includes('workout_data, garmin_workout_id, status') ? { eq: () => ({ eq: () => ({ in: async () => ({ data: null, error: { message: 'x' } }) }) }) } : select(c))) as never;
      return q;
    }) as never;
    const r = await send(stored(session('ב', 3), session('א')));
    w.client.from = real;
    expect(r).toMatchObject({ status: 'failed', notReadOnly: true });
    expect(today()).toEqual(['א', 'ב']);
  });

  it('off, or no run that day: by the place on the day, as before', async () => {
    on(false);
    await send(stored(session('בוקר קל')));
    run('בוקר קל');
    await send(stored(session('בוקר קל'), session('שני', 3)));
    expect(today()).toEqual(['בוקר קל', 'בוקר קל', 'שני']);
  });

  it('nobody ran: the day is replaced whole, with the switch on too', async () => {
    on();
    await send(stored(session('א')));
    await send(stored(session('ב', 3), session('א')));
    expect(today()).toEqual(['א', 'ב']);
    expect(rows()).toHaveLength(2);
  });
});

describe('a day that is left as it is: the coach is told, by its date', () => {
  const day = `${Number(dateOf(3).slice(8))}.${Number(dateOf(3).slice(5, 7))}`;
  /** The morning one was run, the evening one waits, and the coach writes one new workout instead of both. */
  const replaced = async () => {
    on();
    await send(stored(session('בוקר'), session('ערב', 3)));
    run('בוקר');
    return stored(session('חדש', 9));
  };

  it('a send of the day: nothing goes, the evening one stays, and the answer says so', async () => {
    const r = await send(await replaced());
    expect(r).toMatchObject({ nothingSent: true, behind: true, ranUnclear: [dateOf(3)] });
    expect(today()).toEqual(['בוקר', 'ערב']);
    expect(stayedAnswer(r)).toMatchObject({ oldStays: true, code: 'ran-unclear', days: [dateOf(3)], message: expect.stringContaining(day) });
  });

  it('a send of the week: the other days go, and it says so beside them', async () => {
    const r = await send([...(await replaced()), ...stored(session('חמישי', 4, 4))]);
    expect(r).toMatchObject({ status: 'success', sentDates: [dateOf(4)], ranUnclear: [dateOf(3)] });
    expect(stayedAnswer(r)).toMatchObject({ code: 'ran-unclear', days: [dateOf(3)] });
  });

  it('beside a workout that would not go: both are said', () => {
    expect(stayedAnswer({ oldStays: [dateOf(4)], ranUnclear: [dateOf(3)], workoutIds: ['1'] })).toMatchObject({ code: 'old-not-removed', days: [dateOf(3), dateOf(4)], unclearDays: [dateOf(3)], message: expect.stringContaining(day) });
    expect(stayedAnswer({ workoutIds: ['1'] })).toEqual({});
    const both = stayedAnswer({ ranUnclear: [dateOf(3), dateOf(4)], sentDates: [dateOf(4), dateOf(5)] }) as { message: string };
    expect(both).toMatchObject({ days: [dateOf(3), dateOf(4)], unclearDays: [dateOf(3)] });
    expect(both.message).toMatch(/השעון לא עודכן.*אחד מאימוני היום לא נשלח/);
  });

  it.each([[[] as ParsedWorkout[], 'skipped'], [[4], 'sent']])('the builder keeps it on its line and in its list (%j)', async (more, state) => {
    const now = [...(await replaced()), ...(more.length ? stored(session('חמישי', 4, 4)) : [])];
    w.tables.weekly_plans.find((p) => p.id === plan)!.parsed_workouts = { workouts: now };
    const { pushToAthletes, pushSummary } = await import('@/lib/plan-builder/server');
    await pushToAthletes(w.client as never, { id: 'v', week_start: WEEK, plan_id: plan, athlete_id: 'a', state: 'published', published_at: '2026-12-23T09:00:00Z', body: { workouts: now } } as never, [w.tables.athletes[0]]);
    expect((await pushSummary(w.client as never, 'v')).athletes[0]).toMatchObject({ state, oldStays: true, code: 'ran-unclear', days: [dateOf(3)] });
  });
});
