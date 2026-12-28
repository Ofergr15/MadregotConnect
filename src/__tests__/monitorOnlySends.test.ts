// "The plan is written outside the system": a trainee marked "monitoring only" gets nothing of ours on the watch, by any door,
// and nothing that is there is taken off. Every door runs for real against a Garmin in memory; synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';
import { createMemoryDb } from './helpers/memory-db';

let w: ReturnType<typeof watchWorld>;
let more: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ notify: vi.fn(async (..._a: unknown[]) => ({})), staff: vi.fn(async (..._a: unknown[]) => {}), apple: false, me: 'a', later: [] as unknown[], session: null as unknown, deletes: 0 }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: unknown) => { h.later.push(f); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class extends FakeGarminClient { async deleteWorkout(id: string) { h.deletes++; return super.deleteWorkout(id); } } }));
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
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()), academyTraineesNotYours: async () => [],
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'coach' }, pair: { isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }),
}));

const { FEATURES, SERVER_READ_FEATURES, isAdminOnlyFeature, isPersonalFeature } = await import('@/lib/features/flags');
const { CLUB_STOPS_TOO, forgetSwitch, planOutsideFrom, MONITOR_MARK, MONITOR_SWITCH, MonitorNotRead, markStops, monitorOnlyOf, monitorStop } = await import('@/lib/watch/monitor-only');
const { easyMarks, forgetEasyUse } = await import('@/lib/watch/easy-hold');
const { MONITOR_NOT_READ_MESSAGE, MONITOR_NOT_READ_RUNNER, MONITOR_ONLY_MESSAGE } = await import('@/lib/watch/send-words');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { pushToAthletes, pushSummary, retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { resendErrorText } = await import('@/lib/academy/week-status');
const { writeWeek, reresolveFuturePlans } = await import('@/lib/academy/coach-tools-server');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { sendNextWeekAfterReconnect, sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { sendEveningWatchReminders } = await import('@/lib/watch/evening-reminder');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { resendIfShapeChanged } = await import('@/lib/groups/pack-move');
const { daySessionTargets, startDaySessionSend } = await import('@/lib/day-session/watch');
const { tryOnOwnWatch } = await import('@/lib/day-session/try-own');
const { appleProvider } = await import('@/lib/watch/providers/apple');
const { pendingWorkouts } = await import('@/lib/watch/pending');
const { POST: resend } = await import('@/app/api/academy/dispatch/resend/route');
const { POST: pushWorkouts } = await import('@/app/api/garmin/push-workouts/route');
const { markPackSend } = await import('@/lib/garmin/pack-send');
const { packSendKey } = await import('@/lib/watch/pack-row');
const myWatch = await import('@/app/api/my-watch/route');

const THU = dateOf(4), FRI = dateOf(5);
const db = () => w.client as never;
const row = (feature: string, scope_type: string, scope_id: string, enabled = true) => ({ feature, scope_type, scope_id, enabled });
const ON = row(MONITOR_SWITCH, 'club', '*');
const MARK = row(MONITOR_MARK, 'athlete', 'a');
const turn = (...rows: object[]) => { w.tables.feature_enablements = rows as never; };
const post = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never;
const answer = async (r: Response) => ({ status: r.status, ...(await r.json()) });
const athlete = (id = 'a') => w.tables.athletes.find((x) => x.id === id)! as never;
const rows = () => w.tables.workout_deliveries;
const line = (id = 'a') => w.tables.plan_push_status.find((r) => r.athlete_id === id);
const version = (plan_id: string, who: string | null, days: number[], name: string, o: object = {}) => {
  const v = { id: 'v', plan_id, week_start: WEEK, athlete_id: who, version: 1, state: 'published', body: { workouts: days.map((d) => w.workout(d, name)) }, created_at: '2026-12-22T00:00:00Z', published_at: '2026-12-22T00:00:00Z', ...o };
  w.tables.weekly_plan_versions.push(v as never);
  return v as never;
};
/** The reads of the switches fail: all, or those of this key. */
const breakReads = (key?: string) => {
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => {
    const q = from(t);
    if (t !== 'feature_enablements') return q;
    const down = (): unknown => new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'no answer' } }).then(ok) : () => down()) });
    if (!key) { q.select = (() => down()) as never; return q; }
    const select = q.select.bind(q);
    q.select = ((c: string) => {
      const s = select(c) as Record<string, (...a: unknown[]) => unknown>;
      for (const m of ['eq', 'in']) { const was = s[m].bind(s); s[m] = (...a: unknown[]) => ([a[1]].flat().includes(key) ? down() : was(...a)); }
      return s;
    }) as never;
    return q;
  }) as never;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); // Wednesday
  forgetSwitch(); forgetEasyUse();
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  h.notify.mockClear(); h.staff.mockClear(); h.later.length = 0; Object.assign(h, { apple: false, me: 'a', session: null, deletes: 0 });
  w = watchWorld();
  more = createMemoryDb({ schema: { client_events: ['id', 'kind', 'route', 'message', 'athlete_id'], app_devices: ['athlete_id', 'platform', 'id'] } });
  const from = w.client.from.bind(w.client);
  w.client.from = ((t: string) => (t in more.tables ? more.client.from(t) : from(t))) as never;
  turn(ON, MARK);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** Every door that puts a workout on a watch: the state before it, and the press. `personal`: of the trainee's own week. */
