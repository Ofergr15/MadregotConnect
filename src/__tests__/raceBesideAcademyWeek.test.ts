// Staff wrote a race for a trainee: a row of its own, holding the club's week with the race's day in it. Their coach's
// saves and sends are of the academy week, whichever of the two was written last.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'coach' }, pair: { isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }),
}));

const { savePersonalWorkout } = await import('@/lib/plans/personal-week');
const { pushOwnWeek } = await import('@/lib/watch/own-week');
const { loadPlanBasis, loadTraineeWeeks } = await import('@/lib/academy/book-server');
const { reresolveFuturePlans, weekCounts, writeWeek } = await import('@/lib/academy/coach-tools-server');
const { unpublish, writeIndividualWeek } = await import('@/lib/plan-builder/server');
const { saveWeekPlanRow } = await import('@/lib/plans/save-week');
const { POST: resend } = await import('@/app/api/academy/dispatch/resend/route');

const FRI = dateOf(5);
const row = (id: string) => w.tables.weekly_plans.find((p) => p.id === id)!;
const mine = () => w.tables.weekly_plans.filter((p) => p.athlete_id === 'a');
const names = (id: string) => (row(id).parsed_workouts as { workouts: Array<{ name: string }> }).workouts.map((x) => x.name);
const sendAgain = () => resend(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: 'a', weekStart: WEEK }) }) as never);

let race = ''; let before = '';
/** The race is as staff wrote it: the row, and its mark. */
const raceStands = () => { expect(JSON.stringify(row(race))).toBe(before); expect((row(race).parsed_workouts as { manual?: boolean }).manual).toBe(true); };
/** `at`: when the race was written; the academy week is from 12-19. */
async function writeRace(at: string) {
  race = (await savePersonalWorkout(w.client as never, 'a', FRI, w.workout(0, 'מרוץ') as never)).planId;
  row(race).created_at = at;
  before = JSON.stringify(row(race));
  await pushOwnWeek('a', WEEK, { planId: race, date: FRI });
  expect(onAccount()).toEqual([`${FRI} מרוץ`]);
}
/** What the day plan does: read the week, put one day in it, write it back. */
async function planDay(day: number, name: string) {
  const week = (await loadTraineeWeeks(w.client as never, ['a'], WEEK, { orThrow: true })).a!;
  const out = await writeIndividualWeek(w.client as never, {
    athleteId: 'a', weekStart: WEEK, status: 'pushed', planId: week.planId,
    parsed: { workouts: [...week.workouts, w.workout(day, name)] } as never,
  });
  expect(out.error).toBeNull();
  return out.planId!;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld();
  w.runner('a', { is_academy: true });
  w.plan(null, [2, 4, 6], 'מועדון');
});
afterEach(() => { vi.useRealTimers(); });

describe.each([['the race first', '2026-12-18T00:00:00Z'], ['the academy week first', '2026-12-22T00:00:00Z']])('%s', (_, at) => {
  let own = '';
  beforeEach(async () => { own = w.plan('a', [4, 5], 'אישי'); await writeRace(at); });

  it("the coach plans another day: it goes into the academy week", async () => {
    expect(await planDay(3, 'חדש')).toBe(own);
    expect(names(own).sort()).toEqual(['אישי', 'אישי', 'חדש']);
    expect(mine()).toHaveLength(2);
    raceStands();
  });

  it('copy week, missed week and the builder, which look the row up themselves: the same', async () => {
    expect(await writeWeek(w.client as never, { athleteId: 'a', weekStart: WEEK, workouts: [w.workout(3, 'חדש')] as never, pushDays: [], enteredBy: null })).toMatchObject({ status: 'saved' });
    expect(names(own)).toEqual(['חדש']);
    expect(await weekCounts(w.client as never, ['a'], [WEEK])).toEqual({ a: { [WEEK]: 1 } });
    raceStands();
  });

  it("the website's save: the same", async () => {
    const out = await saveWeekPlanRow(w.client as never, { weekStart: WEEK, athleteId: 'a', parsed: { workouts: [w.workout(3, 'חדש')] }, status: 'draft', by: null, kind: 'pwa' });
    expect(out).toMatchObject({ existed: true, error: null, data: { id: own } });
    expect(names(own)).toEqual(['חדש']);
    raceStands();
  });

  it('"send again": the academy week, never the club\'s days, and the race keeps its day', async () => {
    expect((await sendAgain()).status).toBe(200);
    expect(onAccount()).toEqual([`${dateOf(4)} אישי`, `${FRI} מרוץ`]);
    raceStands();
  });

  it('a pace update: the academy week alone is priced again', async () => {
    const out = await reresolveFuturePlans(w.client as never, { athleteId: 'a', fromWeek: WEEK, thresholdSec: 270, target: { reps: -5 } });
    expect(out).toMatchObject({ weeks: [WEEK], failed: 0 });
    expect(names(own)).toEqual(['אישי', 'אישי']);
    raceStands();
  });

  it('taken back: the academy week is, and the race is not touched', async () => {
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: own, state: 'published', week_start: WEEK, athlete_id: 'a', version: 1, body: { workouts: [] }, published_at: '2026-12-19T00:00:00Z', source: null });
    expect(await unpublish(w.client as never, WEEK, 'a')).toBe(true);
    expect(row(own).status).toBe('draft');
    raceStands();
  });
});

describe('only a race, no academy week yet', () => {
  beforeEach(() => writeRace('2026-12-22T00:00:00Z'));

  it('the coach plans a day: a new academy week is made, not the race\'s row', async () => {
    const id = await planDay(3, 'חדש');
    expect(id).not.toBe(race);
    expect(names(id)).toEqual(['חדש']);
    expect(mine()).toHaveLength(2);
    raceStands();
  });

  it("the website's save: the same", async () => {
    const out = await saveWeekPlanRow(w.client as never, { weekStart: WEEK, athleteId: 'a', parsed: { workouts: [w.workout(3, 'חדש')] }, status: 'draft', by: null, kind: 'pwa' });
    expect(out.existed).toBe(false);
    expect(mine()).toHaveLength(2);
    raceStands();
  });

  it('"send again": there is no academy week to send, and the watch stays as it is', async () => {
    const res = await sendAgain();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no-plan' });
    expect(onAccount()).toEqual([`${FRI} מרוץ`]);
  });

  it("the academy's screens don't take the row for their coach's week", async () => {
    expect((await loadPlanBasis(w.client as never, 'a', WEEK, 280)).fromClub).toBe(true);
  });
});
