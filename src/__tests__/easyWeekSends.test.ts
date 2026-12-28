// An easy week of a club runner back from injury (question 28): the pack's workout reaches their watch by no door, the easy runs do, nothing
// leaves the watch but what we put there for them, and from the day after the return the pack's workouts come back. Every door runs for real
// against a Garmin in memory; synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { createMemoryDb } from './helpers/memory-db';

const EXPIRED = 'Request failed with status code 401';
let w: ReturnType<typeof watchWorld>;
let more: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ notify: vi.fn(async (..._a: unknown[]) => ({})), staff: vi.fn(async (..._a: unknown[]) => {}), apple: false, me: 'a', later: [] as unknown[], session: null as unknown, deleted: [] as string[], keep: false, expired: false, during: null as null | (() => void) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: unknown) => { h.later.push(f); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class extends FakeGarminClient { async deleteWorkout(id: string) { if (h.expired) throw new Error(EXPIRED); if (h.keep) throw new Error('500'); h.during?.(); h.deleted.push(garmin.account.get(id)?.name ?? '?'); return super.deleteWorkout(id); } } }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.notify, notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: h.staff }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => h.apple }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: async () => {} }));
vi.mock('@/lib/day-session/server', async (orig) => ({ ...(await orig<object>()), readDaySession: async () => ({ setup: true, session: h.session }) }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }),
  requireAthlete: async () => ({ ok: true, user: { athleteId: h.me } }),
}));

