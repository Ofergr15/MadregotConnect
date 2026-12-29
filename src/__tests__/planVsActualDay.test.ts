// Plan against actual, by the day the run was on and how it was recorded: the score on the five screens that grade a run,
// the workout it is matched to, and which run the coach's grid and the academy's week call that day done by.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
vi.mock('@/lib/auth/self-or-staff', async (o) => (await import('./helpers/graded-run')).authMock(o as never));
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => g.reset());
const { km, times, workout, ran, set, byStep, byKm, plan, run, tables } = g;

const ON = '100 on_target';
const MON = '2026-12-28', TUE = '2026-12-29', WED = '2026-12-30', THU = '2026-12-31';
const easy = (day: number, n: number, more: g.Row = {}) => workout(day, 'ריצה קלה', [km('active', n)], more);
const reps = (day: number) => workout(day, 'אינטרוולים 6×1000', [km('warmup', 2, [330, 350]), times(6, km('interval', 1, [230, 236]), km('recovery', 0.4)), km('cooldown', 2, [330, 350])], { distanceMinKm: 12.4 });
const REPS = byStep([ran(2, 338), ...set(6, ran(1, 233), ran(0.4, 410)), ran(2, 342)]);
const slow = (n: number) => byKm([ran(n, 330)]);
const NO_LAPS = { activity_type: 'treadmill_running', average_pace: null };

interface Case {
  /** Puts the plan and the runs, and names the runs. */
  put: () => Record<string, string>;
  /** Per run: the day of the workout it is matched to, and what the screens say. */
  says: Record<string, [day: number | null, verdict: string]>;
  /** Per date: the run it is done by on both screens, null = not done. */
  done: Record<string, string | null>;
}
async function answers(c: Case) {
  const runs = c.put(), name = (id: string | null) => Object.keys(runs).find((k) => runs[k] === id) ?? null;
  await g.sync();
  const says: Record<string, unknown> = {}, done: Record<string, unknown> = {};
  for (const k of Object.keys(runs)) says[k] = [g.dayMatched(runs[k]), await g.verdict(runs[k])];
  for (const d of Object.keys(c.done)) { const x = await g.doneOn(d), [coach, academy] = [name(x.coach), name(x.academy)]; done[d] = coach === academy ? coach : { coach, academy }; }
  return { says, done };
}

