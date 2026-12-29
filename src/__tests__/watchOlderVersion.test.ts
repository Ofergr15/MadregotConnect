// `native_watch_older_version`: `olderVersion` (GET /api/my-watch) and `olderDays` (GET /api/plans/watch-status), as app 48
// decodes them. Said only when the steps that went out differ from the ones that would go now. Synthetic people, in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withTextMark } from '@/lib/garmin/watch-text';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, watchWorld } from './helpers/watch-world';

/* eslint-disable @typescript-eslint/no-explicit-any */
let w: ReturnType<typeof watchWorld>;
const session = { who: 'a', staff: true };
const notify = vi.fn();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/push', () => ({ notifyAthlete: notify, notifyAthletes: notify }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireAthlete: async () => ({ ok: true, user: { athleteId: session.who } }),
  requireSession: async () => ({ ok: true, user: { athleteId: session.who, isStaff: session.staff } }),
}));

const { GET: myWatch } = await import('@/app/api/my-watch/route');
const { GET: watchStatus } = await import('@/app/api/plans/watch-status/route');
const { olderByDate } = await import('@/lib/watch/older-version');

const KEY = 'native_watch_older_version';
const on = (scope_type = 'club', scope_id = '*') => { w.tables.feature_enablements = [{ feature: KEY, scope_type, scope_id, enabled: true, set_by: null, set_at: '2026-12-01T00:00:00Z' }] as never; };
const days = async () => { const r = await myWatch(new Request('http://x/api/my-watch')); expect(r.status).toBe(200); return (await r.json()).days as Record<string, any>; };
const runners = async (id: string) => { const r = await watchStatus(new Request(`http://x/api/plans/watch-status?planId=${id}&weekStart=${WEEK}`)); expect(r.status).toBe(200); return (await r.json()).runners as any[]; };
const older = async (dow: number) => (await days())[dateOf(dow)];
const profile = (g = 'g1') => (w.tables.groups.find((x) => x.id === g) as any).pace_profile;
/** What the club's sender puts on the watch for this workout. */
const sentAs = (workout: any, o: Record<string, unknown> = {}, g = 'g1') => ({ workout_data: withTextMark(convertToGarminWorkout(
  packWeekForWatch(packCopies({ workouts: [workout] })!, `group${g[1]}` as 'group1')[0], profile(g), o)) });
const stored = (id: string) => (w.tables.weekly_plans.find((p) => p.id === id) as any).parsed_workouts.workouts as any[];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); session.who = 'a'; session.staff = true; notify.mockClear(); });
afterEach(() => vi.useRealTimers());

/** The club's Thursday and Friday went out; Friday was edited after. */
const edited = () => {
  const id = w.plan(null, [4, 5], 'מועדון');
  for (const d of [4, 5]) w.delivery('a', id, d, sentAs(w.workout(d, 'מועדון')));
  stored(id)[1].steps[0].durationValue = 8000;
  return id;
};

describe('the shapes app 48 reads', () => {
  it('olderVersion is a boolean on a day of `days`, beside what was there', async () => {
    edited(); on();
    const all = await days();
    expect(all[dateOf(5)]).toEqual({ sentAt: '2026-12-19T10:00:00.000Z', updatedAt: null, ran: false, olderVersion: true });
    expect(all[dateOf(4)]).toEqual({ sentAt: '2026-12-19T10:00:00.000Z', updatedAt: null, ran: false, olderVersion: false });
  });

  it('olderDays is a list of 0-6 (Sunday = 0) on a runner, and `days` still calls them ok', async () => {
    const id = edited(); on();
    const [r] = await runners(id);
    expect(r).toMatchObject({ athleteId: 'a', state: 'ok', ok: 2, total: 2, olderDays: [5] });
    expect(r.days[5]).toBe('ok');
  });

  it('a week that is up to date: an empty list', async () => {
    const id = w.plan(null, [4], 'מועדון'); w.delivery('a', id, 4, sentAs(w.workout(4, 'מועדון'))); on();
    expect((await runners(id))[0].olderDays).toEqual([]);
  });
});