const { forgetSwitch, MONITOR_MARK, MONITOR_SWITCH } = await import('@/lib/watch/monitor-only');
const { EASY_MARK, EASY_SWITCH, easyMarks, forgetEasyUse } = await import('@/lib/watch/easy-hold');
const { EASY_NOT_READ_MESSAGE, EASY_WEEK_MESSAGE } = await import('@/lib/watch/send-words');
const { easyWeekState, extendEasyWeek, ownEasyWeek, returnToPack, sendEasyWeeks, startEasyWeek } = await import('@/lib/plans/easy-week-server');
const { pushToAthletes, retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { sendNextWeekAfterReconnect, sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { sendEveningWatchReminders } = await import('@/lib/watch/evening-reminder');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { resendIfShapeChanged } = await import('@/lib/groups/pack-move');
const { startDaySessionSend } = await import('@/lib/day-session/watch');
const { tryOnOwnWatch } = await import('@/lib/day-session/try-own');
const { appleProvider } = await import('@/lib/watch/providers/apple');
const { pendingWorkouts } = await import('@/lib/watch/pending');
const { POST: pushWorkouts } = await import('@/app/api/garmin/push-workouts/route');
const { markPackSend } = await import('@/lib/garmin/pack-send');
const { GET: myWatch } = await import('@/app/api/my-watch/route');
const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { applyAcademyMembership } = await import('@/lib/academy/membership-server');
const { softRemove } = await import('@/lib/admin/purge-athlete');
const { easyWeekEnds } = await import('@/lib/plans/easy-week-end');
const { persistRefreshedGarminTokens } = await import('@/lib/garmin/persist-tokens');
const { packSendKey } = await import('@/lib/watch/pack-row');

const TODAY = dateOf(3), THU = dateOf(4), FRI = dateOf(5), SAT = dateOf(6), NEXT = '2026-12-27';
const EASY = 'ריצה קלה';
const db = () => w.client as never;
const mark = (o: object = {}) => ({ feature: EASY_MARK, scope_type: 'athlete', scope_id: 'a', enabled: true, set_at: NOW.toISOString(), ...o });
const turn = (...r: object[]) => { w.tables.feature_enablements = r as never; };
const post = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never;
const answer = async (r: Response) => ({ status: r.status, ...(await r.json()) });
const athlete = (id = 'a') => w.tables.athletes.find((x) => x.id === id)! as never;
const rows = () => w.tables.workout_deliveries;
const line = (id = 'a') => w.tables.plan_push_status.find((r) => r.athlete_id === id);
const version = (plan_id: string, days: number[], o: object = {}) => {
  const v = { id: 'v', plan_id, week_start: WEEK, athlete_id: null, version: 1, state: 'published', body: { workouts: days.map((d) => w.workout(d, 'club')) }, created_at: '2026-12-22T00:00:00Z', published_at: '2026-12-22T00:00:00Z', ...o };
  w.tables.weekly_plan_versions.push(v as never);
  return v as never;
};
/** The reads of the state fail. */
const breakReads = () => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== 'feature_enablements') return q;
    const down = (): unknown => new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'no answer' } }).then(ok) : () => down()) });
    const select = q.select.bind(q);
    q.select = ((c: string) => {
      const s = select(c) as Record<string, (...a: unknown[]) => unknown>;
      for (const m of ['eq', 'in']) { const was = s[m].bind(s); s[m] = (...a: unknown[]) => ([a[1]].flat().includes(EASY_MARK) ? down() : was(...a)); }
      return s;
    }) as never;
    return q;
  }) as never;
};
/** This server saw it in use, and then the reads fail. */
const seenThenBroken = async () => { await easyMarks(db(), ['a']); breakReads(); };
const clubWeek = (days = [4, 5]) => { w.runner('a'); w.runner('b'); return w.plan(null, days, 'club'); };
const sentToClub = (plan: string) => { rows().push({ id: 'b-has', athlete_id: 'b', plan_id: plan, workout_date: dateOf(1), workout_key: 'day-1-part-1-single', status: 'success', garmin_workout_id: null, created_at: '2026-12-20T00:00:00Z' } as never); };
const oneDay = (date = THU) => ({ date, title: 'day', steps: w.workout(4, 'day').steps, publishedAt: '2026-12-20T00:00:00Z' });
/** Friday 45 minutes; Thursday and Saturday rest; Sunday and Tuesday of the next weeks. */
const DAYS = { 0: 30, 2: 40, 5: 45 };
const start = (o: object = {}) => startEasyWeek(db(), { athleteId: 'a', days: DAYS, start: 'tomorrow', weeks: 2, by: 'coach', ...o } as never);
const mine = () => w.tables.weekly_plans.filter((p) => p.athlete_id === 'a');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); // Wednesday
  forgetSwitch(); forgetEasyUse();
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  h.notify.mockClear(); h.staff.mockClear(); h.later.length = 0; Object.assign(h, { apple: false, me: 'a', session: null, deleted: [], keep: false, expired: false, during: null });
  w = watchWorld();
  more = createMemoryDb({ schema: { client_events: ['id', 'kind', 'route', 'message', 'athlete_id'], app_devices: ['athlete_id', 'platform', 'id'], feature_enablement_audit: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'], pack_attendance: ['athlete_id', 'session_date', 'status'] } });
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => (t in more.tables ? more.client.from(t) : from(t))) as never;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

interface Door { name: string; set: () => unknown; go: (x: never) => Promise<unknown>; says?: object | null; unread?: object | null }
const STOPPED = { status: 'failed', error: EASY_WEEK_MESSAGE };
const UNREAD = { status: 'failed', error: EASY_NOT_READ_MESSAGE };
/** Every door by which a workout of the pack's goes to a watch. */
const DOORS: Door[] = [
  { name: 'the club\'s week is published', set: () => version(clubWeek(), [4, 5]), go: async (v) => { await pushToAthletes(db(), v, [athlete()]); return line(); }, says: { state: 'skipped', retry_at: null }, unread: { state: 'backoff', error_code: 'not_read' } },
  { name: 'the clock tries again a send that waits', set: () => { version(clubWeek(), [4, 5]); w.tables.plan_push_status.push({ athlete_id: 'a', version_id: 'v', state: 'backoff', error_code: 'not_read', error: null, attempts: 1, retry_at: '2026-12-23T09:59:00Z', updated_at: '2026-12-23T09:00:00Z' } as never); },
    go: async () => { await runScheduledPlanPublishes(db(), NOW); return line(); }, says: { state: 'skipped', retry_at: null }, unread: { state: 'backoff' } },
  { name: '"send again" of the week', set: () => { version(clubWeek(), [4, 5]); w.tables.plan_push_status.push({ athlete_id: 'a', version_id: 'v', state: 'failed', error_code: 'unknown', error: 'x', attempts: 1, retry_at: null, updated_at: '2026-12-23T09:00:00Z' } as never); },
    go: () => retryPush(db(), 'v', ['a']), says: { sent: 0, failed: 0 }, unread: { sent: 0, backoff: 1 } },
  { name: 'the website sends the club\'s week', set: () => clubWeek(), go: async (planId) => answer(await pushWorkouts(post({ planId, weekStartDate: WEEK, athleteIds: ['a'], byAthleteGroup: true, workouts: [w.workout(4, 'club')] }))), says: { status: 409, error: EASY_WEEK_MESSAGE }, unread: { status: 503 } },
  { name: 'a library workout sent to a pack', set: () => { w.runner('a'); }, go: async () => answer(await pushWorkouts(markPackSend(post({ weekStartDate: WEEK, athleteIds: ['a'], workouts: [w.workout(4, 'lib')] }), packSendKey('lib', THU)) as never)), says: { status: 409, error: EASY_WEEK_MESSAGE }, unread: { status: 503 } },
  { name: 'the runner\'s own button', set: () => sentToClub(clubWeek()), go: () => pushOwnWeek('a', WEEK), says: STOPPED, unread: UNREAD },
  { name: 'one day sent again by the runner', set: () => sentToClub(clubWeek()), go: () => resendOwnDay('a', THU, db()), says: STOPPED, unread: UNREAD },
  { name: 'Garmin is connected again: this week', set: () => sentToClub(clubWeek()), go: () => sendWaitingAfterReconnect('a') },
  { name: 'Garmin is connected again: next week', set: () => { sentToClub(clubWeek()); w.tables.weekly_plans[0].week_start_date = NEXT; rows()[0].workout_date = NEXT; }, go: () => sendNextWeekAfterReconnect('a') },
  { name: 'a one-day session', set: () => { w.runner('a'); }, go: async () => { const s = await startDaySessionSend(oneDay() as never, ['a'], null); await s.work; return { queued: s.queued }; }, says: { queued: 0 } },
  { name: 'a trial of a staff member on their own watch', set: () => { w.runner('a'); }, go: () => tryOnOwnWatch(db(), oneDay() as never, 'a').catch((e) => ({ code: e.code })), says: { code: 'own_week' } },
];

describe.each(DOORS)('$name', ({ set, go, says, unread }) => {
  it('control: with no easy week it goes', async () => {
    await go((await set()) as never);
    expect(onAccount().length).toBeGreaterThan(0);
  });
  it('on an easy week: nothing is put on the watch and nothing taken off, and nobody is alarmed', async () => {
    const x = await set();
    turn(mark());
    const before = JSON.stringify(rows());
    const out = await go(x as never);
    if (says) expect(out).toMatchObject(says);
    expect([garmin.creates, h.deleted]).toEqual([0, []]);
    expect(JSON.stringify(rows())).toBe(before);
    expect(h.staff).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });
  it('the state could not be read: nothing goes', async () => {
    const x = await set();
    turn(mark()); await seenThenBroken();
    const out = await go(x as never).catch((e) => ({ threw: e.name }));
    if (unread) expect(out).toMatchObject(unread);
    expect([garmin.creates, h.deleted]).toEqual([0, []]);
  });
  it('returned today: today is still not the pack\'s, and the next day is', async () => {
    const x = await set();
    turn(mark({ enabled: false }));
    await go(x as never);
    if (!onAccount().length) { w.tables.plan_push_status.length = 0; await go(x as never); }
    expect(onAccount().length).toBeGreaterThan(0);
    expect(onAccount().every((s) => s.slice(0, 10) > TODAY)).toBe(true);
  });
});

describe('the state could not be read, and who that stops', () => {
  const press = () => { sentToClub(clubWeek()); return pushOwnWeek('a', WEEK); };
  const said = () => vi.mocked(console.error).mock.calls.filter((c) => String(c[0]).includes('has not seen it in use'));
  const race = { name: 'מירוץ', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }] };
  it.each<[string, () => Promise<unknown>]>([['never read by this server', async () => {}], ['read an hour ago', async () => { await easyMarks(db(), ['a']); vi.setSystemTime(NOW.getTime() + 60 * 60_000); }]])('nobody uses it, %s: every send goes as if there were none, with one line in the log', async (_n, before) => {
    await before(); breakReads();
    expect(await press()).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
    // The website's send of the club's week, a published week, and a workout staff write for one runner.
    const planId = w.tables.weekly_plans[0].id as string;
    expect(await answer(await pushWorkouts(post({ planId, weekStartDate: WEEK, athleteIds: ['b'], byAthleteGroup: true, workouts: [w.workout(4, 'club')] })))).toMatchObject({ status: 200 });
    await pushToAthletes(db(), version(planId, [4, 5]), [athlete()]);
    expect(line()).toMatchObject({ state: 'sent' });
    const own = await savePersonalWorkout(db(), 'a', SAT, race as never);
    expect(await pushOwnWeek('a', WEEK, { planId: own.planId, date: SAT })).toMatchObject({ status: 'ok' });
    expect(onAccount()).toContain(`${SAT} מירוץ`);
    expect(said()).toHaveLength(1);
  });
  it('only the list of people failed, and the other question says it is in use: it stops', async () => {
    turn(mark()); failFrom(EASY_MARK, 0);
    expect(await press()).toMatchObject(UNREAD);
    expect(garmin.creates).toBe(0);
  });
  it('a workout staff write for one runner, once it is in use: not sent, kept in the week, and the next press sends it', async () => {
    clubWeek(); turn(mark({ scope_id: 'b' })); await easyMarks(db(), ['a']);
    const from = w.client.from; breakReads();
    const { planId } = await savePersonalWorkout(db(), 'a', SAT, race as never);
    expect(await pushOwnWeek('a', WEEK, { planId, date: SAT })).toMatchObject(UNREAD);
    expect(garmin.creates).toBe(0);
    w.client.from = from;
    expect(await pushOwnWeek('a', WEEK, { planId, date: SAT })).toMatchObject({ status: 'ok' });
    expect(onAccount()).toContain(`${SAT} מירוץ`);
  });
  it('a published week, once it is in use: the clock sends it by itself when the read is back', async () => {
    const v = version(clubWeek(), [4, 5]); turn(mark({ scope_id: 'b' })); await easyMarks(db(), ['a']);
    const from = w.client.from; breakReads();
    await pushToAthletes(db(), v, [athlete()]);
    expect(line()).toMatchObject({ state: 'backoff', error_code: 'not_read', retry_at: new Date(NOW.getTime() + 60_000).toISOString() });
    w.client.from = from;
    vi.setSystemTime(NOW.getTime() + 5 * 60_000);
    await runScheduledPlanPublishes(db(), new Date());
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
  });
  it('the staff\'s page and what starts or ends one never guess: not read is said', async () => {
    breakReads();
    await expect(easyWeekState(db(), 'a')).rejects.toMatchObject({ name: 'EasyNotRead' });
    await expect(start()).rejects.toMatchObject({ name: 'EasyNotRead' });
    await expect(returnToPack(db(), { athleteId: 'a', by: null })).rejects.toMatchObject({ name: 'EasyNotRead' });
  });
  it.each([['the switch is on for somebody', { feature: EASY_SWITCH, scope_type: 'athlete', scope_id: 'admin', enabled: true }], ['another runner had one', mark({ scope_id: 'b', enabled: false })]])('%s: a failed read stops at once', async (_n, r) => {
    turn(r);
    await easyMarks(db(), ['a']);
    breakReads();
    expect(await press()).toMatchObject(UNREAD);
    expect(garmin.creates).toBe(0);
  });
});