const oneDay = (name: string) => ({ date: THU, title: name, steps: w.workout(4, name).steps, publishedAt: '2026-12-20T00:00:00Z' });
const academy = () => { w.runner('a', { is_academy: true, group_id: null }); };
const ownWeek = (days = [4, 5]) => { academy(); return w.plan('a', days, 'own'); };
const clubWeek = () => { w.runner('a'); w.runner('b'); return w.plan(null, [4, 5], 'club'); };
const sentToClub = (plan: string) => { rows().push({ id: 'b-has', athlete_id: 'b', plan_id: plan, workout_date: dateOf(1), workout_key: 'day-1-part-1-single', status: 'success', garmin_workout_id: null, created_at: '2026-12-20T00:00:00Z' } as never); };
interface Door { name: string; of: 'personal' | 'club'; set: () => unknown | Promise<unknown>; go: (x: never) => Promise<unknown>; says?: object | null; unread?: object | null }
const FAILED = { status: 'failed', error: MONITOR_ONLY_MESSAGE };
const UNREAD = { status: 'failed', error: MONITOR_NOT_READ_MESSAGE };
const DOORS: Door[] = [
  { name: 'the plan builder: the trainee\'s week is published', of: 'personal', set: () => version(ownWeek(), 'a', [4, 5], 'own'), go: async (v) => { await pushToAthletes(db(), v, [athlete()]); return line(); },
    says: { state: 'skipped', error_code: 'monitor_only', retry_at: null }, unread: { state: 'backoff', error_code: 'not_read', error: MONITOR_NOT_READ_MESSAGE } },
  { name: 'the plan builder: the club\'s week is published', of: 'club', set: () => version(clubWeek(), null, [4, 5], 'club'), go: async (v) => { await pushToAthletes(db(), v, [athlete()]); return line(); },
    says: { state: 'skipped', error_code: 'monitor_only' }, unread: { state: 'backoff', error_code: 'not_read' } },
  { name: 'the clock tries again a send that waits', of: 'personal', set: () => {
    version(ownWeek(), 'a', [4, 5], 'own');
    w.tables.plan_push_status.push({ athlete_id: 'a', version_id: 'v', state: 'backoff', error_code: 'not_read', error: null, attempts: 1, retry_at: '2026-12-23T09:59:00Z', updated_at: '2026-12-23T09:00:00Z' } as never);
  }, go: async () => { await runScheduledPlanPublishes(db(), NOW); return line(); }, says: { state: 'skipped', error_code: 'monitor_only', retry_at: null }, unread: { state: 'backoff' } },
  { name: '"send again" of the week', of: 'personal', set: () => {
    version(ownWeek(), 'a', [4, 5], 'own');
    w.tables.plan_push_status.push({ athlete_id: 'a', version_id: 'v', state: 'failed', error_code: 'unknown', error: 'x', attempts: 1, retry_at: null, updated_at: '2026-12-23T09:00:00Z' } as never);
  }, go: () => retryPush(db(), 'v', ['a']), says: { sent: 0, failed: 0 }, unread: { sent: 0, backoff: 1 } },
  { name: '"send again" in the academy\'s plans', of: 'personal', set: () => ownWeek(), go: async () => answer(await resend(post({ athleteId: 'a', weekStart: WEEK }))),
    says: { status: 409, error: 'monitor-only', message: MONITOR_ONLY_MESSAGE }, unread: { status: 502, error: 'push-failed', detail: MONITOR_NOT_READ_MESSAGE } },
  { name: 'the website sends a personal week', of: 'personal', set: () => ownWeek(), go: async (planId) => answer(await pushWorkouts(post({ planId, weekStartDate: WEEK, athleteIds: ['a'], workouts: [w.workout(4, 'own'), w.workout(5, 'own')] }))),
    says: { status: 409, code: 'nothing_to_send', error: MONITOR_ONLY_MESSAGE }, unread: { status: 503, error: MONITOR_NOT_READ_MESSAGE } },
  { name: 'the website sends the club\'s week', of: 'club', set: () => clubWeek(), go: async (planId) => answer(await pushWorkouts(post({ planId, weekStartDate: WEEK, athleteIds: ['a'], byAthleteGroup: true, workouts: [w.workout(4, 'club')] }))),
    says: { status: 409, code: 'nothing_to_send', error: MONITOR_ONLY_MESSAGE }, unread: { status: 503, error: MONITOR_NOT_READ_MESSAGE } },
  { name: 'a library workout sent to a pack', of: 'club', set: () => { w.runner('a'); }, go: async () => answer(await pushWorkouts(markPackSend(post({ weekStartDate: WEEK, athleteIds: ['a'], workouts: [w.workout(4, 'lib')] }), packSendKey('lib', THU)) as never)), says: { status: 409, error: MONITOR_ONLY_MESSAGE }, unread: { status: 503 } },
  { name: 'a week copied, or a missed week moved, by the academy\'s tools', of: 'personal', set: () => academy(), go: () => writeWeek(db(), { athleteId: 'a', weekStart: WEEK, workouts: [w.workout(4, 'copied')], pushDays: [4], enteredBy: 'coach' } as never),
    says: { status: 'saved', monitorOnly: true }, unread: { status: 'failed', stage: 'push', detail: MONITOR_NOT_READ_MESSAGE } },
  { name: 'the runner\'s own button', of: 'personal', set: () => ownWeek(), go: () => pushOwnWeek('a', WEEK), says: FAILED, unread: UNREAD },
  { name: 'the runner\'s own button, the club\'s week', of: 'club', set: () => sentToClub(clubWeek()), go: () => pushOwnWeek('a', WEEK), says: FAILED, unread: UNREAD },
  { name: 'the runner\'s own button on the phone (POST my-watch)', of: 'personal', set: () => ownWeek(), go: async () => answer(await myWatch.POST(post({}))), says: { status: 502, error: MONITOR_ONLY_MESSAGE }, unread: { status: 502, error: MONITOR_NOT_READ_RUNNER, code: 'not_read' } },
  { name: 'one day sent again by the runner', of: 'personal', set: () => ownWeek(), go: () => resendOwnDay('a', THU, db()), says: FAILED, unread: UNREAD },
  { name: 'Garmin is connected again: this week', of: 'personal', set: () => ownWeek(), go: () => sendWaitingAfterReconnect('a'), says: null, unread: null },
  { name: 'Garmin is connected again: the club\'s week', of: 'club', set: () => sentToClub(clubWeek()), go: () => sendWaitingAfterReconnect('a'), says: null, unread: null },
  { name: 'Garmin is connected again: next week', of: 'personal', set: () => { ownWeek(); w.tables.weekly_plans[0].week_start_date = '2026-12-27'; }, go: () => sendNextWeekAfterReconnect('a'), says: null, unread: null },
  { name: 'a one-day session', of: 'club', set: () => { w.runner('a'); }, go: async () => { const s = await startDaySessionSend(oneDay('day') as never, ['a'], null); await s.work; return { queued: s.queued }; }, says: { queued: 0 } },
  { name: 'a race that staff wrote for them', of: 'personal', set: async () => { w.runner('a'); return (await savePersonalWorkout(db(), 'a', FRI, w.workout(0, 'race') as never)).planId; }, go: (planId) => pushOwnWeek('a', WEEK, { planId, date: FRI }), says: FAILED, unread: UNREAD },
  { name: 'a trial of a staff member on their own watch', of: 'personal', set: () => { w.runner('a'); }, go: () => tryOnOwnWatch(db(), oneDay('try') as never, 'a').catch((e) => ({ code: e.code })), says: { code: 'monitor_only' }, unread: { code: 'monitor_unread' } },
];

