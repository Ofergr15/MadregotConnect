// A day of two workouts of which one was taken out of the week: "update the watches" says it, with `watch_second_workout` on for whoever asks.
// The real route over the real sender, a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/plan-builder/message-approval', () => ({ messageApproval: async () => ({}) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/auth/require-content-staff', () => ({ requireContentStaff: async () => ({ denied: null, email: '', athleteId: 'coach', isAdmin: true }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
const { GET, POST } = await import('@/app/api/watch/changes/route');
const { pushToAthletes } = await import('@/lib/plan-builder/server');

type Part = ReturnType<ReturnType<typeof watchWorld>['workout']> & { partIndex: number; partKind: string };
type Answer = { days: Array<{ key: string; date: string; stale: string[] }>; staleAthletes: string[]; removed?: Array<{ key: string; date: string; dayOfWeek: number; athletes: string[]; was: { name: string } | null }>; holders?: number };
const FIRST = 'day-4-part-1-main', SECOND = 'day-4-part-2-main';
const part = (name: string, n: number, metres = n * 4000, day = 4): Part => {
  const base = w.workout(day, name);
  return { ...base, partIndex: n, partKind: 'main', workoutKey: `day-${day}-part-${n}-main`, steps: [{ ...base.steps[0], durationValue: metres }] };
};
let plan = '';
const rows = () => w.tables.workout_deliveries;
const rowOf = (key: string, who = 'p1') => rows().find((r) => r.athlete_id === who && r.workout_key === key)!;
const week = (workouts: object[]) => { w.tables.weekly_plans.find((p) => p.id === plan)!.parsed_workouts = { workouts }; };
const flags = (second: boolean, who = 'coach') => {
  w.tables.feature_enablements = [['watch_send_preview', 'coach'], ...(second ? [['watch_second_workout', who]] : [])].map(([feature, scope_id]) => ({ feature, scope_type: 'athlete', scope_id, enabled: true }));
};
const get = async (q = '&detail=1'): Promise<Answer> => (await GET(new Request(`http://x/api/watch/changes?planId=${plan}${q}`))).json();
const gone = async () => (await get()).removed!.map((r) => [r.key, r.date, r.was?.name, [...r.athletes].sort().join()]);
const ALL = 'p1,p2,p3';
let one: Part, two: Part, friday: Part;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  w.runner('coach', { role: 'admin', garmin_auth: null });
  for (const [i, id] of ['p1', 'p2', 'p3'].entries()) w.runner(id, { group_id: `g${i + 1}`, has_garmin: true });
  [one, two, friday] = [part('one', 1), part('two', 2), part('friday', 1, 6000, 5)];
  plan = w.plan(null, [], 'x', {}, { workouts: [one, two, friday] });
  const athletes = ['p1', 'p2', 'p3'].map((id, i) => ({ ...w.tables.athletes.find((a) => a.id === id), groups: w.tables.groups[i], pack: `group${i + 1}` }));
  await pushToAthletes(w.client as never, { id: 'v', plan_id: plan, week_start: WEEK, athlete_id: null, body: { workouts: [one, two, friday] } } as never, athletes as never);
  expect(rows().filter((r) => r.status === 'success').map((r) => r.workout_key).sort()).toEqual([FIRST, FIRST, FIRST, SECOND, SECOND, SECOND, ...[1, 2, 3].map(() => 'day-5-part-1-main')]);
  flags(true);
});
afterEach(() => { vi.useRealTimers(); });

describe('one of two on a day was taken out of the week', () => {
  it('the second: it is told, of everybody who has it, and the first is up to date', async () => {
    week([one, friday]);
    const r = await get();
    expect(r).toMatchObject({ days: [], staleAthletes: [], holders: 3 });
    expect(r.removed).toMatchObject([{ key: SECOND, date: dateOf(4), dayOfWeek: 4, was: { name: 'two' } }]);
    expect(await gone()).toEqual([[SECOND, dateOf(4), 'two', ALL]]);
  });
  it('the first, and the second kept its own key', async () => {
    week([two, friday]);
    expect(await gone()).toEqual([[FIRST, dateOf(4), 'one', ALL]]);
  });
  it('an edit that is not published yet says the same', async () => {
    const r = await (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId: plan, workouts: [one, friday] }) }))).json() as Answer;
    expect(r.removed!.map((x) => x.key)).toEqual([SECOND]);
  });
  it('the one that is left was edited too: both are told', async () => {
    week([part('one', 1, 7000), friday]);
    expect((await get()).days.map((d) => d.key)).toEqual([FIRST]);
    expect(await gone()).toEqual([[SECOND, dateOf(4), 'two', ALL]]);
  });
  it('two alike: the one that is over is told', async () => {
    for (const r of rows().filter((x) => x.workout_key === SECOND)) r.workout_data = rowOf(FIRST, r.athlete_id as string).workout_data;
    week([one, friday]);
    expect((await gone()).map((x) => x[0])).toEqual([SECOND]);
  });
  it('only says it: the answer takes nothing off a watch and changes no row', async () => {
    week([one, friday]);
    const was = JSON.stringify([onAccount(), rows()]);
    await get();
    expect(JSON.stringify([onAccount(), rows()])).toBe(was);
  });
});