it('returned today: a session or a week of the pack\'s with a workout today goes without it', async () => {
  const plan = clubWeek([3, 4]);
  turn(mark({ enabled: false }));
  const s = await startDaySessionSend(oneDay(TODAY) as never, ['a'], null); await s.work;
  expect(garmin.creates).toBe(0);
  await pushToAthletes(db(), version(plan, [3, 4]), [athlete()]);
  expect(onAccount()).toEqual([`${THU} club`]);
});

it('the club\'s week to several: the other runner gets it as before', async () => {
  const planId = clubWeek();
  turn(mark());
  const out = await answer(await pushWorkouts(post({ planId, weekStartDate: WEEK, athleteIds: ['a', 'b'], byAthleteGroup: true, workouts: [w.workout(4, 'club')] })));
  expect(out).toMatchObject({ status: 200 });
  expect(rows().every((r) => r.athlete_id === 'b')).toBe(true);
  expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
});

describe('start', () => {
  it('the easy runs take the place of the pack\'s from tomorrow, today stays, and what is not ours is not touched', async () => {
    const plan = clubWeek([3, 4, 5]);
    for (const d of [3, 4, 5]) w.delivery('a', plan, d);
    w.delivery('b', plan, 4);
    garmin.account.set('theirs', { date: THU, name: 'שלהם', target: null });
    const club = structuredClone(w.tables.weekly_plans[0]);
    expect(await start()).toBe('sent');
    expect(onAccount().filter((s) => s.includes(EASY))).toEqual([`${FRI} ${EASY}`, `2026-12-27 ${EASY}`, `2026-12-29 ${EASY}`, `2027-01-01 ${EASY}`]);
    // Today's of the pack, the other runner's, and the runner's own one.
    expect(onAccount().filter((s) => !s.includes(EASY))).toEqual([`${TODAY} קודם`, `${THU} קודם`, `${THU} שלהם`].sort());
    expect(rows().filter((r) => r.athlete_id === 'b')).toHaveLength(1);
    // The pack's own week and the others' are as they were.
    expect(w.tables.weekly_plans.filter((p) => !p.athlete_id)).toEqual([club]);
    expect(garmin.account.get('theirs')).toBeTruthy();
    expect(h.notify).not.toHaveBeenCalled();
    expect(more.tables.feature_enablement_audit).toHaveLength(1);
  });

  it('while it holds: the runner\'s own button and a reconnect send the easy runs, never a day of the pack\'s', async () => {
    clubWeek([3, 4, 5]);
    await start();
    garmin.account.clear(); rows().length = 0;
    expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${FRI} ${EASY}`]);
    // The pack's week is published again.
    await pushToAthletes(db(), version(w.tables.weekly_plans[0].id as string, [3, 4, 5]), [athlete(), athlete('b')]);
    expect(onAccount().filter((s) => s.includes('club'))).toHaveLength(3); // the other runner's
    expect(rows().filter((r) => r.athlete_id === 'a').every((r) => r.plan_id !== w.tables.weekly_plans[0].id)).toBe(true);
  });

  it('only rest is left this week: the pack\'s workouts leave the watch all the same', async () => {
    const plan = clubWeek();
    w.delivery('a', plan, 4); w.delivery('a', plan, 5);
    expect(await start({ days: { 0: 30, 1: 30, 2: 40 }, weeks: 1 })).toBe('sent');
    expect(onAccount()).toEqual([]);
  });

  it('a week that already has a personal workout is refused, and nothing changes', async () => {
    clubWeek();
    w.plan('a', [5], 'race', { week_start_date: NEXT }, { manual: true, personalDays: [5] });
    const before = JSON.stringify(w.tables.weekly_plans);
    await expect(start()).rejects.toMatchObject({ code: 'has_personal' });
    expect(JSON.stringify(w.tables.weekly_plans)).toBe(before);
    expect(w.tables.feature_enablements ?? []).toEqual([]);
    expect(garmin.creates).toBe(0);
  });

  it('the second week could not be written: nothing is left of it, and the pack\'s workouts go as before', async () => {
    const plan = clubWeek();
    const from = w.client.from.bind(w.client);
    let inserts = 0;
    w.client.from = ((t: string) => {
      const q = from(t) as { insert: (r: object) => unknown };
      if (t !== 'weekly_plans') return q;
      const insert = q.insert.bind(q);
      q.insert = (r) => { if (++inserts > 1) throw new Error('down'); return insert(r); };
      return q;
    }) as never;
    await expect(start()).rejects.toThrow('down');
    w.client.from = from as never;
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: false });
    expect(garmin.creates).toBe(0);
    await pushToAthletes(db(), version(plan, [4, 5]), [athlete()]);
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
    // And a second try starts it.
    expect(await start()).toBe('sent');
    expect(onAccount()[0]).toBe(`${FRI} ${EASY}`);
  });

  it('Garmin does not answer: it is kept, and the pack\'s workouts do not go in any case', async () => {
    const plan = clubWeek();
    garmin.fail = '500';
    expect(await start()).toBe('failed');
    garmin.fail = null;
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true, notSent: true });
    await pushToAthletes(db(), version(plan, [4, 5]), [athlete()]);
    expect(onAccount()).toEqual([]);
  });

  it('from the next week: this week\'s workouts stay on the watch', async () => {
    const plan = clubWeek(); w.delivery('a', plan, 4);
    await start({ start: 'next_week', weeks: 1 });
    expect(onAccount()).toEqual([`${THU} קודם`, `2026-12-27 ${EASY}`, `2026-12-29 ${EASY}`, `2027-01-01 ${EASY}`]);
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true, from: NEXT, checkOn: '2027-01-02', due: false });
  });
});

describe('return', () => {
  it('from tomorrow the pack\'s come back, the easy runs ahead leave the watch, today and what passed do not change', async () => {
    const plan = clubWeek([2, 3, 4, 5]);
    vi.setSystemTime(new Date('2026-12-21T10:00:00Z')); // Monday
    await startEasyWeek(db(), { athleteId: 'a', days: { 2: 30, 3: 40, 5: 45 }, start: 'tomorrow', weeks: 2, by: null });
    vi.setSystemTime(NOW);
    garmin.account.set('theirs', { date: THU, name: 'שלהם', target: null });
    expect(await returnToPack(db(), { athleteId: 'a', by: 'coach' })).toBe('sent');
    expect(onAccount()).toEqual([`${dateOf(2)} ${EASY}`, `${TODAY} ${EASY}`, `${THU} club`, `${THU} שלהם`, `${FRI} club`].sort());
    expect(h.deleted.every((n) => n === EASY)).toBe(true);
    // The week that did not begin is nobody's plan, and what was written stays in it.
    const [now, next] = [WEEK, NEXT].map((x) => mine().find((p) => p.week_start_date === x)!);
    expect((now.parsed_workouts as { personalDays: number[] }).personalDays).toEqual([2, 3]);
    expect(next).toMatchObject({ status: 'draft', parsed_workouts: { workouts: [], easyWeekUnused: { was: { manual: true } } } });
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: false });
    expect(plan).toBeTruthy();
  });

  it('the easy runs could not be taken off: the return is refused, they stay on the easy week, and the next press does it', async () => {
    clubWeek();
    await start();
    const was = onAccount();
    h.keep = true;
    await expect(returnToPack(db(), { athleteId: 'a', by: null })).rejects.toMatchObject({ code: 'watch_not_cleared' });
    expect(onAccount()).toEqual(was);
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true });
    h.keep = false;
    expect(await returnToPack(db(), { athleteId: 'a', by: null })).toBe('sent');
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
  });

  it('can be put on an easy week again, in the same week', async () => {
    clubWeek();
    await start(); await returnToPack(db(), { athleteId: 'a', by: null });
    expect(await start({ weeks: 1 })).toBe('sent');
    expect(onAccount()).toEqual([`${FRI} ${EASY}`]);
    expect(mine()).toHaveLength(2);
  });
});

describe('the day to look again', () => {
  it('passes, and nothing ends by itself', async () => {
    clubWeek(); await start();
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true, due: true, checkOn: '2027-01-02' });
    w.tables.weekly_plans.push({ ...w.tables.weekly_plans[0], id: 'later', week_start_date: '2027-01-03' });
    garmin.account.clear();
    expect(await pushOwnWeek('a', '2027-01-03')).toMatchObject(STOPPED);
    expect(onAccount()).toEqual([]);
  });
  it('two more easy weeks go on from the last one, with the same first day', async () => {
    clubWeek(); await start({ weeks: 1 });
    expect(await extendEasyWeek(db(), { athleteId: 'a', weeks: 2 })).toBe('sent');
    expect(await easyWeekState(db(), 'a')).toMatchObject({ from: THU, checkOn: '2027-01-09', due: false, days: DAYS });
    expect(mine().map((p) => p.week_start_date).sort()).toEqual([WEEK, NEXT, '2027-01-03']);
  });
});

it('the runs and the arrivals are counted from its first day', async () => {
  clubWeek(); await start();
  vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
  const run = (day: string, o: object = {}) => ({ id: day, athlete_id: 'a', start_time: `${day}T06:00:00Z`, distance: 5000, duration: 1800, activity_type: 'running', source: 'garmin', ...o });
  w.tables.athlete_activities.push(run(TODAY) as never, run(FRI) as never, run(SAT) as never);
  more.tables.pack_attendance.push({ athlete_id: 'a', session_date: THU, status: 'present' }, { athlete_id: 'a', session_date: TODAY, status: 'present' }, { athlete_id: 'b', session_date: FRI, status: 'present' });
  expect(await easyWeekState(db(), 'a')).toMatchObject({ runs: { done: 1, planned: 1 }, attended: 1 });
});

it('the count says its last day: yesterday, today only once it was run, and not past the last week', async () => {
  clubWeek(); await start();
  const counted = async () => { const s = await easyWeekState(db(), 'a'); return [s.runs.planned, s.countedTo]; };
  expect(await counted()).toEqual([0, null]); // it begins tomorrow
  vi.setSystemTime(new Date(`${THU}T10:00:00Z`));
  expect(await counted()).toEqual([0, null]); // its first day, a day of rest
  vi.setSystemTime(new Date('2026-12-27T12:00:00Z')); // Sunday, a day of an easy run
  expect(await counted()).toEqual([1, SAT]);
  const run = (day: string) => w.tables.athlete_activities.push({ id: day, athlete_id: 'a', start_time: `${day}T06:00:00Z`, distance: 5000, duration: 1800, activity_type: 'running', source: 'garmin' } as never);
  run('2026-12-27');
  expect(await counted()).toEqual([2, '2026-12-27']);
  vi.setSystemTime(new Date('2026-12-28T12:00:00Z')); // a day with no easy run: a run in it is not in the count
  run('2026-12-28');
  expect(await counted()).toEqual([2, '2026-12-27']);
  vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
  expect(await counted()).toEqual([4, '2027-01-02']);
  await returnToPack(db(), { athleteId: 'a', by: null });
  expect(await easyWeekState(db(), 'a')).toMatchObject({ on: false, countedTo: null });
});

it('what is missing on the watch, the evening reminder and the club\'s tracking do not ask for the pack\'s', async () => {
  const plan = clubWeek(); sentToClub(plan);
  turn(mark());
  const m = (await missingForAthletes([athlete()], WEEK, TODAY, db(), { orThrow: true })).get('a')!;
  expect(m).toMatchObject({ expected: [], missing: [] });
  const s = await planWatchStatus(plan, WEEK);
  expect(JSON.stringify(s)).not.toContain('"athleteId":"a"');
  await sendEveningWatchReminders(db(), new Date('2026-12-23T18:00:00Z'));
  expect(h.notify.mock.calls.filter((c) => JSON.stringify(c).includes('"a"'))).toEqual([]);
});

it('a move to another pack: the easy week stays', async () => {
  w.runner('a', { group_id: 'g2' });
  const run = (m: number) => { const x = w.workout(4, 'p'); x.steps[0].durationValue = m; return { workouts: [x] }; };
  w.delivery('a', w.plan(null, [], '', {}, { group1: run(8000), group2: run(5000), group3: run(5000) }), 4);
  turn(mark());
  await resendIfShapeChanged(db(), { athleteId: 'a', fromGroupId: 'g1', toGroupId: 'g2', fromDate: TODAY });
  expect(garmin.creates).toBe(0);
});

it('a club week with the three packs\' copies: the easy runs are written into it, and it comes back in this runner\'s pack', async () => {
  w.runner('a', { group_id: 'g2' });
  const g = (n: string) => ({ workouts: [w.workout(4, n), w.workout(5, n)] });
  w.plan(null, [], '', {}, { workouts: undefined, group1: g('p1'), group2: g('p2'), group3: g('p3') });
  await start();
  expect(onAccount()[0]).toBe(`${FRI} ${EASY}`);
  await returnToPack(db(), { athleteId: 'a', by: null });
  expect(onAccount()).toEqual([`${THU} p2`, `${FRI} p2`]);
});

describe('Apple Watch', () => {
  const input = (planId: string) => ({ supabase: db(), athlete: { id: 'a', name: 'a', garmin_auth: null } as never, plannedWorkouts: [w.workout(4, 'club')] as never, weekStartDate: WEEK, planId, paceTarget: false, notify: false });
  it('nothing of the pack\'s is queued, and what was queued before is not handed to the phone', async () => {
    h.apple = true;
    w.runner('a', { garmin_auth: null });
    const plan = w.plan(null, [4], 'club');
    expect(await appleProvider.deliverWeek(input(plan))).toMatchObject({ status: 'success' });
    expect((await pendingWorkouts(db(), 'a', NOW)).workouts).toHaveLength(1);
    turn(mark());
    expect((await pendingWorkouts(db(), 'a', NOW)).workouts).toHaveLength(0);
    expect(await appleProvider.deliverWeek(input(plan))).toMatchObject(STOPPED);
    breakReads();
    expect(await appleProvider.deliverWeek(input(plan))).toMatchObject(UNREAD);
    await expect(pendingWorkouts(db(), 'a', NOW)).rejects.toBeTruthy();
  });
});

/** The reads of one key fail, from the `ok`-th on. */
const failFrom = (key: string, ok: number) => {
  const from = w.client.from.bind(w.client);
  let n = 0;
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== 'feature_enablements') return q;
    const select = q.select.bind(q);
    q.select = ((c: string) => {
      const s = select(c) as Record<string, (...a: unknown[]) => unknown>;
      for (const m of ['eq', 'in']) {
        const was = s[m].bind(s);
        s[m] = (...a: unknown[]) => { if ([a[1]].flat().includes(key) && [a[1]].flat().length === 1 && n++ >= ok) throw new Error('no answer'); return was(...a); };
      }
      return s;
    }) as never;
    return q;
  }) as never;
};

it('my watch: the state could not be read, and the screen still opens', async () => {
  clubWeek(); turn(mark()); await seenThenBroken();
  expect(await answer(await myWatch(new Request('http://x') as never))).toMatchObject({ status: 200, missing: null });
});

describe('a one-day session sent again, whose old copy goes first', () => {
  const again = async () => {
    w.runner('a');
    w.delivery('a', null, 4, { workout_key: `day:${THU}` });
    // Not read when the runners are asked for: the send stops there, with nothing touched.
    const s = await startDaySessionSend(oneDay() as never, ['a'], null).catch((e) => { expect(e.name).toBe('RunnersNotRead'); return null; }); await s?.work;
    return onAccount();
  };
  it.each([
    ['an easy week', EASY_MARK, () => [mark({ scope_id: 'b' })]],
    ['monitoring only', MONITOR_SWITCH, () => [{ ...mark({ scope_id: 'b' }), feature: MONITOR_MARK }, { feature: MONITOR_SWITCH, scope_type: 'club', scope_id: '*', enabled: true }]],
  ])('%s is asked once, before anything is deleted: when no later read answers, the watch still has one copy', async (_n, key, state) => {
    for (let ok = 0; ok < 4; ok++) {
      garmin.account.clear(); rows().length = w.tables.athletes.length = 0; forgetSwitch(); forgetEasyUse();
      turn(...state());
      const from = w.client.from;
      failFrom(key, ok);
      expect((await again()).length, `after ${ok} reads`).toBe(1);
      w.client.from = from;
    }
  });
});

describe('from the next week', () => {
  it('until it begins the pack\'s workouts go as before, and those of the next week do not', async () => {
    const plan = clubWeek(); w.plan(null, [1], 'club', { week_start_date: NEXT });
    await start({ start: 'next_week' });
    h.deleted.length = 0;
    await pushToAthletes(db(), version(plan, [4, 5]), [athlete()]);
    expect(line()).toMatchObject({ state: 'sent' });
    expect(onAccount().filter((s) => s.includes('club'))).toEqual([`${THU} club`, `${FRI} club`]);
    const s = await startDaySessionSend(oneDay(FRI) as never, ['a'], null); await s.work;
    expect(onAccount()).toContain(`${FRI} day`);
    const next = await startDaySessionSend(oneDay('2026-12-28') as never, ['a'], null); await next.work;
    expect(onAccount().filter((x) => x > '2026-12-26').every((x) => x.includes(EASY))).toBe(true);
    vi.setSystemTime(new Date('2026-12-27T10:00:00Z'));
    expect(await pushOwnWeek('a', NEXT)).toMatchObject({ status: 'ok' });
    expect(onAccount().filter((x) => x > '2026-12-26').every((x) => x.includes(EASY))).toBe(true);
  });
  it('returned before it began: today and tomorrow are still the pack\'s', async () => {
    const plan = clubWeek([3, 4]);
    await start({ start: 'next_week' });
    await returnToPack(db(), { athleteId: 'a', by: null });
    garmin.account.clear(); rows().length = 0;
    await pushToAthletes(db(), version(plan, [3, 4]), [athlete()]);
    expect(onAccount()).toEqual([`${TODAY} club`, `${THU} club`]);
    expect(mine().every((p) => p.status === 'draft')).toBe(true);
  });
});

describe('what was sent ahead, past the weeks that are written', () => {
  const FAR = '2027-01-12';
  const ahead = () => {
    const plan = clubWeek();
    const far = w.plan(null, [2], 'club', { week_start_date: '2027-01-10' });
    const race = w.plan('a', [5], 'race', { week_start_date: '2027-01-17' }, { manual: true, personalDays: [5] });
    w.delivery('a', plan, 3); w.delivery('a', plan, 5);
    w.delivery('a', far, 2, { workout_date: FAR });
    w.delivery('a', null, 2, { workout_date: '2027-01-05', workout_key: 'day:2027-01-05' });
    w.delivery('a', null, 2, { workout_date: '2027-01-06', workout_key: packSendKey('lib', '2027-01-06') });
    w.delivery('a', race, 2, { workout_date: '2027-01-19' });
    w.delivery('a', race, 5, { workout_date: '2027-01-22', workout_key: 'personal-2027-01-22' });
    w.delivery('b', far, 2, { workout_date: FAR });
    garmin.account.set('theirs', { date: FAR, name: 'שלהם', target: null });
    return { race };
  };
  it('every workout of the pack\'s leaves the watch; today, a race of theirs, their own and the others\' stay', async () => {
    const { race } = ahead();
    expect(await start({ weeks: 1 })).toBe('sent');
    const left = rows().filter((r) => r.athlete_id === 'a' && r.workout_date !== FRI);
    expect(left.map((r) => [r.workout_date, r.plan_id === race]).sort()).toEqual([[TODAY, false], ['2027-01-22', true]].sort());
    expect(garmin.account.get('theirs')).toBeTruthy();
    expect(rows().filter((r) => r.athlete_id === 'b')).toHaveLength(1);
    expect(h.deleted.every((n) => n === 'קודם')).toBe(true);
  });
  it('one could not be taken off: said, and "send again" does it', async () => {
    ahead(); h.keep = true;
    expect(await start({ weeks: 1 })).toBe('failed');
    h.keep = false;
    expect(await sendEasyWeeks(db(), 'a')).toBe('sent');
    expect(rows().filter((r) => r.athlete_id === 'a' && r.workout_date > FRI).map((r) => r.workout_date)).toEqual(['2027-01-22']);
  });
  it('and after the return a week that went to the club already comes back', async () => {
    ahead(); await start({ weeks: 1 });
    expect(await returnToPack(db(), { athleteId: 'a', by: null })).toBe('sent');
    expect(onAccount()).toContain(`${FAR} club`);
  });
});

describe('a race staff wrote inside the easy week', () => {
  const race = { name: 'מירוץ', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }] };
  const TUE = '2026-12-29';
  const withRace = async () => {
    clubWeek(); w.plan(null, [2, 4], 'club', { week_start_date: NEXT });
    await start();
    const { planId } = await savePersonalWorkout(db(), 'a', TUE, race as never);
    await pushOwnWeek('a', NEXT, { planId, date: TUE });
    expect(onAccount()).toContain(`${TUE} מירוץ`);
  };
  it('the return takes off only the easy runs: the race stays in the week and on the watch', async () => {
    await withRace();
    h.deleted.length = 0;
    expect(await returnToPack(db(), { athleteId: 'a', by: null })).toBe('sent');
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`, `${TUE} מירוץ`, `2026-12-31 club`]);
    const week = mine().find((p) => p.week_start_date === NEXT)!.parsed_workouts as { personalDays: number[]; workouts: Array<{ dayOfWeek: number; name: string }> };
    expect(week.personalDays).toEqual([2]);
    expect(week.workouts.map((x) => [x.dayOfWeek, x.name]).sort()).toEqual([[2, 'מירוץ'], [4, 'club']]);
  });
  it('a start over it is refused, and nothing changes', async () => {
    await withRace(); await returnToPack(db(), { athleteId: 'a', by: null });
    const before = JSON.stringify([w.tables.weekly_plans, w.tables.feature_enablements, onAccount()]);
    await expect(start()).rejects.toMatchObject({ code: 'has_personal' });
    expect(JSON.stringify([w.tables.weekly_plans, w.tables.feature_enablements, onAccount()])).toBe(before);
  });
});