describe('the switch', () => {
  it('off: neither field, for the runner and for staff', async () => {
    const id = edited();
    expect(JSON.stringify([await days(), await runners(id)])).not.toMatch(/older/);
  });
  it('on for one person: only in what that person reads', async () => {
    const id = edited(); w.runner('coach'); on('athlete', 'coach');
    expect(JSON.stringify(await days())).not.toMatch(/older/);
    session.who = 'coach';
    expect((await runners(id))[0].olderDays).toEqual([5]);
  });
  it('sends nothing and writes nothing', async () => {
    const id = edited(); on();
    const before = JSON.stringify(w.tables);
    await days(); await runners(id);
    expect(garmin.creates).toBe(0); expect(notify).not.toHaveBeenCalled(); expect(JSON.stringify(w.tables)).toBe(before);
  });
});

describe('what is not an earlier version', () => {
  const one = (change: (x: any) => void, o: Record<string, unknown> = {}) => {
    const id = w.plan(null, [5], 'מועדון'); w.delivery('a', id, 5, sentAs(w.workout(5, 'מועדון'), o)); change(stored(id)[0]); on(); return id;
  };
  it.each<[string, (x: any) => void]>([
    ['another note', (x) => { x.description = 'להביא מים'; }],
    ['another name', (x) => { x.name = 'שם אחר'; x.workoutName = 'שם אחר'; }],
  ])('%s', async (_what, change) => { one(change); expect((await older(5)).olderVersion).toBe(false); });
  it('the pace alarm was on when it was sent', async () => { one(() => {}, { paceTarget: true }); expect((await older(5)).olderVersion).toBe(false); });
  it.each<[string, (x: any) => void]>([
    ['another pace', (x) => { Object.assign(x.steps[0], { targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 }); }],
    ['words on a step, which the watch shows', (x) => { x.steps[0].notes = 'בעלייה'; }],
  ])('and what is: %s', async (_what, change) => { one(change); expect((await older(5)).olderVersion).toBe(true); });
  it('sent again since: the last one counts', async () => {
    const id = edited(); on();
    w.delivery('a', id, 5, { ...sentAs(stored(id)[1]), created_at: '2026-12-22T10:00:00Z' });
    expect((await older(5)).olderVersion).toBe(false);
    expect((await runners(id))[0].olderDays).toEqual([]);
  });
});

describe('not known is said as nothing', () => {
  const silent = async (id: string, dow = 5) => {
    expect(await older(dow)).not.toHaveProperty('olderVersion');
    for (const r of await runners(id)) expect(r.olderDays ?? []).not.toContain(dow);
  };
  it('the day was removed, or left with words alone', async () => {
    const id = edited(); on();
    stored(id)[1].steps = []; await silent(id);
    stored(id).pop(); await silent(id);
  });
  it('the week was taken back, or is a draft again', async () => {
    const id = edited(); on(); Object.assign(w.tables.weekly_plans[0], { status: 'draft' });
    await silent(id);
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: id, state: 'unpublished', week_start: WEEK, athlete_id: null, published_at: '2026-12-19T00:00:00Z', source: { takenBackAt: '2026-12-22T00:00:00Z' } } as never);
    await silent(id);
  });
  it.each<[string, Record<string, unknown>]>([
    ['nothing kept of what was sent', { workout_data: null }],
    ['a queued one', { workout_data: { queued: true } }],
    ['an iPhone', { provider: 'apple' }],
    ['already run', { device_confirmed_at: '2026-12-23T05:00:00Z' }],
    ['a key that is none of the day', { workout_key: 'day-5-part-2-single' }],
    ['moved here from another day', { workout_key: 'day-4-part-1-single' }],
  ])('%s', async (_what, o) => {
    const id = edited(); on(); Object.assign(w.tables.workout_deliveries[1], o);
    await silent(id);
  });
  it('a day that is over', async () => {
    const id = w.plan(null, [1], 'מועדון'); w.delivery('a', id, 1, sentAs(w.workout(1, 'מועדון'))); stored(id)[0].steps[0].durationValue = 9000; on();
    await silent(id, 1);
  });
  it('a failed read: the answer is as it was', async () => {
    const id = edited(); on();
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => from(t === 'groups' ? 'not_readable' : t)) as never;
    expect(await older(5)).not.toHaveProperty('olderVersion');
    w.client.from = from as never;
    expect((await runners(id))[0].olderDays).toEqual([5]);
  });
});

