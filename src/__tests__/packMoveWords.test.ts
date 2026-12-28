// What the coach is asked and the runner is told when a pack changes (R44-01, part of R3-09). Words only:
// what goes to the watch is the same as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const notify = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: async () => {} }));

const { afterPackMove, notifyPackScheduled, previewWatchEffect } = await import('@/lib/groups/pack-move');
const { summariseMove } = await import('@/lib/groups/pack-move-api');

const NEXT = '2026-12-27';
const db = () => w.client as never;
const me = () => w.tables.athletes.find((a) => a.id === 'a')!;
const longer = (d: number, name: string) => { const x = w.workout(d, name); x.steps[0].durationValue = 8000; return x; };
/** The club's week: on these days pack 1 runs another workout than packs 2 and 3. */
const club = (...days: number[]) => w.plan(null, [], '', {}, {
  group1: { workouts: days.map((d) => longer(d, 'דבוקה 1')) }, group2: { workouts: days.map((d) => w.workout(d, 'דבוקה 2')) }, group3: { workouts: days.map((d) => w.workout(d, 'דבוקה 3')) },
});
const own = (week: string, d: number) => w.delivery('a', w.plan('a', [d], 'אישי', { week_start_date: week }), week === WEEK ? d : d + 7, { workout_key: `day-${d}-part-1-single` });
const move = { athleteId: 'a', fromGroupId: 'g1', toGroupId: 'g2', fromDate: '2026-12-23' };
const ask = async () => summariseMove({ packs: [], ...move, watch: await previewWatchEffect(db(), move), pending: null }).watch;
const told = async () => { await afterPackMove(db(), { ...move, by: 'coach' }); return (notify.mock.calls[0][0] as { copy: (l: string) => { body: string } }).copy('en').body; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); notify.mockClear();
  w.runner('a', { group_id: 'g2', is_academy: true }); vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a trainee whose own week is on the watch', () => {
  it('the day is not said to be sent again, and it is not', async () => {
    club(4); own(WEEK, 4);
    const q = await ask();
    expect(q).toMatchObject({ reason: 'personal_week', onWatchDays: [4], resendDays: [] });
    expect(q.summaryHe).toContain('נשארים כמו שהם');
    expect(await told()).toBe('The workouts on your watch stay as they are.');
    expect([onAccount(), garmin.creates]).toEqual([['2026-12-24 קודם'], 0]);
  });

  it('one own day and one club day: only the club day is named, and only it is sent', async () => {
    const id = club(4, 5); own(WEEK, 4); w.delivery('a', id, 5);
    expect(await ask()).toMatchObject({ reason: 'resend', onWatchDays: [4, 5], resendDays: [5] });
    expect(await told()).toMatch(/^This week's remaining workouts were updated/);
    expect(onAccount()).toEqual(['2026-12-24 קודם', '2026-12-25 דבוקה 2']);
  });

  it('only next week is their own: the message does not promise every pack\'s pace', async () => {
    own(NEXT, 2);
    expect(await told()).toBe('The workouts on your watch stay as they are.');
  });

  it('an own day that has passed: the club\'s line', async () => {
    own(WEEK, 1);
    expect(await told()).toMatch(/they carry every pack's pace/);
  });

  it('no Garmin: the iPhone\'s send replaces the day, so it is named', async () => {
    club(4); own(WEEK, 4); me().garmin_auth = null;
    expect(await ask()).toMatchObject({ reason: 'resend', resendDays: [4] });
  });
});

it('a club runner: named and sent as before', async () => {
  me().is_academy = false;
  w.delivery('a', club(4), 4);
  expect(await ask()).toMatchObject({ reason: 'resend', resendDays: [4] });
  expect(await told()).toMatch(/^This week's remaining workouts were updated/);
  expect(onAccount()).toEqual(['2026-12-24 דבוקה 2']);
});

it.each(['weekly_plans', 'groups', 'athletes', 'workout_deliveries'])('%s not read: "could not check", and nothing is sent', async (table) => {
  w.delivery('a', club(4), 4);
  const from = w.client.from;
  w.client.from = (t: string) => {
    const q = from(t);
    if (t === table) { q.then = (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok); q.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) as never; }
    return q;
  };
  expect((await ask()).reason).toBe('unknown');
  await afterPackMove(db(), { ...move, by: 'self' });
  expect([onAccount(), garmin.creates]).toEqual([['2026-12-24 קודם'], 0]);
});