it('a start, another start and a return at the same moment: one of them is done, and nobody else writes "off"', async () => {
  clubWeek();
  const out = await Promise.allSettled([start(), start(), returnToPack(db(), { athleteId: 'a', by: null }), extendEasyWeek(db(), { athleteId: 'a', weeks: 1 })]);
  expect(out.map((o) => (o.status === 'fulfilled' ? o.value : o.reason.code))).toEqual(['sent', 'busy', 'busy', 'busy']);
  expect(more.tables.feature_enablement_audit.map((r) => r.enabled)).toEqual([true]);
  expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true });
  expect(mine()).toHaveLength(2);
});

it('a one-day session of a later day, sent to the club during the easy week, is sent after the return; one that is not published is not', async () => {
  w.runner('a'); w.runner('b'); await start();
  h.session = oneDay(SAT);
  w.daySession(6); w.daySession(5, { published_at: null });
  const s = await startDaySessionSend(oneDay(SAT) as never, ['a', 'b'], null); await s.work;
  expect(onAccount().filter((x) => x.includes(' day'))).toHaveLength(1);
  expect(await returnToPack(db(), { athleteId: 'a', by: null })).toBe('sent');
  expect(rows().filter((r) => r.athlete_id === 'a').map((r) => [r.workout_date, r.workout_key])).toEqual([[SAT, `day:${SAT}`]]);
});