describe('not sure = as before: it is not told as taken out', () => {
  const SAME: Array<[string, () => void]> = [
    ['the second took the place, and the key, of the first', () => week([{ ...two, partIndex: 1, workoutKey: FIRST }, friday])],
    ['the same, and it was edited', () => week([{ ...part('two', 1, 9999), workoutKey: FIRST }, friday])],
    ['the one that is left has a key no watch has', () => week([{ ...one, workoutKey: 'day-4-part-1-single', partKind: 'single' }, friday])],
    ['the one that is left has another name and other steps now', () => week([part('new', 1, 7000), friday])],
    ['the two had one name, and the one that is left was edited', () => {
      for (const r of rows().filter((x) => x.workout_key === SECOND)) r.workout_data = { ...(r.workout_data as object), workoutName: (rowOf(FIRST).workout_data as { workoutName: string }).workoutName };
      week([part('one', 1, 7000), friday]);
    }],
    ['the one that is left did not reach the watch', () => { for (const r of rows().filter((x) => x.workout_key === FIRST)) r.status = 'failed'; week([one, friday]); }],
    ['the one that is left stands on another day for them', () => { for (const r of rows().filter((x) => x.workout_key === FIRST)) r.workout_date = dateOf(6); week([one, friday]); }],
    ['the one that is over is of another day, moved here for them', () => { for (const r of rows().filter((x) => x.workout_key === SECOND)) r.workout_key = 'day-2-part-1-main'; week([one, friday]); }],
    ['the one that is over only waits for the iPhone', () => { for (const r of rows().filter((x) => x.workout_key === SECOND)) r.workout_data = { queued: true }; week([one, friday]); }],
  ];
  it.each(SAME)('%s', async (_n, set) => { set(); expect(await gone()).toEqual([]); });
  it('each runner by what is on theirs', async () => {
    rowOf(FIRST, 'p2').status = 'failed'; week([one, friday]);
    expect(await gone()).toEqual([[SECOND, dateOf(4), 'two', 'p1,p3']]);
  });
  it('the switch is of whoever asks, and one that was not read is off', async () => {
    week([one, friday]);
    flags(true, 'p1'); expect(await gone()).toEqual([]);
    flags(true);
    const from = w.client.from.bind(w.client);
    let asked = 0;
    // The first read of the switches is the preview's own; the second workout's is the one that fails.
    w.client.from = ((t: string) => { if (t === 'feature_enablements' && ++asked > 1) throw new Error('timeout'); return from(t); }) as never;
    expect(await gone()).toEqual([]);
    expect(asked).toBeGreaterThan(1);
  });
  it('a day with both, and a day left with none, are as before', async () => {
    expect(await gone()).toEqual([]);
    week([one, two]);
    expect((await gone()).map((x) => x[0])).toEqual(['day-5-part-1-main']);
  });
});

it('off: the same answers as on the commit before this one', async () => {
  flags(false);
  const answers: unknown[] = [];
  const say = async (list: object[]) => { week(list); answers.push(await get(), await get(''), await (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId: plan, workouts: list }) }))).json()); };
  for (const list of [[one, two, friday], [one, friday], [two, friday], [part('one', 1, 7000), friday], [friday], [one, two], [], [{ ...two, workoutKey: FIRST }]]) await say(list);
  expect((answers as Answer[]).filter((a) => a.removed?.length).flatMap((a) => a.removed!.map((r) => r.key)).filter((k) => k === SECOND)).toHaveLength(4);   // only where the day is empty
  if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(process.env.OFF_ANSWER, JSON.stringify([answers, onAccount()]));
});