describe('whose week', () => {
  it("a trainee's own week, for the trainee and for staff; the club's session beside it is not judged", async () => {
    Object.assign(w.tables.athletes[0], { is_academy: true });
    const club = edited();
    const own = w.plan('a', [4], 'אישי'); w.delivery('a', own, 4, sentAs(w.workout(4, 'אישי'), { paceTarget: true, note: true }));
    on();
    expect((await older(4)).olderVersion).toBe(false);
    expect(await older(5)).not.toHaveProperty('olderVersion');
    stored(own)[0].steps[0].durationValue = 7000;
    expect((await older(4)).olderVersion).toBe(true);
    expect((await runners(own))[0].olderDays).toEqual([4]);
    expect(club).not.toBe(own);
  });

  it("each runner by their own pack's copy", async () => {
    const long: any = w.workout(5, 'מועדון'); long.steps[0].durationValue = 9000;
    const week = (x: unknown) => ({ workouts: [x] });
    const id = w.plan(null, [], '', { parsed_workouts: { group1: week(w.workout(5, 'מועדון')), group2: week(w.workout(5, 'מועדון')), group3: week(long) } });
    w.runner('c', { group_id: 'g3' }); on();
    w.delivery('a', id, 5, sentAs(w.workout(5, 'מועדון'))); w.delivery('c', id, 5, sentAs(long, {}, 'g3'));
    expect((await runners(id)).map((r) => r.olderDays)).toEqual([[], []]);
    w.tables.workout_deliveries[1].workout_data = w.tables.workout_deliveries[0].workout_data; // pack 1's, on the watch of pack 3
    expect((await runners(id)).map((r) => [r.athleteId, r.olderDays])).toEqual([['a', []], ['c', [5]]]);
  });

  it('two workouts on one day: the first got another key, and it is the same workout', () => {
    const x = normalizeWorkoutParts({ workouts: [w.workout(5, 'בוקר') as any] }).workouts[0];
    const row = { athlete_id: 'a', plan_id: 'p', workout_key: x.workoutKey!, workout_date: dateOf(5), created_at: '1', ...sentAs(x) };
    const planned = [{ date: dateOf(5), workout: { ...x, workoutKey: 'day-5-part-1-main' } }];
    expect(olderByDate([row], planned, profile())).toEqual(new Map([[dateOf(5), false]]));
  });
});

describe('a one-day session', () => {
  const steps = (km: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }];
  const put = (km: number, o: Record<string, unknown> = {}) => { w.tables.day_sessions = [{ session_date: dateOf(4), published_at: '2026-12-20T00:00:00Z', title: 'מפגש', steps: steps(km), ...o }] as never; };
  beforeEach(async () => {
    w = watchWorld({ schema: { day_sessions: ['id', 'start_time', 'place', 'title', 'quick_text', 'steps', 'pack_paces', 'nutrition', 'notify', 'notified_at', 'created_by', 'updated_by', 'updated_at', 'description', 'quality', 'late_minutes', 'late_note', 'late_at'] } });
    w.runner('a'); on(); put(5);
    const { daySessionWorkouts } = await import('@/lib/watch/changes');
    const { readDaySession } = await import('@/lib/day-session/server');
    const [x] = daySessionWorkouts((await readDaySession(dateOf(4))).session!, dateOf(4), 'group1');
    w.delivery('a', null, 4, { workout_key: `day:${dateOf(4)}`, workout_data: withTextMark(convertToGarminWorkout(x, profile(), { note: true })) });
  });
  it('as it was sent, with other notes: up to date. Other steps: older. A draft: nothing', async () => {
    expect((await older(4)).olderVersion).toBe(false);
    put(5, { description: 'לבוא בזמן' }); expect((await older(4)).olderVersion).toBe(false);
    put(8); expect((await older(4)).olderVersion).toBe(true);
    put(8, { published_at: null }); expect(await older(4)).not.toHaveProperty('olderVersion');
  });
});
