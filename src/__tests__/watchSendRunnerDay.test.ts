// "Send again" leaves the days that have passed, and what has passed goes by the runner's own day. When
// nobody knows where they are (a coach's send, an older app), a day that may still be theirs is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, WEEK, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let caller = 0;
const h = vi.hoisted(() => ({ apple: false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => ({ ok: true, user: { athleteId: me() } }),
  requireSession: async () => ({ ok: true, user: { isStaff: true, name: 'coach', athleteId: 'coach' } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => h.apple }));
vi.mock('@/lib/day-session/server', async (orig) => ({ ...(await orig<object>()), readDaySession: async (date: string) => ({ setup: true, session: { date, title: 'יומי', publishedAt: 'x', steps: w.workout(3, 'x').steps } }) }));

const { POST: resend } = await import('@/app/api/me/watch/resend/route');
const { POST: ownWeek } = await import('@/app/api/my-watch/route');
const { POST: coachSend } = await import('@/app/api/garmin/push-workouts/route');
const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { startDaySessionSend } = await import('@/lib/day-session/watch');
const { pushWeekToAthlete } = await import('@/lib/garmin/push-week');
const { deliverWeek } = await import('@/lib/watch');
const { firstOpenDay, lastStartedDay, runnerDay } = await import('@/lib/watch/local-day');

const me = () => `a${caller}`;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const call = async (route: (r: never) => Promise<Response>, body: object) => (await route(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never)).status;
const plan = () => w.tables.weekly_plans[0].id as string;
const club = (dow: number) => `${dateOf(dow)} מועדון`;
const NY = 'America/New_York', IL = 'Asia/Jerusalem', TOKYO = 'Asia/Tokyo';
/** Tuesday = 2, Wednesday = 3, Thursday = 4. */
const NIGHT = '2026-12-23T23:30:00Z'; // Thursday 01:30 in Israel, Wednesday 18:30 in New York
const LATE = '2026-12-23T21:00:00Z'; // Wednesday 23:00 in Israel, Thursday 06:00 in Tokyo

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NIGHT) });
  h.apple = false; w = watchWorld(); caller++; w.runner(me());
  w.plan(null, [2, 3, 4], 'מועדון');
});
afterEach(() => vi.useRealTimers());

describe("the runner's own sends, the phone says its zone", () => {
  it.each([
    ['Israel', IL, NIGHT, [4]],
    ['America in the evening: Wednesday is still today', NY, NIGHT, [3, 4]],
    ['Asia in the morning: Wednesday has passed, though not in Israel', TOKYO, LATE, [4]],
    ['Israel at that hour', IL, LATE, [3, 4]],
  ])('the week, %s', async (_n, timeZone, now, days) => {
    at(now);
    expect(await call(ownWeek as never, { timeZone })).toBe(200);
    expect(onAccount()).toEqual(days.map(club));
  });

  it.each([
    ['Israel', IL, NIGHT, 404], ['America in the evening', NY, NIGHT, 200], ['Asia in the morning', TOKYO, LATE, 404], ['Israel at that hour', IL, LATE, 200],
  ])("Wednesday's workout again, %s", async (_n, timeZone, now, status) => {
    at(now);
    expect(await call(resend as never, { date: dateOf(3), timeZone })).toBe(status);
    expect(onAccount()).toEqual(status === 200 ? [club(3)] : []);
  });

  it('with no date it is today where they are', async () => {
    await call(resend as never, { timeZone: NY });
    expect(onAccount()).toEqual([club(3)]);
    at(LATE);
    await call(resend as never, { timeZone: TOKYO });
    expect(onAccount()).toEqual([club(3), club(4)]);
  });

  it.each([
    ["America: Thursday's, run on Wednesday evening, when Israel is on Thursday", NY, NIGHT],
    ["Asia: Thursday's, run on Thursday morning, when Israel is on Wednesday", TOKYO, LATE],
  ])('%s, stays with its link to the run', async (_n, timeZone, now) => {
    at(now);
    const id = w.delivery(me(), plan(), 4, { device_confirmed_at: now });
    await call(ownWeek as never, { timeZone });
    expect(onAccount()).toContain(`${dateOf(4)} קודם`);
    expect(onAccount()).not.toContain(club(4));
    expect(w.tables.workout_deliveries.find((r) => r.id === id)?.device_confirmed_at).toBeTruthy();
  });

  // A trainee whose staff also wrote them a race: the race goes before the week, and only while its day is open.
  it.each([
    ['America in the evening', NY, NIGHT, true], ['Israel', IL, NIGHT, false], ['Asia in the morning', TOKYO, LATE, false], ['not known', undefined, NIGHT, true],
  ])("a race written for a trainee for Wednesday, beside their academy week, %s", async (_n, timeZone, now, goes) => {
    at(now);
    Object.assign(w.tables.athletes[0], { is_academy: true });
    w.plan(me(), [4], 'אקדמיה');
    w.plan(me(), [3], 'מירוץ', {}, { manual: true, personalDays: [3] });
    expect(await call(ownWeek as never, { timeZone })).toBe(200);
    expect(onAccount()).toEqual([...(goes ? [`${dateOf(3)} מירוץ`] : []), `${dateOf(4)} אקדמיה`]);
  });

  it('a reconnect sends the one-day session of their today, and not one of a day that ended there', async () => {
    w.tables.weekly_plans.length = 0;
    w.delivery(me(), null, 3, { status: 'failed', garmin_workout_id: null, error_message: '401 Unauthorized', workout_key: `day:${dateOf(3)}` });
    w.tables.day_sessions.push({ session_date: dateOf(3), published_at: 'x' });
    expect(await sendWaitingAfterReconnect(me(), runnerDay(IL))).toBe(0);
    expect(await sendWaitingAfterReconnect(me(), runnerDay(NY))).toBe(1);
    expect(onAccount()).toEqual([`${dateOf(3)} יומי`]);
  });
});

