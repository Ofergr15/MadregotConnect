// Whose week goes to the watch by itself (lib/watch/own-week.ts): after a reconnect and on
// POST /api/my-watch. The order of "send again" on one day (lib/watch/resend-day.ts): the
// trainee's academy week, a week written by hand, the club's. Only weeks given to them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let paceAlerts = true;
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts }) }));
// The trainees here chose to hear it; the rule itself is in paceAlertsPerson.test.ts.
vi.mock('@/lib/academy/pace-alerts', () => ({ paceAlertsFor: async (a: { is_academy?: boolean | null }) => !!a.is_academy && paceAlerts }));

const { sendWaitingAfterReconnect } = await import('@/lib/watch/reconnect');
const { pushOwnWeek, loadOwnWeek } = await import('@/lib/watch/own-week');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  paceAlerts = true;
  w = watchWorld();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** The club's week, sent to somebody else; `who` got none of it. */
const clubSent = (days = [3, 5]) => { const id = w.plan(null, days, 'מועדון'); w.delivery('someone', id, 5); garmin.account.clear(); return id; };

describe('a trainee who is in the academy and in a club pack', () => {
  it("reconnects: the coach's week goes to the watch, never the club's", async () => {
    const who = w.runner('both', { is_academy: true });
    clubSent();
    const own = w.plan(who, [3, 4], 'אישי');
    w.delivery(who, own, 0, { status: 'failed', garmin_workout_id: null, workout_data: {}, error_message: '401 Unauthorized' });
    await sendWaitingAfterReconnect(who);
    expect(onAccount()).toEqual(['2026-12-23 אישי', '2026-12-24 אישי']);
  });

  it('presses "send to the watch": the same week', async () => {
    const who = w.runner('both', { is_academy: true });
    clubSent();
    w.plan(who, [3, 4], 'אישי');
    expect(await pushOwnWeek(who)).toMatchObject({ status: 'ok' });
    expect(onAccount()).toEqual(['2026-12-23 אישי', '2026-12-24 אישי']);
  });

  it("a coach's draft nobody sent is not theirs: the club week goes", async () => {
    const who = w.runner('both', { is_academy: true });
    clubSent();
    w.plan(who, [3, 4], 'טיוטה', { status: 'draft' });
    await pushOwnWeek(who);
    expect(onAccount()).toEqual(['2026-12-23 מועדון', '2026-12-25 מועדון']);
  });

  it("whether the coach's week was given could not be read: nothing goes, not the club week in its place", async () => {
    const who = w.runner('both', { is_academy: true });
    clubSent();
    w.plan(who, [3, 4], 'טיוטה', { status: 'draft' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    delete (w.tables as Record<string, unknown>).weekly_plan_versions;
    expect(await pushOwnWeek(who)).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(onAccount()).toEqual([]);
  });

  it('left the academy: their old personal week no longer goes', async () => {
    const who = w.runner('left', { is_academy: false });
    clubSent();
    w.plan(who, [3, 4], 'אישי');
    await pushOwnWeek(who);
    expect(onAccount()).toEqual(['2026-12-23 מועדון', '2026-12-25 מועדון']);
  });

  it("the academy week wins over a week written by hand, and a hand-written one over the club's", async () => {
    const who = w.runner('both', { is_academy: true });
    clubSent();
    w.plan(who, [3], 'ביד', { status: 'draft' }, { manual: true });
    expect((await loadOwnWeek(who, WEEK)).plan!.parsed_workouts).toMatchObject({ manual: true });
    const own = w.plan(who, [3], 'אישי');
    expect((await loadOwnWeek(who, WEEK)).plan!.id).toBe(own);
  });

  it('a workout staff wrote by hand just now is the one their send puts on the watch', async () => {
    const who = w.runner('both', { is_academy: true });
    w.plan(who, [3], 'אישי');
    const hand = w.plan(who, [3], 'מרוץ', { status: 'draft' }, { manual: true });
    await pushOwnWeek(who, WEEK, { planId: hand });
    expect(onAccount()).toEqual(['2026-12-23 מרוץ']);
  });
});

describe('pace alarms on the week that goes by itself', () => {
  const target = () => [...garmin.account.values()].map((x) => x.target);
  it('only on an academy week priced for this trainee, with the academy setting on', async () => {
    const who = w.runner('t', { is_academy: true, group_id: null, academy_band_id: 'band' });
    w.plan(who, [4], 'אישי');
    await pushOwnWeek(who);
    expect(target()).toEqual(['pace.zone']);
    paceAlerts = false;
    await pushOwnWeek(who);
    expect(target()).toEqual(['no.target']);
  });
  it('never on a week with no band and no offset, and never on the club week', async () => {
    const who = w.runner('t', { is_academy: true, group_id: null });
    w.plan(who, [4], 'אישי');
    await pushOwnWeek(who);
    const both = w.runner('b', { is_academy: true, academy_band_id: 'band' });
    w.plan(null, [5], 'מועדון');
    await pushOwnWeek(both);
    expect(target()).toEqual(['no.target', 'no.target']);
  });
});