describe('somebody who stops being a runner of a pack', () => {
  const onEasy = async () => { clubWeek(); await start(); h.deleted.length = 0; garmin.creates = 0; };
  const ended = async () => {
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: false });
    expect(onAccount()).toEqual([]);
    expect(garmin.creates).toBe(0);
    expect(mine().every((p) => p.status === 'draft' || !(p.parsed_workouts as { workouts: Array<{ name: string }> }).workouts.some((x) => x.name === EASY))).toBe(true);
  };
  it('into the academy: the easy week ends, the easy runs are off, nothing is sent', async () => {
    await onEasy();
    (athlete() as { is_academy: boolean }).is_academy = true;
    await applyAcademyMembership(db(), 'a', true);
    await ended();
  });
  it('out of the club: the easy runs are off, although the watch is disconnected by it', async () => {
    await onEasy();
    expect(await softRemove(db(), 'a')).toEqual({ ok: true });
    expect(athlete()).toMatchObject({ status: 'removed', garmin_auth: null });
    await ended();
  });
  it('it could not be ended: the door is not stopped, and the pack\'s workouts still do not go', async () => {
    await onEasy(); h.keep = true;
    expect(await softRemove(db(), 'a')).toEqual({ ok: true });
    h.keep = false;
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true });
    // Back in the club: it ends then.
    await (await easyWeekEnds(db(), 'a', null))();
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: false });
  });
  const said = () => vi.mocked(console.error).mock.calls.filter((c) => String(c[0]).startsWith('[easy-week]'));
  it('the read failed while somebody uses easy weeks: out of the club all the same, said once in the log, and it goes on holding', async () => {
    await onEasy();
    const from = w.client.from; breakReads(); vi.mocked(console.error).mockClear();
    expect(await softRemove(db(), 'a')).toEqual({ ok: true });
    expect(athlete()).toMatchObject({ status: 'removed' });
    expect(said()).toEqual([['[easy-week] not ended, it goes on holding:', 'EasyNotRead']]);
    w.client.from = from;
    expect(await easyWeekState(db(), 'a')).toMatchObject({ on: true });
  });
  it('the read failed and nobody was ever seen to use them: out of the club with no word of easy weeks', async () => {
    clubWeek(); breakReads(); vi.mocked(console.error).mockClear();
    expect(await softRemove(db(), 'a')).toEqual({ ok: true });
    expect(athlete()).toMatchObject({ status: 'removed' });
    expect(said()).toEqual([]);
  });
});