const RIGHT: Record<string, Case> = {
  'a day early': { put: () => { plan([reps(2), easy(3, 8)]); return { a: run(`${MON}T06:10`, REPS) }; }, says: { a: [2, ON] }, done: { [MON]: null, [TUE]: 'a' } },
  'a day late': { put: () => { plan([reps(2), easy(4, 8)]); return { a: run(`${WED}T06:10`, REPS) }; }, says: { a: [2, ON] }, done: { [TUE]: 'a', [WED]: null } },
  "a day late, but that day's own workout fits it": { put: () => { plan([reps(2), easy(3, 12.4)]); return { a: run(`${WED}T06:10`, REPS) }; }, says: { a: [3, ON] }, done: { [TUE]: null, [WED]: 'a' } },
  'two days late: not that workout': { put: () => { plan([reps(2)]); return { a: run(`${THU}T06:10`, REPS) }; }, says: { a: [null, 'no score'] }, done: { [TUE]: null, [THU]: null } },
  'nothing was planned': { put: () => { plan([easy(0, 6)]); return { a: run(`${TUE}T06:10`, slow(15)) }; }, says: { a: [null, 'no score'] }, done: { '2026-12-27': null, [TUE]: null } },
  'treadmill with a distance': { put: () => { plan([easy(2, 10)]); return { a: run(`${TUE}T06:10`, slow(10), { activity_type: 'treadmill_running' }) }; }, says: { a: [2, ON] }, done: { [TUE]: 'a' } },
  'repeats saved without laps: done, not graded': { put: () => { plan([reps(2)]); return { a: run(`${TUE}T06:10`, [], { distance: 12400, duration: 3600, moving_duration: 3600, average_pace: 290 }) }; }, says: { a: [2, 'no score'] }, done: { [TUE]: 'a' } },
  'ten to midnight: that day': { put: () => { plan([easy(2, 10), easy(3, 10)]); return { a: run(`${TUE}T23:50`, slow(10)) }; }, says: { a: [2, ON] }, done: { [TUE]: 'a', [WED]: null } },
  'ten past midnight: the new day': { put: () => { plan([easy(2, 10), easy(3, 10)]); return { a: run(`${WED}T00:10`, slow(10)) }; }, says: { a: [3, ON] }, done: { [TUE]: null, [WED]: 'a' } },
  'over new year': { put: () => { plan([easy(4, 10), easy(5, 14)]); return { a: run(`${THU}T23:20`, slow(10)), b: run('2027-01-01T07:00', slow(14)) }; }, says: { a: [4, ON], b: [5, ON] }, done: { [THU]: 'a', '2027-01-01': 'b' } },
  'over the end of the week': { put: () => { plan([easy(6, 10)]); plan([easy(0, 14)], { week_start_date: '2027-01-03' }); return { a: run('2027-01-02T23:30', slow(10)), b: run('2027-01-03T07:00', slow(14)) }; }, says: { a: [6, ON], b: [0, ON] }, done: { '2027-01-02': 'a', '2027-01-03': 'b' } },
  'the night the clock goes back': { put: () => { plan([easy(0, 10)], { week_start_date: '2026-10-25' }); return { a: run('2026-10-25T01:30', slow(10)) }; }, says: { a: [0, ON] }, done: { '2026-10-25': 'a' } },
  'the night the clock goes forward': { put: () => { plan([easy(5, 10)], { week_start_date: '2026-03-22' }); return { a: run('2026-03-27T02:30', slow(10)) }; }, says: { a: [5, ON] }, done: { '2026-03-27': 'a' } },
};
describe('the day and the recording', () => {
  it.each(Object.entries(RIGHT))('%s', async (_, c) => { expect(await answers(c)).toEqual({ says: c.says, done: c.done }); });

  it('a run saved in two files, once the pieces are on: one run and one score', async () => {
    tables().feature_enablements.push({ feature: 'athlete_workout_pieces', scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-20T00:00:00Z' });
    expect(await answers({ put: () => { plan([easy(2, 12)]); return { a: run(`${TUE}T06:10`, slow(7)), b: run(`${TUE}T06:52`, slow(5)) }; }, says: {}, done: { [TUE]: null } }))
      .toEqual({ says: { a: [2, ON], b: [null, 'no score'] }, done: { [TUE]: 'a' } });
  });
});

const phone = (n: number) => byKm([ran(n, 293)]);
const AM = { partIndex: 1, partKind: 'morning' }, PM = { partIndex: 2, partKind: 'evening' };
const twoADay = () => plan([easy(2, 8, AM), workout(2, 'ערב', [km('active', 5)], PM)]);
/** What is not right today, held as it is: mending it changes a score or a mark people already see, so it waits for the owner. */
const TODAY: Record<string, Case> = {
  "two workouts on one day: the academy's week has only the first (until SECOND_WORKOUT_FROM)": {
    put: () => { twoADay(); return { a: run(`${TUE}T06:10`, slow(8)), b: run(`${TUE}T18:10`, slow(5)) }; },
    says: { a: [2, ON], b: [2, `feed + run page + opened run + many runs: ${ON} | academy week: no score`] }, done: { [TUE]: 'a' },
  },
  "only the second workout of the day was run: the academy's week grades it against the first (until SECOND_WORKOUT_FROM)": {
    put: () => { twoADay(); return { b: run(`${TUE}T18:10`, slow(5)) }; },
    says: { b: [2, `feed + run page + opened run + many runs: ${ON} | academy week: 50 too_short`] }, done: { [TUE]: 'b' },
  },
  "strength and an easy run on one day: the academy's week has no score for the run": {
    put: () => { plan([workout(2, 'אימון כוח', []), easy(2, 6)]); return { a: run(`${TUE}T06:10`, slow(6)) }; },
    says: { a: [2, `feed + run page + opened run + many runs: ${ON} | academy week: no score`] }, done: { [TUE]: 'a' },
  },
  'a strength day: a run marks it done, and the strength session does not': {
    put: () => { plan([workout(2, 'אימון כוח', [])]); return { a: run(`${TUE}T06:10`, slow(6)), s: run(`${TUE}T18:10`, [], { activity_type: 'strength_training', average_pace: null }) }; },
    says: { a: [2, 'no score'], s: [null, 'no score'] }, done: { [TUE]: 'a' },
  },
  'a run saved in two files, the pieces off: the first is graded alone, on three screens': {
    put: () => { plan([easy(2, 12)]); return { a: run(`${TUE}T06:10`, slow(7)), b: run(`${TUE}T06:52`, slow(5)) }; },
    says: { a: [null, 'feed + run page + academy week: 41 too_short | opened run + many runs: no score'], b: [null, 'no score'] }, done: { [TUE]: 'a' },
  },
  'the warm-up in a file of its own: the repeats are short, on three screens': {
    put: () => { plan([reps(2)]); return { w: run(`${TUE}T06:00`, slow(2)), a: run(`${TUE}T06:15`, byStep(set(6, ran(1, 233), ran(0.4, 410)))) }; },
    says: { w: [null, 'no score'], a: [null, 'feed + run page + academy week: 89 too_short | opened run + many runs: no score'] }, done: { [TUE]: 'a' },
  },
  "one run from the watch and the phone: the phone's copy has a score of its own on two screens": {
    put: () => { plan([reps(2)]); return { phone: run(`${TUE}T06:10`, phone(12.3), { source: 'strava' }), watch: run(`${TUE}T06:11`, REPS) }; },
    says: { watch: [2, ON], phone: [null, 'feed + run page: 32 mixed | opened run + many runs + academy week: no score'] }, done: { [TUE]: 'watch' },
  },
  "one run from the watch and the phone, the phone's as long: the match is on the phone's, which has a score of its own on four screens": {
    put: () => { plan([reps(2)]); return { phone: run(`${TUE}T06:10`, phone(12.4), { source: 'strava' }), watch: run(`${TUE}T06:11`, REPS) }; },
    says: { watch: [null, ON], phone: [2, 'feed + run page + opened run + many runs: 32 mixed | academy week: no score'] }, done: { [TUE]: 'watch' },
  },
  'treadmill with no distance: done, and graded as nothing run (until the treadmill switch)': {
    put: () => { plan([easy(2, 10)]); return { a: run(`${TUE}T06:10`, [], { ...NO_LAPS, duration: 3300, moving_duration: 3300 }) }; },
    says: { a: [2, '0 too_short'] }, done: { [TUE]: 'a' },
  },
};
describe('today', () => {
  it.each(Object.entries(TODAY))('%s', async (_, c) => { expect(await answers(c)).toEqual({ says: c.says, done: c.done }); });
});