describe('nobody knows where the runner is', () => {
  it.each([['no zone (every installed app)', undefined], ['not a zone', 'Mars/Base'], ['not a string', 7]])('%s: Wednesday goes, Tuesday has passed everywhere', async (_n, timeZone) => {
    expect(await call(ownWeek as never, { timeZone })).toBe(200);
    expect(onAccount()).toEqual([club(3), club(4)]);
    expect(await call(resend as never, { date: dateOf(2), timeZone })).toBe(404);
  });

  it("a coach's send at night in Israel: Wednesday reaches the runner in New York, and one already run stays", async () => {
    const other = `b${caller}`;
    w.runner(other);
    const ran = w.delivery(other, plan(), 3, { device_confirmed_at: '2026-12-23T06:00:00Z' });
    const batches = [{ workouts: [2, 3, 4].map((d) => w.workout(d, 'מועדון')), athleteIds: [me(), other] }];
    expect(await call(coachSend as never, { planId: plan(), weekStartDate: WEEK, wholeWeek: true, batches })).toBe(200);
    expect(onAccount()).toEqual([club(3), `${dateOf(3)} קודם`, club(4), club(4)]);
    expect(w.tables.workout_deliveries.some((r) => r.id === ran)).toBe(true);
  });

  it("from 14:00 in Israel yesterday has ended everywhere: it is left alone, and nothing is queued for it", async () => {
    at('2026-12-24T12:00:00Z');
    w.delivery(me(), plan(), 3);
    await call(ownWeek as never, {});
    expect(onAccount()).toEqual([`${dateOf(3)} קודם`, club(4)]);
    const s = await startDaySessionSend({ date: dateOf(3), title: 'x', steps: w.workout(3, 'x').steps } as never, [me()], null);
    expect(s.queued).toBe(0);
  });

  it("a coach's one-day session of Wednesday still goes at night in Israel", async () => {
    const s = await startDaySessionSend({ date: dateOf(3), title: 'יומי', steps: w.workout(3, 'x').steps } as never, [me()], null);
    await s.work;
    expect([s.queued, onAccount()]).toEqual([1, [`${dateOf(3)} יומי`]]);
  });

  it("a session taken off the week: Wednesday's copy stays, as before, and Thursday's goes", async () => {
    w.delivery(me(), plan(), 3, { workout_key: 'k3' });
    w.delivery(me(), plan(), 4, { workout_key: 'k4' });
    const off = (today?: string) => pushWeekToAthlete({ supabase: w.client as never, athlete: { id: me(), name: 'a', garmin_auth: { t: 1 } }, plannedWorkouts: [], weekStartDate: WEEK, planId: plan(), paceTarget: false, removedKeys: ['k3', 'k4'], today });
    await off();
    expect(onAccount()).toEqual([`${dateOf(3)} קודם`]);
    await off(runnerDay(NY));
    expect(onAccount()).toEqual([]);
  });
});

describe('an Apple Watch', () => {
  it.each([['Israel', IL, NIGHT, [4]], ['America in the evening', NY, NIGHT, [3, 4]], ['Asia in the morning', TOKYO, LATE, [4]], ['not known', undefined, NIGHT, [3, 4]]])('%s', async (_n, zone, now, days) => {
    at(now); h.apple = true;
    await deliverWeek('apple', { supabase: w.client as never, athlete: w.tables.athletes[0] as never, plannedWorkouts: [2, 3, 4].map((d) => w.workout(d, 'x')) as never, weekStartDate: WEEK, planId: plan(), paceTarget: false, notify: false, today: runnerDay(zone) });
    expect(w.tables.workout_deliveries.map((r) => r.workout_date).sort()).toEqual(days.map(dateOf));
  });
});

it('at every hour: no zone is never later than the day of any runner, and the run look reaches everybody\'s day', () => {
  garmin.creates = 0;
  for (let hour = 0; hour < 24; hour++) {
    const now = new Date(Date.UTC(2026, 6, 14, hour, 30));
    for (const z of ['Etc/GMT+12', 'Pacific/Pago_Pago', 'Pacific/Honolulu', NY, 'Europe/Madrid', IL, TOKYO, 'Pacific/Kiritimati']) {
      const day = runnerDay(z, now)!;
      expect(firstOpenDay(undefined, now) <= day && day <= lastStartedDay(undefined, now)).toBe(true);
      expect(firstOpenDay(day, now)).toBe(day);
    }
  }
});
