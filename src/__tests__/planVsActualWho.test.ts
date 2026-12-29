// Plan against actual, by whose plan it is: the pack that was run with, a pack that changed, a week of one's own, an easy week,
// an injury. The same run on the five screens that grade it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { easyWeekBlob } from '@/lib/plans/easy-week';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
vi.mock('@/lib/auth/self-or-staff', async (o) => (await import('./helpers/graded-run')).authMock(o as never));
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => g.reset());
const { km, times, workout, ran, set, byStep, byKm, plan, run, tables, ME, PACKS, WEEK } = g;

const ON = '100 on_target', MON = '2026-12-28', TUE = '2026-12-29', WED = '2026-12-30';
const PACE = [230, 245, 260];
const reps = (p: number) => workout(2, 'אינטרוולים 6×1000', [km('warmup', 2), times(6, km('interval', 1, p), km('recovery', 0.4)), km('cooldown', 2)], { distanceMinKm: 12.4 });
/** One workout, a pace for each of the three packs. */
const club = () => plan(Object.fromEntries(PACE.map((p, i) => [`group${i + 1}`, { workouts: [reps(p)] }])));
const ranReps = (sec: number) => run(`${TUE}T06:10`, byStep([ran(2, 338), ...set(6, ran(1, sec), ran(0.4, 410)), ran(2, 342)]));
/** The pack of each day, written on `written`. */
const packs = (written: string, ...days: Array<[from: string, pack: number]>) => days.forEach(([from_date, p], i) => tables().athlete_pack_history.push({ id: `h${i}`, athlete_id: ME, group_id: PACKS[p - 1], from_date, created_at: `${written}T01:00:0${i}Z` }));
const graded = async (id: string) => { await g.sync(); return g.verdict(id); };

describe('the pack', () => {
  it.each([[1, 230, ON], [2, 245, ON], [3, 260, ON], [2, 230, '88 too_fast'], [2, 260, '89 too_slow']])("pack %i, repeats run at %i", async (pack, sec, says) => {
    g.reset({ group_id: PACKS[pack - 1] }); club();
    expect(await graded(ranReps(sec))).toBe(says);
  });
  it('moved the day after: that run stays with the pack it was run in', async () => {
    g.reset({ group_id: PACKS[2] }); packs(WED, ['2000-01-01', 1], [WED, 3]); club();
    expect(await graded(ranReps(230))).toBe(ON);
  });
  it('placed in a pack in the middle of the week, from none', async () => {
    g.reset({ group_id: PACKS[2] }); packs(MON, [MON, 3]); club();
    expect(await graded(ranReps(260))).toBe(ON);
  });
  it('in no pack: by the pack whose paces were run', async () => {
    g.reset({ group_id: null, is_academy: false }); club();
    const id = ranReps(245);
    expect(await graded(id)).toBe(ON);
    expect((await g.feedOf(id))?.matchedLane).toBe(2);
  });
});

describe('a plan of one\'s own', () => {
  const six = () => run(`${TUE}T06:10`, byKm([ran(6, 340)]));
  it("a week of one's own beside the club's", async () => {
    club(); plan([workout(2, 'ריצה קלה', [km('active', 6)])], { athlete_id: ME });
    const id = six();
    expect(await graded(id)).toBe(ON);
    expect(await g.doneOn(TUE)).toEqual({ coach: id, academy: id });
  });
  it('an easy week (a club runner; joining the academy ends it): the easy run and not the repeats', async () => {
    g.reset({ is_academy: false });
    const theClub = club(), blob = tables().weekly_plans.find((p) => p.id === theClub)!.parsed_workouts;
    plan(easyWeekBlob(blob, WEEK, MON, { days: { 2: 35, 4: 35, 6: 40 }, from: MON, checkOn: '2027-01-03' } as never) as never, { athlete_id: ME, original_input: 'easy-week' });
    const id = six();
    expect(await graded(id)).toBe(ON);
    expect((await g.grid()).weeks[0].adh.workouts.find((w) => w.date === TUE)).toMatchObject({ name: 'ריצה קלה', completed: true, actual: { id } });
  });
  it('injured, and ran the workout: graded as any other', async () => {
    g.reset({ availability: 'injured' }); club();
    expect(await graded(ranReps(230))).toBe(ON);
  });
});

// What is not right today, held as it is: mending it changes a score people already see, so it waits for the owner.
describe('today', () => {
  it('the runner said it was with pack 3: only the feed and the run page listen', async () => {
    g.reset({ group_id: PACKS[1] }); club();
    const id = ranReps(260);
    await g.sync();
    Object.assign(tables().activity_plan_matches[0], { ran_lane: 3, resolved_lane: 3, lane_source: 'manual' });
    expect(await g.verdict(id)).toBe(`feed + run page: ${ON} | opened run + many runs + academy week: 89 too_slow`);
  });
  it("moved from pack 1 to 3 on the day of the run: the academy's week stays with the pack the week began in", async () => {
    g.reset({ group_id: PACKS[2] }); packs(TUE, ['2000-01-01', 1], [TUE, 3]); club();
    expect(await graded(ranReps(260))).toBe(`feed + run page + opened run + many runs: ${ON} | academy week: 54 too_slow`);
  });
  it("a race that staff wrote into the club's week: matched to the club's workout, and graded by it on two screens and in the academy's week", async () => {
    plan([workout(2, 'טמפו', [km('active', 12, 230)])]);
    plan({ workouts: [workout(2, 'מרוץ 10', [km('active', 10, 225)])], manual: true, personalDays: [2] } as never, { athlete_id: ME, status: 'draft' });
    const id = run(`${TUE}T08:00`, byKm([ran(10, 223)]));
    expect(await graded(id)).toBe(`feed + run page: ${ON} | opened run + many runs + academy week: 96 too_short`);
    expect((await g.grid()).weeks[0].adh.workouts.find((w) => w.date === TUE)).toMatchObject({ name: 'מרוץ 10', completed: true });
  });
});
