// What comes off the watch, and how many stay on that day (`stays`), with `watch_second_workout` on for whoever asks.
// The real route over the real sender, a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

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
type Removed = { key: string; athletes: string[]; stays?: number | null };
const key = (n: number, day = 4) => `day-${day}-part-${n}-main`;
const part = (name: string, n: number, day = 4): Part => {
  const base = w.workout(day, name);
  return { ...base, partIndex: n, partKind: 'main', workoutKey: key(n, day), steps: [{ ...base.steps[0], durationValue: n * 4000 }] };
};
let plan = '';
const rows = () => w.tables.workout_deliveries;
const rowOf = (k: string, who: string) => rows().find((r) => r.athlete_id === who && r.workout_key === k)!;
const week = (workouts: object[]) => { w.tables.weekly_plans.find((p) => p.id === plan)!.parsed_workouts = { workouts }; };
const flags = (second: boolean) => {
  w.tables.feature_enablements = [['watch_send_preview', 'coach'], ...(second ? [['watch_second_workout', 'coach']] : [])].map(([feature, scope_id]) => ({ feature, scope_type: 'athlete', scope_id, enabled: true }));
};
const removed = async (): Promise<Removed[]> => (await (await GET(new Request(`http://x/api/watch/changes?planId=${plan}&detail=1`))).json()).removed;
const stays = async () => Object.fromEntries((await removed()).map((r) => [r.key, r.stays]));
let one: Part, two: Part, three: Part, friday: Part;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  w = watchWorld();
  w.runner('coach', { role: 'admin', garmin_auth: null });
  for (const id of ['p1', 'p2']) w.runner(id, { has_garmin: true });
  [one, two, three, friday] = [part('one', 1), part('two', 2), part('three', 3), part('friday', 1, 5)];
  const workouts = [one, two, three, friday];
  plan = w.plan(null, [], 'x', {}, { workouts });
  const athletes = ['p1', 'p2'].map((id) => ({ ...w.tables.athletes.find((a) => a.id === id), groups: w.tables.groups[0], pack: 'group1' }));
  await pushToAthletes(w.client as never, { id: 'v', plan_id: plan, week_start: WEEK, athlete_id: null, body: { workouts } } as never, athletes as never);
  expect(rows().filter((r) => r.status === 'success')).toHaveLength(8);
  flags(true);
});
afterEach(() => { vi.useRealTimers(); });

describe('how many stay', () => {
  it('two of three, one of three, and none', async () => {
    week([one, two, friday]);
    expect(await stays()).toEqual({ [key(3)]: 2 });
    week([one, friday]);
    expect(await stays()).toEqual({ [key(2)]: 1, [key(3)]: 1 });
    week([friday]);
    expect(await stays()).toEqual({ [key(1)]: 0, [key(2)]: 0, [key(3)]: 0 });
  });
  it('a draft that is not published says the same', async () => {
    const r = await (await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ planId: plan, workouts: [one, two, friday] }) }))).json();
    expect(r.removed.map((x: Removed) => [x.key, x.stays])).toEqual([[key(3), 2]]);
  });
  it('one that was moved to this day for everybody stays on it', async () => {
    for (const who of ['p1', 'p2']) rowOf(key(1, 5), who).workout_date = dateOf(4);
    week([friday]);
    expect(await stays()).toEqual({ [key(1)]: 1, [key(2)]: 1, [key(3)]: 1 });
  });
});

describe('not known, or not one number: null', () => {
  it('moved to this day for one of them only', async () => {
    rowOf(key(1, 5), 'p1').workout_date = dateOf(4);
    week([friday]);
    expect(await stays()).toEqual({ [key(1)]: null, [key(2)]: null, [key(3)]: null });
  });
  it.each([
    ['their own coach\'s week has something on that date', (): void => { w.delivery('p1', 'own', 4, { workout_key: 'mine' }); }],
    ['a one-day session', (): void => { w.delivery('p1', null, 4, { workout_key: `day:${dateOf(4)}` }); }],
    ['one that failed after Garmin took it', (): void => { w.delivery('p1', plan, 4, { workout_key: 'x', status: 'failed', garmin_workout_id: 'g-77', error_message: 'not scheduled' }); }],
    ['a send that is on its way', (): void => { w.delivery('p1', plan, 4, { workout_key: 'x', status: 'pending' }); }],
  ])('%s', async (_n, set) => {
    set(); week([friday]);
    expect(await stays()).toEqual({ [key(1)]: null, [key(2)]: null, [key(3)]: null });
  });
  it.each([
    ['one that failed before Garmin took it', { garmin_workout_id: null, error_message: 'refused' }],
    ['one that was taken off, and the send that replaced it failed', { garmin_workout_id: 'g-78', error_message: 'replaced by a push that then failed' }],
  ])('%s is not there: the number stands', async (_n, o) => {
    w.delivery('p1', plan, 4, { workout_key: 'x', status: 'failed', ...o }); week([friday]);
    expect(await stays()).toEqual({ [key(1)]: 0, [key(2)]: 0, [key(3)]: 0 });
  });
  it('something of another date changes nothing', async () => {
    w.delivery('p1', 'own', 5, { workout_key: 'mine' }); week([friday]);
    expect(await stays()).toEqual({ [key(1)]: 0, [key(2)]: 0, [key(3)]: 0 });
  });
  it('one of this week whose place is not known', async () => {
    // Moved here from Friday, and Friday is out of the week: it is not told as taken off this day.
    for (const who of ['p1', 'p2']) rowOf(key(1, 5), who).workout_date = dateOf(4);
    week([one, two]);
    expect(await stays()).toEqual({ [key(3)]: null });
  });
  it.each([
    ['another workout of this week', (): void => { w.delivery('p1', plan, 4, { workout_key: key(4) }); }],
    ['one it had, delivered again', (): void => { w.delivery('p1', plan, 4, { workout_key: key(1), created_at: '2099-01-01T00:00:00Z' }); }],
  ])('delivered between the two reads: %s', async (_n, arrive) => {
    week([one, two, friday]);
    expect(await stays()).toEqual({ [key(3)]: 2 });
    const from = w.client.from.bind(w.client);
    let asked = 0;
    w.client.from = ((t: string) => { if (t === 'workout_deliveries' && ++asked === 2) arrive(); return from(t); }) as never;
    expect(await stays()).toEqual({ [key(3)]: null });
    expect(asked).toBe(2);
  });
  it('an older delivery of the same workout is not a new one', async () => {
    week([one, two, friday]);
    w.delivery('p1', plan, 4, { workout_key: key(1), created_at: '2020-01-01T00:00:00Z' });
    expect(await stays()).toEqual({ [key(3)]: 2 });
  });
  it('the read of the others failed: the answer is there, without a number', async () => {
    week([one, two, friday]);
    const from = w.client.from.bind(w.client);
    let asked = 0;
    // The first read of the deliveries is the comparison's own.
    w.client.from = ((t: string) => { if (t === 'workout_deliveries' && ++asked > 1) throw new Error('timeout'); return from(t); }) as never;
    expect(await stays()).toEqual({ [key(3)]: null });
    expect(asked).toBeGreaterThan(1);
  });
});

it('off: no `stays`, and what is told is as before', async () => {
  flags(false);
  week([one, two, friday]);
  expect(await removed()).toEqual([]);
  week([friday]);
  const all = await removed();
  expect(all.map((r) => r.key).sort()).toEqual([key(1), key(2), key(3)]);
  expect(all.some((r) => 'stays' in r)).toBe(false);
});