describe.each(DOORS)('$name', ({ set, go, says, unread }) => {
  it('control: with no mark it goes; with the switch off a mark stops nothing', async () => {
    for (const flags of [[ON], [MARK], []]) {
      w.tables.athletes.length = w.tables.weekly_plans.length = w.tables.weekly_plan_versions.length = w.tables.plan_push_status.length = rows().length = 0;
      garmin.account.clear(); turn(...flags);
      await go((await set()) as never);
      expect(onAccount().length, JSON.stringify(flags)).toBeGreaterThan(0);
    }
  });

  it('marked: nothing is put on the watch and nothing taken off, nobody is alarmed, and it is not told as sent', async () => {
    const x = await set();
    const before = JSON.stringify(rows());
    const out = await go(x as never);
    if (says) expect(out).toMatchObject(says);
    expect([garmin.creates, h.deletes]).toEqual([0, 0]);
    expect(JSON.stringify(rows())).toBe(before);
    expect(h.staff).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it.each([['the switch', undefined], ['the mark', MONITOR_MARK]])('%s could not be read: nothing goes, and the answer says so', async (_n, key) => {
    const x = await set();
    breakReads(key);
    const out = await go(x as never).catch((e) => ({ threw: e.name }));
    if (unread) expect(out).toMatchObject(unread);
    else expect(out == null || 'threw' in (out as object)).toBe(true);
    expect([garmin.creates, h.deletes]).toEqual([0, 0]);
  });

  it('the mark is taken off: that alone sends nothing, and the next press does', async () => {
    const x = await set();
    await go(x as never);
    turn(ON, { ...MARK, enabled: false });
    await runScheduledPlanPublishes(db(), new Date(NOW.getTime() + 3600_000));
    expect(garmin.creates).toBe(0);
    const at = line();
    if (at) w.tables.plan_push_status.length = 0;
    await go(x as never);
    // The clock's own try is closed for good: a coach's press sends it.
    if (!onAccount().length) await retryPush(db(), 'v', ['a']);
    expect(onAccount().length).toBeGreaterThan(0);
  });
});

it('a publish set for a later time: the clock publishes it, and the watch gets nothing', async () => {
  academy();
  version('', 'a', [4, 5], 'own', { plan_id: null, state: 'scheduled', published_at: null, publish_at: '2026-12-23T09:59:00Z', publish_opts: { notify: false } });
  await runScheduledPlanPublishes(db(), NOW);
  expect(w.tables.weekly_plan_versions[0]).toMatchObject({ state: 'published' });
  expect(line()).toMatchObject({ state: 'skipped', error_code: 'monitor_only' });
  expect(garmin.creates).toBe(0);
  expect((await pushSummary(db(), 'v')).athletes[0]).toMatchObject({ state: 'skipped', errorCode: 'monitor_only' });
});

it('the club\'s week to several: the marked one is left out by name, the others get it, and nobody is told of a failure', async () => {
  const planId = clubWeek();
  const out = await answer(await pushWorkouts(post({ planId, weekStartDate: WEEK, athleteIds: ['a', 'b'], byAthleteGroup: true, workouts: [w.workout(4, 'club')] })));
  expect(out.status).toBe(200);
  expect(out.results).toEqual(expect.arrayContaining([expect.objectContaining({ athleteId: 'b', status: 'success' }), { athleteId: 'a', athleteName: 'a', status: 'skipped', skipped: 'monitor-only' }]));
  expect(rows().every((r) => r.athlete_id === 'b')).toBe(true);
  expect(h.staff).not.toHaveBeenCalled();
});

it('a pace update: the plan has the new paces, the watch is left as it is, and nothing is owed to it', async () => {
  const plan = ownWeek();
  w.delivery('a', plan, 4); w.delivery('a', plan, 5);
  const was = onAccount();
  const out = await reresolveFuturePlans(db(), { athleteId: 'a', fromWeek: WEEK, thresholdSec: 250, target: { pct: 5 } as never, owed: [{ weekStart: WEEK, days: [4, 5] }], today: dateOf(3) } as never);
  expect(out).toMatchObject({ sent: 0, failed: 0, unfinished: [] });
  expect([onAccount(), garmin.creates, h.deletes]).toEqual([was, 0, 0]);
  expect(h.staff).not.toHaveBeenCalled();
});

it('a runner moves pack: the days are "not updated", and what is on the watch stays', async () => {
  w.runner('a', { group_id: 'g2' });
  const run = (name: string, m: number) => { const x = w.workout(4, name); x.steps[0].durationValue = m; return { workouts: [x] }; };
  w.delivery('a', w.plan(null, [], '', {}, { group1: run('p1', 8000), group2: run('p2', 5000), group3: run('p2', 5000) }), 4);
  const was = onAccount();
  const move = { athleteId: 'a', fromGroupId: 'g1', toGroupId: 'g2', fromDate: dateOf(3) };
  expect(await resendIfShapeChanged(db(), move)).toEqual({ sent: [], notUpdated: [4], both: [] });
  expect(onAccount()).toEqual(was);
  turn(ON);
  expect(await resendIfShapeChanged(db(), move)).toMatchObject({ sent: [4] });
});

describe('what is on the watch already', () => {
  it('a one-day session changed and sent again: the earlier copy stays, whether marked before the send or while it runs', async () => {
    w.runner('a'); w.runner('b'); turn(ON);
    const send = async (name: string, during?: () => void) => { vi.setSystemTime(Date.now() + 60_000); const s = await startDaySessionSend(oneDay(name) as never, ['a'], null); during?.(); await s.work; return s; };
    const s = startDaySessionSend(oneDay('one') as never, ['a'], null); await (await s).work;
    const was = [onAccount(), JSON.stringify(rows())];
    turn(ON, MARK);
    expect(await send('two')).toMatchObject({ queued: 0 });
    expect([onAccount(), JSON.stringify(rows())]).toEqual(was);
    turn(ON);
    // `work` has not started its first read when the mark is written.
    const real = w.client.from.bind(w.client);
    let marked = false;
    w.client.from = ((t: string) => { if (marked) turn(ON, MARK); return real(t); }) as never;
    const out = await send('three', () => { marked = true; turn(ON, MARK); });
    expect(out.failed ?? []).toEqual([]);
    expect(onAccount()).toEqual(was[0]);
    expect(h.deletes).toBe(0);
    expect(rows().filter((r) => r.status === 'success')).toHaveLength(1);
  });

  it('a week sent again, with a cancelled day: nothing goes and nothing leaves', async () => {
    const plan = ownWeek();
    w.delivery('a', plan, 4); w.delivery('a', plan, 5);
    const was = [onAccount(), JSON.stringify(rows())];
    const out = await pushWeekToAthlete({ supabase: db(), athlete: athlete(), plannedWorkouts: [w.workout(4, 'new')] as never, weekStartDate: WEEK, planId: plan, paceTarget: false, cancelled: 'take', cleanDayOnce: true, removedKeys: ['day-5-part-1-single'] });
    expect(out).toEqual({ athleteId: 'a', athleteName: 'a', status: 'failed', error: MONITOR_ONLY_MESSAGE, monitorOnly: true });
    expect([onAccount(), JSON.stringify(rows())]).toEqual(was);
  });
});

describe('Apple Watch', () => {
  beforeEach(() => { h.apple = true; });
  const input = (planId: string) => ({ supabase: db(), athlete: { id: 'a', name: 'a', garmin_auth: null } as never, plannedWorkouts: [w.workout(4, 'apple')] as never, weekStartDate: WEEK, planId, paceTarget: false, notify: false });
  it('nothing is queued for the phone; not read, the same', async () => {
    w.runner('a', { garmin_auth: null });
    const plan = w.plan('a', [4], 'own');
    expect(await appleProvider.deliverWeek(input(plan))).toMatchObject(FAILED);
    breakReads();
    expect(await appleProvider.deliverWeek(input(plan))).toMatchObject(UNREAD);
    expect(rows()).toEqual([]);
  });
  it('queued before the mark: the phone gets no new one, keeps what it has and is told to take nothing off', async () => {
    w.runner('a', { garmin_auth: null });
    const plan = w.plan('a', [4], 'own');
    turn();
    expect(await appleProvider.deliverWeek(input(plan))).toMatchObject({ status: 'success' });
    const waits = rows()[0];
    const has = { ...waits, id: '00000000-0000-4000-8000-000000000001', provider_plan_id: '00000000-0000-4000-8000-000000000002', status: 'success', workout_date: FRI, workout_key: 'day-5-part-1-single' };
    const gone = { ...has, id: '00000000-0000-4000-8000-000000000003', provider_plan_id: '00000000-0000-4000-8000-000000000004', superseded_at: '2026-12-22T00:00:00Z', removed_at: null };
    rows().push(has as never, gone as never);
    const ask = async () => { const r = await pendingWorkouts(db(), 'a', NOW); return [r.workouts.map((x) => x.status), r.remove.length]; };
    expect(await ask()).toEqual([['pending', 'success'], 1]);
    turn(ON, MARK);
    expect(await ask()).toEqual([['success'], 0]);
    breakReads();
    await expect(ask()).rejects.toBeInstanceOf(MonitorNotRead);
  });
});

describe('what the screens say', () => {
  const missing = async () => (await missingForAthletes([athlete()], WEEK, dateOf(3), db(), { orThrow: true })).get('a')!;
  it('"what is missing on the watch": nothing, and why', async () => {
    const plan = ownWeek();
    turn(ON);
    expect(await missing()).toMatchObject({ missing: [THU, FRI] });
    turn(ON, MARK);
    expect(await missing()).toEqual({ expected: [], missing: [], reason: null, fixable: false, ownDates: [], monitorOnly: true });
    expect(await answer(await myWatch.GET(new Request('http://x') as never))).toMatchObject({ status: 200, monitorOnly: true, missing: null, hasPlan: true });
    turn(ON);
    expect(await answer(await myWatch.GET(new Request('http://x') as never))).not.toHaveProperty('monitorOnly');
    breakReads();
    await expect(missing()).rejects.toBeInstanceOf(MonitorNotRead);
    // The card says nothing then: what is missing is not known, and what is on the watch still is.
    expect(await answer(await myWatch.GET(new Request('http://x') as never))).toMatchObject({ status: 200, missing: null });
    expect(plan).toBeTruthy();
  });

  it('the evening reminder is not sent to them', async () => {
    // Their own week was refused by the watch, so tomorrow is missing for a reason they can fix.
    w.delivery('a', ownWeek(), 0, { status: 'failed', garmin_workout_id: null, error_message: '401 Unauthorized', workout_key: null });
    turn(ON);
    await sendEveningWatchReminders(db() as never, new Date('2026-12-23T18:00:00Z'));
    const unmarked = h.notify.mock.calls.length;
    h.notify.mockClear(); turn(ON, MARK);
    await sendEveningWatchReminders(db() as never, new Date('2026-12-23T18:00:00Z'));
    expect(h.notify).not.toHaveBeenCalled();
    expect(unmarked).toBe(1);   // without the mark this evening does tell them
  });

  it('the tracking of the club\'s week: neither "not sent" nor "failed", in a list of their own', async () => {
    const plan = clubWeek(); sentToClub(plan);
    turn(ON);
    expect(await planWatchStatus(plan, WEEK)).toMatchObject({ notSent: [{ athleteId: 'a' }] });
    turn(ON, MARK);
    const s = await planWatchStatus(plan, WEEK);
    expect([s.notSent, s.monitorOnly?.map((x) => x.athleteId)]).toEqual([[], ['a']]);
    // A send that failed before the mark.
    rows().push({ id: 'f', athlete_id: 'a', plan_id: plan, workout_date: WEEK, workout_key: null, status: 'failed', garmin_workout_id: null, error_message: 'x', created_at: '2026-12-22T00:00:00Z' } as never);
    const t = await planWatchStatus(plan, WEEK);
    expect([t.runners.map((r) => r.athleteId), t.monitorOnly?.map((x) => x.athleteId)]).toEqual([['b'], ['a']]);
    turn();
    expect(await planWatchStatus(plan, WEEK)).not.toHaveProperty('monitorOnly');
    turn(ON, MARK); forgetSwitch(); breakReads(); // it was read as off just now
    await expect(planWatchStatus(plan, WEEK)).rejects.toBeInstanceOf(MonitorNotRead);
  });

  it('who a one-day session reaches: left out by its own reason', async () => {
    w.runner('a'); w.runner('b');
    const t = await daySessionTargets(db(), ['a', 'b'], { orThrow: true });
    expect([t.athletes.map((x) => x.id), t.left]).toEqual([['b'], [{ id: 'a', name: 'a', reason: 'monitor_only' }]]);
    breakReads();
    await expect(daySessionTargets(db(), ['a'])).rejects.toBeInstanceOf(MonitorNotRead);
  });

  it('"send again" in the academy says it in words', () => {
    expect(resendErrorText('monitor-only')).toBe(MONITOR_ONLY_MESSAGE);
    // Not read as "connect Garmin again" by anything that looks for that in the text.
    for (const m of [MONITOR_ONLY_MESSAGE, MONITOR_NOT_READ_MESSAGE]) expect(m).not.toMatch(/auth|token|401|403|להתחבר|מחובר/i);
  });
});

describe('the club\'s workouts: one line, which can be turned the other way', () => {
  it('today they stop too', () => { expect(CLUB_STOPS_TOO).toBe(true); expect([markStops('club'), markStops('personal')]).toEqual([true, true]); });
  it('the other way: the club\'s week and one-day sessions go, the personal week and a race of theirs do not', async () => {
    const own = ownWeek(), club = w.plan(null, [4], 'club');
    expect([markStops('club', false), markStops('personal', false)]).toEqual([false, true]);
    expect(await monitorStop(db(), 'a', club, false)).toBeNull();
    expect(await monitorStop(db(), 'a', null, false)).toBeNull();
    expect(await monitorStop(db(), 'a', own, false)).toMatchObject({ monitorOnly: true });
    // A plan that is not there cannot be told apart: as their own.
    expect(await monitorStop(db(), 'a', 'gone', false)).toMatchObject({ monitorOnly: true });
  });
});

describe('the switch could not be read', () => {
  const press = async () => { ownWeek(); return pushOwnWeek('a', WEEK); };
  it('it was read as off a moment ago: the send goes', async () => {
    turn();
    expect(await monitorOnlyOf(db(), ['a'])).toEqual(new Set());
    await easyMarks(db(), ['a']); // the other question of every send (easy-hold.ts): nobody uses it, a moment ago
    breakReads();
    vi.setSystemTime(NOW.getTime() + 9 * 60_000);
    expect((await press()).status).toBe('ok');
    expect(onAccount().length).toBeGreaterThan(0);
  });
  it('never read here: it stops', async () => {
    turn();
    breakReads();
    expect(await press()).toMatchObject(UNREAD);
    expect(garmin.creates).toBe(0);
  });
  it('read as off more than ten minutes ago: it stops', async () => {
    turn();
    await monitorOnlyOf(db(), ['a']);
    breakReads();
    vi.setSystemTime(NOW.getTime() + 10 * 60_000 + 1);
    expect(await press()).toMatchObject(UNREAD);
    expect(garmin.creates).toBe(0);
  });
  it('read as off and then as on: it stops', async () => {
    turn();
    await monitorOnlyOf(db(), ['a']);
    turn(ON);
    await monitorOnlyOf(db(), ['a']);
    breakReads();
    expect(await press()).toMatchObject(UNREAD);
  });
  it('a screen waits two seconds, once', async () => {
    let asked = 0;
    const hang: Record<string, unknown> = new Proxy({}, { get: (_o, k) => (k === 'then' ? () => {} : () => hang) });
    const slow = { from: () => { asked++; return hang; } } as never;
    const t = performance.now();
    expect(await planOutsideFrom(slow, ['a'])).toEqual(new Map());
    const took = performance.now() - t;
    // The mark and the easy week (question 28), side by side: each asked once and never again.
    expect(asked).toBe(2);
    expect(took).toBeGreaterThan(1900);
    expect(took).toBeLessThan(4000);
  });
});

describe('the switch and the mark', () => {
  it('off by default, for an admin alone, read by the server alone; the mark is a list of people', () => {
    for (const k of [MONITOR_SWITCH, MONITOR_MARK]) {
      expect(FEATURES[k].defaultEnabled).toBe(false);
      expect(isAdminOnlyFeature(k)).toBe(true);
      expect(SERVER_READ_FEATURES).toContain(k);
    }
    expect(isPersonalFeature(MONITOR_MARK)).toBe(true);
  });
  it('only the club row turns it on, and only a personal row marks', async () => {
    turn(row(MONITOR_SWITCH, 'athlete', 'a'), row(MONITOR_SWITCH, 'academy', 'academy'), MARK);
    expect([...await monitorOnlyOf(db(), ['a'])]).toEqual([]);
    turn(ON, row(MONITOR_MARK, 'club', '*'), row(MONITOR_MARK, 'academy', 'academy'), row(MONITOR_MARK, 'squad', 'g1'));
    expect([...await monitorOnlyOf(db(), ['a'])]).toEqual([]);
    turn(ON, MARK);
    expect([...await monitorOnlyOf(db(), ['a', 'b', 'a'])]).toEqual(['a']);
  });
  it('off: one read, of the club\'s row, and the marks are not asked', async () => {
    turn(MARK);
    const from = vi.spyOn(w.client, 'from');
    expect(await monitorStop(db(), 'a', null)).toBeNull();
    expect(from.mock.calls.map(([t]) => t)).toEqual(['feature_enablements']);
  });
});
