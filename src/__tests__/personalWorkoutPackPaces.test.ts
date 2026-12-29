// A race written for one club runner: the club's other days in their week keep the paces of their own pack, on the watch and
// on their week screen, and "it is on the Garmin" is only ever about this workout. Real save, real send, a fake Garmin account.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async (f: string) => f === 'personal_race_workout' || f === 'native_watch_older_version' }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'staff', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }) }));

const { POST } = await import('@/app/api/staff/personal-workout/route');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { resendOwnDay } = await import('@/lib/watch/resend-day');
const { ownOlder } = await import('@/lib/watch/older-version');
const { loadOwnWeek } = await import('@/lib/watch/own-week');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');

const A = '11111111-1111-4111-8111-111111111111';
const FRI = dateOf(5), THU = dateOf(4);
const NOTE = '3:50 (4:00) ((4:10))';
const race = (date = FRI) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: A, date, workout: { name: 'race', steps: [{ durationType: 'distance', durationValue: 5000, notes: NOTE }] } }) })).then((r) => r.json());
/** One list with every pack's pace in it, as the plan builder writes a week. */
const list = () => [3, 4, 5, 6].map((d) => { const x = w.workout(d, 'club'); return { ...x, steps: [{ ...x.steps[0], targetPaceMinPerKm: 230, targetPaceMaxPerKm: 230, group2Pace: { min: 240, max: 240 }, group3Pace: { min: 250, max: 250 } }] }; });
const shapes: Array<[string, () => object]> = [['one list', () => ({ workouts: list() })], ['a list for each pack', () => splitIntoGroups({ workouts: list() } as never)]];

let sent: Map<string, string>;
/** What went to the watch, by name, but for what says when. */
const last = (name: string) => sent.get(name);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); sent = new Map();
  const real = FakeGarminClient.prototype.createWorkout;
  vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(function (this: FakeGarminClient, x: { workoutName: string }) { sent.set(x.workoutName, JSON.stringify(x)); return real.call(this, x); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each(shapes)("the club's week stored as %s", (_n, blob) => {
  it.each(['g1', 'g2', 'g3'])("pack %s: the club's other days are as they were before the race, and the race is as written", async (group_id) => {
    w.runner(A, { group_id, birth_date: '1980-01-01' });
    w.plan(null, [], '', { parsed_workouts: blob() });
    expect(await pushOwnWeek(A, WEEK)).toMatchObject({ status: 'ok' });
    const before = last('club');
    sent.clear();
    expect(await race()).toMatchObject({ push: 'ok', onGarmin: true });
    expect(last('club')).toBe(before);
    expect(last('race')).toContain(NOTE);
    expect(onAccount()).toEqual([`${dateOf(3)} club`, `${THU} club`, `${FRI} race`, `${dateOf(6)} club`]);

    // The runner's own send of one of the club's days, after the race.
    sent.clear();
    w.tables.workout_deliveries.length = 0;
    expect(await resendOwnDay(A, THU)).toMatchObject({ status: 'ok' });
    expect(last('club')).toBe(before);
    expect(await resendOwnDay(A, FRI)).toMatchObject({ status: 'ok' });
    expect(last('race')).toContain(NOTE);
  });

  it.each(['g1', 'g2', 'g3'])('pack %s: right after it was sent no day is an earlier version (native_watch_older_version), and an edited one is', async (group_id) => {
    w.runner(A, { group_id, birth_date: '1980-01-01' });
    w.plan(null, [], '', { parsed_workouts: blob() });
    expect(await race()).toMatchObject({ push: 'ok' });
    const older = async () => { const own = await loadOwnWeek(A, WEEK); return Object.fromEntries(await ownOlder(w.client as never, { ...own, plan: own.plan as never })); };
    const same = { [dateOf(3)]: false, [THU]: false, [FRI]: false, [dateOf(6)]: false };
    expect(await older()).toEqual(same);
    // The club's days in their week are read from the club's own week.
    for (const p of w.tables.weekly_plans) {
      const stored = p.parsed_workouts as Record<string, { workouts?: unknown } | undefined> & { workouts?: unknown };
      const lists = [stored.workouts, stored.group1?.workouts, stored.group2?.workouts, stored.group3?.workouts].filter(Array.isArray) as Array<Array<{ dayOfWeek: number; steps: Array<{ durationValue: number }> }>>;
      for (const x of lists.flat()) if (x.dayOfWeek === 4) x.steps[0].durationValue = 9000;
    }
    expect(await older()).toEqual({ ...same, [THU]: true });
  });
});

it('a day that is over: refused, and the plan, the records and the watch stay as they were', async () => {
  w.runner(A, { birth_date: '1980-01-01' });
  const plan = w.plan(null, [1, 4], 'club');
  w.delivery(A, plan, 1);
  const before = JSON.stringify([w.tables.weekly_plans, w.tables.workout_deliveries, onAccount()]);
  expect(await race(dateOf(1))).toMatchObject({ code: 'past_date' });
  expect(JSON.stringify([w.tables.weekly_plans, w.tables.workout_deliveries, onAccount()])).toBe(before);
});