describe('`pack_move_true_words`: nothing is said to stay on a watch that has nothing', () => {
  const on = () => { w.tables.feature_enablements.push({ feature: 'pack_move_true_words', scope_type: 'athlete', scope_id: 'a', enabled: true }); };
  const words = async (l: string) => {
    await afterPackMove(db(), { ...move, by: 'coach' });
    expect(notify).toHaveBeenCalledTimes(1);
    const sent = notify.mock.calls[0][0] as { athleteId: string; kind: string; copy: (l: string) => { title: string; body: string } };
    expect([sent.athleteId, sent.kind]).toEqual(['a', 'pack_moved']);
    return sent.copy(l).body;
  };
  const unread = (table: string) => {
    const from = w.client.from;
    w.client.from = (t: string) => {
      const q = from(t);
      if (t === table) q.then = (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok);
      return q;
    };
  };
  const OLD = 'האימונים בשעון לא משתנים — יש בהם את הקצבים של כל הדבוקות.';
  const APP = 'האימונים של הדבוקה החדשה מופיעים באפליקציה.';

  it('off: the words as before, also with no watch', async () => {
    club(4); me().garmin_auth = null;
    expect(await words('he')).toBe(OLD);
  });

  it('no watch, or nothing sent to it: only where the workouts are', async () => {
    on(); club(4); me().garmin_auth = null;
    expect(await words('he')).toBe(APP);
    notify.mockClear(); me().garmin_auth = { t: 1 };
    expect(await words('en')).toBe("Your new pack's workouts are in the app.");
  });

  it('a workout that has passed, or that failed, is not on the watch', async () => {
    on(); const id = club(4); w.delivery('a', id, 1); w.delivery('a', id, 4, { status: 'failed', garmin_workout_id: null });
    expect(await words('he')).toBe(APP);
  });

  it('a workout ahead, this week or the next: the words as before', async () => {
    on(); w.delivery('a', w.plan(null, [4], ''), 4);
    expect(await words('he')).toBe(OLD);
    w.tables.workout_deliveries.length = 0; notify.mockClear();
    w.delivery('a', null, 9);
    expect(await words('he')).toBe(OLD);
    w.tables.workout_deliveries.length = 0; notify.mockClear();
    own(NEXT, 2);
    expect(await words('he')).toBe('האימונים בשעון לא משתנים.');
  });

  it('a day that was sent again or stayed is told as before', async () => {
    on(); me().is_academy = false; w.delivery('a', club(4), 4);
    expect(await words('en')).toMatch(/^This week's remaining workouts were updated/);
  });

  it('the watch could not be read: said, and nothing is promised', async () => {
    on(); w.delivery('a', club(4), 4); unread('workout_deliveries');
    expect(await words('he')).toBe(`לא הצלחנו לבדוק את השעון. ${APP}`);
    expect([onAccount(), garmin.creates]).toEqual([['2026-12-24 קודם'], 0]);
  });

  it('the switch could not be read: off', async () => {
    on(); club(4); unread('feature_enablements');
    expect(await words('he')).toBe(OLD);
  });

  it.each([['off', false, 'עד אז ממשיכים כרגיל. האימונים בשעון לא משתנים.'], ['on', true, 'עד אז ממשיכים כרגיל.']])('from Saturday, no watch, %s', async (_n, open, body) => {
    if (open) on();
    await notifyPackScheduled(db(), { athleteId: 'a', groupId: 'g2', from: '2026-12-26' });
    expect(notify).toHaveBeenCalledTimes(1);
    expect((notify.mock.calls[0][0] as { copy: (l: string) => { body: string } }).copy('he').body).toBe(body);
  });

  it('from Saturday with a workout ahead: as before', async () => {
    on(); w.delivery('a', w.plan(null, [4], ''), 4);
    await notifyPackScheduled(db(), { athleteId: 'a', groupId: 'g2', from: '2026-12-26' });
    expect((notify.mock.calls[0][0] as { copy: (l: string) => { body: string } }).copy('he').body).toContain('האימונים בשעון לא משתנים.');
  });
});
