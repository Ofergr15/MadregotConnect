// The whole story of one moved session: the coach moves Tuesday to Thursday for one runner, who then sends their week,
// sends one day, and reconnects Garmin. Tuesday is never offered as missing, never sent and never called failed, and the
// coach's screen, my-watch and the watch itself say the same. The real senders on a Garmin account in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {}, notifyAthletes: async () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { normalizeWorkoutParts } = await import('@/lib/plans/normalize-plan');
const { remapForAthlete } = await import('@/lib/plans/push-selection');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { GET } = await import('@/app/api/my-watch/route');

const TUE = 2, WED = 3, THU = 4;
let plan: string;
const runner = (id: string) => w.tables.athletes.find((a) => a.id === id)!;
const sessions = () => normalizeWorkoutParts({ workouts: [TUE, WED, THU].map((d) => w.workout(d, `day ${d}`)) as never }).workouts;
/** The planner's send, with this runner's own days. */
const coachSends = (id: string, map?: Record<string, number>) => pushWeekToAthlete({
  supabase: w.client as never, athlete: runner(id) as never, plannedWorkouts: remapForAthlete(sessions(), map) as never, weekStartDate: WEEK, planId: plan, paceTarget: false, notify: false, cleanDayOnce: true,
});
const thursday = { 'day-2-part-1-single': THU };
const WATCH = [`${dateOf(WED)} day 3`, `${dateOf(THU)} day 2`, `${dateOf(THU)} day 4`];

/** The three that have to agree. */
const agree = async () => {
  const body = await (await GET(new Request('http://x/api/my-watch'))).json();
  expect(body.missing).toMatchObject({ missing: [], reason: null, fixable: false });
  expect(body.onWatch).toEqual([dateOf(WED), dateOf(THU)]);
  expect(body.days[dateOf(THU)]).toMatchObject({ moved: true, movedFrom: dateOf(TUE) });
  const due = (await missingForAthletes([runner('a') as never], WEEK, dateOf(0), w.client as never, { reconnected: true })).get('a')!;
  expect(due.missing).toEqual([]);
  const row = (await planWatchStatus(plan, WEEK)).runners.find((r) => r.athleteId === 'a')!;
  expect(row).toMatchObject({ days: ['none', 'none', 'none', 'ok', 'ok', 'none', 'none'], state: 'ok', error: null });
  expect(onAccount()).toEqual(WATCH);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  w = watchWorld(); w.runner('a'); w.runner('b');
  plan = w.plan(null, [TUE, WED, THU], '');
  w.tables.weekly_plans[0].parsed_workouts = { workouts: sessions() };
  expect((await coachSends('b')).status).toBe('success');
  garmin.account.clear(); // the account in memory is one: only this runner's workouts are looked at
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const later = () => vi.setSystemTime(Date.now() + 60_000);

describe('Tuesday was moved to Thursday for one runner', () => {
  it('their week, one day, a reconnect: the same answer everywhere after each', async () => {
    await coachSends('a', thursday); await agree();
    later(); expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok', moved: [dateOf(TUE)] }); await agree();
    later(); expect(await resendOwnDay('a', dateOf(TUE))).toMatchObject({ status: 'ok', sent: 0, movedByCoach: true }); await agree();
    later(); expect(await resendOwnDay('a', dateOf(THU))).toMatchObject({ status: 'ok', sent: 1 }); await agree();
    later(); expect(await sendWaitingAfterReconnect('a')).toBe(0); await agree();
  });

  it('they had the week before it was moved: the same', async () => {
    await coachSends('a'); later();
    await coachSends('a', thursday); await agree();
    later(); await pushOwnWeek('a', WEEK); await agree();
  });

  it("a later send failed: the coach sees the days that are due in red, not the day it left; after the runner's own send all is well", async () => {
    await coachSends('a', thursday); later();
    w.delivery('a', plan, 0, { workout_key: null, garmin_workout_id: null, status: 'failed', error_message: '429', created_at: new Date().toISOString() });
    w.tables.workout_deliveries = w.tables.workout_deliveries.filter((r) => !(r.athlete_id === 'a' && r.workout_date === dateOf(WED)));
    const row = (await planWatchStatus(plan, WEEK)).runners.find((r) => r.athleteId === 'a')!;
    expect(row).toMatchObject({ days: ['none', 'none', 'none', 'failed', 'ok', 'none', 'none'], state: 'failed' });
    garmin.account.forEach((x, id) => { if (x.date === dateOf(WED)) garmin.account.delete(id); });
    later(); expect(await sendWaitingAfterReconnect('a')).toBe(1); await agree();
  });

  it('they connect another Garmin account, with garmin_account_change on: Tuesday stays empty there too, and all agree', async () => {
    const auth = (id: string) => ({ tokens: { oauth2: { access_token: `h.${Buffer.from(JSON.stringify({ garmin_guid: id })).toString('base64url')}.s` } } });
    const { accountConnected, garminAccountRef } = await import('@/lib/garmin/account-change');
    vi.spyOn(console, 'info').mockImplementation(() => {});
    w.tables.feature_enablements.push({ feature: 'garmin_account_change', scope_type: 'club', scope_id: '*', enabled: true });
    runner('a').garmin_auth = auth('one');
    await coachSends('a', thursday); await agree();
    garmin.account.clear();
    await accountConnected(w.client as never, 'a', garminAccountRef(auth('one')), auth('two').tokens);
    runner('a').garmin_auth = auth('two');
    later(); expect(await sendWaitingAfterReconnect('a')).toBe(2); await agree();
    later(); expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok', moved: [dateOf(TUE)] }); await agree();
  });
});