/** The Garmin login has ended: every call is refused, until they connect again. */
const expire = () => { h.expired = true; garmin.fail = EXPIRED; };
const connectAgain = () => { h.expired = false; garmin.fail = null; (athlete() as { garmin_auth: unknown }).garmin_auth = { t: 2 }; };
const state = () => easyWeekState(db(), 'a');

describe('what stayed on the watch', () => {
  it('a workout of the pack\'s stays after the start: the page says so and offers to send again, until it is off', async () => {
    const plan = clubWeek(); w.delivery('a', plan, 4);
    h.keep = true;
    expect(await start()).toBe('failed');
    expect(onAccount()).toContain(`${THU} קודם`);
    expect(await state()).toMatchObject({ on: true, notSent: true, note: expect.stringContaining('הדבוקה') });
    h.keep = false;
    expect(await sendEasyWeeks(db(), 'a')).toBe('sent');
    expect(onAccount()).not.toContain(`${THU} קודם`);
    expect(await state()).toMatchObject({ on: true, notSent: false, note: null });
  });
  // Garmin gives a new token during such a call: not kept, the connection is lost. What the helper writes is in garminTokenPersist.test.ts.
  it.each([['taken off', () => {}], ['not taken off', () => { h.keep = true; }], ['refused', () => { h.expired = true; }]])('the token Garmin gave while a workout was %s is kept, by the client that got it', async (_n, set) => {
    const plan = clubWeek(); w.delivery('a', plan, 4);
    set();
    const used: unknown[] = [];
    const persist = vi.mocked(persistRefreshedGarminTokens);
    persist.mockClear();
    const { GarminClient } = await import('@/lib/garmin/client');
    const own = GarminClient.prototype.deleteWorkout;
    vi.spyOn(GarminClient.prototype, 'deleteWorkout').mockImplementation(function (this: never, id: string) { used.push(this); return own.call(this, id); } as never);
    await start().catch(() => {});
    expect(used.length).toBeGreaterThan(0);
    for (const c of used) expect(persist.mock.calls.some(([, id, client]) => id === 'a' && client === c)).toBe(true);
  });
  it('no Garmin at the start: after connecting, the pack\'s workouts leave the watch and the easy runs go', async () => {
    const plan = clubWeek(); w.delivery('a', plan, 4); w.delivery('a', null, 4, { workout_date: '2027-01-12', workout_key: 'day:2027-01-12' });
    (athlete() as { garmin_auth: unknown }).garmin_auth = null;
    expect(await start()).toBe('none');
    connectAgain();
    await sendWaitingAfterReconnect('a');
    expect(onAccount()).toEqual([`${FRI} ${EASY}`]);
    expect(await state()).toMatchObject({ on: true, notSent: false, note: null });
  });
  it('the login had ended at the return: the easy runs are said to be there, leave when they connect, and only the pack\'s stand', async () => {
    clubWeek(); sentToClub(w.tables.weekly_plans[0].id as string); await start();
    garmin.account.set('theirs', { date: FRI, name: 'שלהם', target: null });
    expire();
    expect(await returnToPack(db(), { athleteId: 'a', by: null })).not.toBe('sent');
    expect(await state()).toMatchObject({ on: false, backNotSent: true, note: expect.stringContaining('הריצות הקלות עוד בשעון') });
    connectAgain();
    await sendWaitingAfterReconnect('a');
    expect(onAccount().filter((x) => x.includes(EASY))).toEqual([]);
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`, `${FRI} שלהם`].sort());
    expect(await state()).toMatchObject({ on: false, backNotSent: false, note: null });
  });
  it('and "send again" from the page does the same', async () => {
    clubWeek(); await start(); expire();
    await returnToPack(db(), { athleteId: 'a', by: null });
    connectAgain();
    expect(await sendEasyWeeks(db(), 'a')).toBe('sent');
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
  });
  it.each([['connects', () => sendWaitingAfterReconnect('a')], ['is sent again to', () => sendEasyWeeks(db(), 'a')]])('an easy run that was run after the return, and then the runner %s: it stays with its row, and the pack\'s workout of that day is not sent', async (_n, go) => {
    clubWeek(); sentToClub(w.tables.weekly_plans[0].id as string); await start(); expire();
    await returnToPack(db(), { athleteId: 'a', by: null });
    vi.setSystemTime(new Date(`${FRI}T10:00:00Z`));
    const row = rows().find((r) => r.athlete_id === 'a' && r.workout_date === FRI)!;
    w.tables.athlete_activities.push({ id: 'run', athlete_id: 'a', garmin_workout_id: row.garmin_workout_id, start_time: `${FRI}T05:00:00Z`, distance: 7000, duration: 2700, source: 'garmin', activity_type: 'running' } as never);
    connectAgain();
    await go();
    // Yesterday's may go too, as at any connection before the afternoon.
    expect(onAccount().filter((x) => x.startsWith(FRI))).toEqual([`${FRI} ${EASY}`]);
    expect(rows().some((r) => r.id === row.id)).toBe(true);
    expect(await state()).toMatchObject({ backNotSent: false, note: null });
  });
  it.each([['connects', () => sendWaitingAfterReconnect('a')], ['is sent again to', () => sendEasyWeeks(db(), 'a')]])('it was run yesterday, and in the morning the runner %s: yesterday is still open for a send, and the pack\'s workout of it is not sent', async (_n, go) => {
    clubWeek(); sentToClub(w.tables.weekly_plans[0].id as string); await start(); expire();
    await returnToPack(db(), { athleteId: 'a', by: null });
    vi.setSystemTime(new Date(`${SAT}T07:00:00Z`)); // 09:00 in Israel
    const row = rows().find((r) => r.athlete_id === 'a' && r.workout_date === FRI)!;
    w.tables.athlete_activities.push({ id: 'run', athlete_id: 'a', garmin_workout_id: row.garmin_workout_id, start_time: `${FRI}T05:00:00Z`, distance: 7000, duration: 2700, source: 'garmin', activity_type: 'running' } as never);
    connectAgain();
    await go();
    expect(onAccount().filter((x) => x.startsWith(FRI))).toEqual([`${FRI} ${EASY}`]);
    expect(rows().some((r) => r.id === row.id)).toBe(true);
  });
  it('Garmin refuses to take one off after the return: the pack\'s workouts are sent all the same, it is said, and the next press clears it', async () => {
    clubWeek(); await start(); expire();
    await returnToPack(db(), { athleteId: 'a', by: null });
    connectAgain(); h.keep = true;
    expect(await sendEasyWeeks(db(), 'a')).toBe('failed');
    expect(onAccount()).toEqual(expect.arrayContaining([`${THU} club`, `${FRI} club`]));
    expect(await state()).toMatchObject({ backNotSent: true, note: expect.stringContaining('הריצות הקלות עוד בשעון') });
    h.keep = false;
    expect(await sendEasyWeeks(db(), 'a')).toBe('sent');
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
  });
  it('somebody not in a pack any more: "send again" takes the easy runs off, and sends nothing of the pack\'s', async () => {
    clubWeek(); await start(); expire();
    await returnToPack(db(), { athleteId: 'a', by: null });
    connectAgain(); garmin.creates = 0;
    expect(await sendEasyWeeks(db(), 'a', false)).toBe('sent');
    expect([onAccount(), garmin.creates]).toEqual([[], 0]);
  });
  it('never had an easy week: "send again" is refused, and a reconnect takes nothing off', async () => {
    const plan = clubWeek(); w.delivery('a', plan, 6);
    await expect(sendEasyWeeks(db(), 'a')).rejects.toMatchObject({ code: 'not_on' });
    await sendWaitingAfterReconnect('a');
    expect(onAccount()).toContain(`${SAT} קודם`);
    expect(h.deleted).toEqual([]);
  });
});

it('the first day back: the runner is told that the workouts are on the watch only when all of them got there', async () => {
  w.tables.feature_enablements.push({ feature: EASY_SWITCH, scope_type: 'athlete', scope_id: 'a', enabled: true } as never);
  sentToClub(clubWeek([4, 5])); await start();
  vi.setSystemTime(new Date(`${THU}T10:00:00Z`));
  garmin.fail = '500';
  await returnToPack(db(), { athleteId: 'a', by: null });
  expect(await ownEasyWeek(db(), 'a')).toEqual({ on: false, from: null });
  vi.setSystemTime(new Date(`${FRI}T05:00:00Z`));
  expect(await ownEasyWeek(db(), 'a')).toEqual({ on: false, from: null, back: FRI, backOnWatch: false });
  garmin.fail = null;
  expect(await sendEasyWeeks(db(), 'a')).toBe('sent');
  expect(onAccount()).toContain(`${FRI} club`);
  expect(await ownEasyWeek(db(), 'a')).toEqual({ on: false, from: null, back: FRI, backOnWatch: true });
  // On an Apple watch: what was there was replaced, and the new one waits for the phone.
  const there = rows().find((r) => r.athlete_id === 'a' && r.workout_date === FRI && r.status === 'success')!;
  rows().push({ ...there, id: 'new', provider: 'apple', status: 'pending', superseded_at: null } as never);
  Object.assign(there, { provider: 'apple', superseded_at: `${FRI}T05:00:00Z` });
  expect(await ownEasyWeek(db(), 'a')).toMatchObject({ back: FRI, backOnWatch: false });
  Object.assign(rows().find((r) => r.id === 'new')!, { status: 'success' });
  expect(await ownEasyWeek(db(), 'a')).toMatchObject({ backOnWatch: true });
});

describe('a return whose workouts did not get to Garmin', () => {
  it('the page says so and sends again from there; today is still not sent', async () => {
    sentToClub(clubWeek([3, 4, 5])); await start();
    garmin.fail = '500';
    expect(await returnToPack(db(), { athleteId: 'a', by: null })).toBe('failed');
    expect(await state()).toMatchObject({ on: false, backNotSent: true, note: expect.stringContaining('לשלוח שוב מכאן') });
    garmin.fail = null;
    expect(await sendEasyWeeks(db(), 'a')).toBe('sent');
    expect(onAccount()).toEqual([`${THU} club`, `${FRI} club`]);
    expect(await state()).toMatchObject({ backNotSent: false, note: null });
  });
  it('a library workout that the pack has and they do not is named, and only to a pack that has it', async () => {
    clubWeek(); w.runner('c', { group_id: 'g2' });
    const lib = (who: string, dow: number) => w.delivery(who, null, dow, { workout_key: packSendKey('lib', dateOf(dow)) });
    lib('a', 6); lib('b', 6); lib('c', 5);
    await start();
    expect(onAccount().filter((x) => x === `${SAT} קודם`)).toHaveLength(1); // the other runner's
    expect(await returnToPack(db(), { athleteId: 'a', by: null })).toBe('sent');
    const { note, backNotSent } = await state();
    expect(note).toContain('(26.12)');
    expect(note).not.toContain('25.12');
    expect(backNotSent).toBe(false);
    lib('a', 6);
    expect((await state()).note).toBeNull();
  });
});

it('a race staff write while the return takes the easy runs off is not lost', async () => {
  clubWeek(); await start();
  const race = { name: 'מירוץ', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }] };
  let saved: Promise<unknown> | null = null;
  h.during = () => { saved ??= savePersonalWorkout(db(), 'a', '2026-12-29', race as never); };
  // Garmin takes its time, so the save has every chance to finish first.
  const slow = FakeGarminClient.prototype.deleteWorkout;
  vi.spyOn(FakeGarminClient.prototype, 'deleteWorkout').mockImplementation(async function (this: FakeGarminClient, id: string) { await new Promise((r) => setTimeout(r, 20)); return slow.call(this, id); });
  await returnToPack(db(), { athleteId: 'a', by: null });
  expect(saved).toBeTruthy();
  await saved;
  const held = mine().filter((p) => ((p.parsed_workouts as { workouts?: Array<{ name: string }> }).workouts ?? []).some((x) => x.name === 'מירוץ'));
  expect(held.map((p) => p.week_start_date)).toEqual([NEXT]);
  expect((held[0].parsed_workouts as { personalDays: number[] }).personalDays).toContain(2);
});

describe('who is on an easy week is not read', () => {
  const academy = (o: object = {}, blob: object = {}) => { w.runner('a', { is_academy: true, ...o }); w.runner('b'); turn(mark({ scope_id: 'b' })); return w.plan('a', [4], 'academy', {}, blob as never); };
  it('the week an academy coach wrote still goes to their trainee', async () => {
    const planId = academy(); await seenThenBroken();
    expect(await pushOwnWeek('a', WEEK, { planId })).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual([`${THU} academy`]);
  });
  it.each<[string, object, object, boolean]>([['not in the academy', { is_academy: false }, {}, false], ['not known', { is_academy: null }, {}, false], ['a week by hand', {}, { manual: true, personalDays: [4] }, false], ['the academy was not read', {}, {}, true]])('%s: it stops', async (_n, o, blob, down) => {
    const planId = academy(o, blob); await seenThenBroken();
    const { easyHold } = await import('@/lib/watch/easy-hold');
    if (down) { const from = w.client.from; w.client.from = ((t: string) => { if (t === 'athletes') throw new Error('down'); return from(t); }) as never; }
    expect(await easyHold(db(), 'a', planId)).toMatchObject({ stop: { error: EASY_NOT_READ_MESSAGE } });
  });
  it('one line in the log for all the sends it stops, and nobody is pushed', async () => {
    sentToClub(clubWeek()); turn(mark({ scope_id: 'b' })); await seenThenBroken();
    for (let i = 0; i < 3; i++) await pushOwnWeek('a', WEEK);
    expect(vi.mocked(console.error).mock.calls.filter((c) => String(c[0]).includes('OUTAGE'))).toHaveLength(1);
    expect(vi.mocked(console.error).mock.calls.filter((c) => String(c[0]).includes('not checked, nothing sent'))).toHaveLength(0);
    expect([h.notify.mock.calls, h.staff.mock.calls]).toEqual([[], []]);
  });
});
