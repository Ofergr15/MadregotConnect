// The packs do not always train on the same days. Which day is missing from a runner's watch, and which
// squares the coach sees, come from the runner's own pack, not from pack 1. Synthetic people, in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: 'r3' } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));

const { missingForAthletes } = await import('@/lib/watch/missing');
const { planWatchStatus } = await import('@/lib/plans/watch-status');
const { GET } = await import('@/app/api/my-watch/route');

const missing = async (id: string) => (await missingForAthletes([w.tables.athletes.find((a) => a.id === id)! as never], WEEK, dateOf(3), w.client as never)).get(id)!;
const FAILED = { status: 'failed', garmin_workout_id: null, error_message: '429' };
const week = (...packs: number[][]) => {
  const blob = Object.fromEntries(packs.map((days, i) => [`group${i + 1}`, { workouts: days.map((d) => w.workout(d, 'מועדון')) }]));
  const id = w.plan(null, [], '', { parsed_workouts: blob });
  w.runner('sent'); w.delivery('sent', id, 4);
  return id;
};
const noGroups = () => { const from = w.client.from.bind(w.client); w.client.from = ((t: string) => from(t === 'groups' ? 'not_readable' : t)) as never; };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); });
afterEach(() => vi.useRealTimers());

describe("the days are the runner's own pack's", () => {
  it('missing: pack 3 trains on Friday and Saturday, pack 1 on Thursday', async () => {
    week([4], [4, 5], [5, 6]);
    for (const n of [1, 2, 3]) w.runner(`r${n}`, { group_id: `g${n}` });
    expect((await missing('r1')).missing).toEqual([dateOf(4)]);
    expect((await missing('r2')).missing).toEqual([dateOf(4), dateOf(5)]);
    expect((await missing('r3')).missing).toEqual([dateOf(5), dateOf(6)]);
  });

  it("the coach's squares: a failed send is red on their own days", async () => {
    const id = week([4], [4, 5], [5, 6]);
    w.runner('r3', { group_id: 'g3' }); w.delivery('r3', id, 0, FAILED);
    const s = await planWatchStatus(id, WEEK);
    expect(s.runners.find((r) => r.athleteId === 'r3')!.days).toEqual(['none', 'none', 'none', 'none', 'none', 'failed', 'failed']);
    expect(s.planDays).toEqual([4]);
  });

  it('a pack whose week was not written waits for nothing', async () => {
    const id = week([4], [4], []);
    w.runner('r3', { group_id: 'g3' });
    expect((await missing('r3')).expected).toEqual([]);
    expect((await planWatchStatus(id, WEEK)).notSent).toEqual([]);
  });

  it("packs that were not read: an error when their days differ, and no matter when they don't", async () => {
    week([4], [4], [5]); w.runner('r3', { group_id: 'g3' }); noGroups();
    await expect(missing('r3')).rejects.toBeTruthy();
    w = watchWorld(); week([4], [4], [4]); w.runner('r3', { group_id: 'g3' }); noGroups();
    expect((await missing('r3')).missing).toEqual([dateOf(4)]);
  });

  it('GET my-watch: packs that were not read leave what is on the watch, and "missing" is not known', async () => {
    const id = week([4], [4], [4, 5]); w.runner('r3', { group_id: 'g3' }); w.delivery('r3', id, 4);
    const get = async () => { const r = await GET(new Request('http://x/api/my-watch')); return { status: r.status, body: await r.json() }; };
    expect((await get()).body).toMatchObject({ onWatch: [dateOf(4)], missing: { missing: [dateOf(5)] } });
    noGroups();
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ hasPlan: true, garminConnected: true, onWatch: [dateOf(4)], missing: null });
    expect(Object.keys(body.days)).toEqual([dateOf(4)]);
  });
});
