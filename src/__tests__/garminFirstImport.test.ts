// 25.12: what the Garmin sync stores of an account's list, and in which order, when there is a lot of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listed = { activityId: number; activityName: string; activityType: string; startTimeLocal: string; distance: number; duration: number };
const h = vi.hoisted(() => ({
  listed: [] as unknown[], stored: [] as Array<Record<string, unknown>>, built: [] as number[], streams: [] as number[],
  duringBuild: null as null | ((id: number) => Promise<void>), badColumn: null as string | null, tries: 0,
  refuses: {} as Record<number, string>, traceFails: false,
}));
const spies = vi.hoisted(() => ({ athlete: vi.fn(), teammates: vi.fn(), feedback: vi.fn(), shoe: vi.fn(), badges: vi.fn(), records: vi.fn(), challenges: vi.fn(), synced: vi.fn() }));

vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async getActivities() { return h.listed; }
    async getActivityFull(id: number) { h.built.push(id); await h.duringBuild?.(id); return null; }
    async getActivityTrace() { return { gpsPoints: [], stream: { sampleCount: 1, series: { t: [0], d: [0] } } }; }
  },
}));
vi.mock('@/lib/activity-dedup', async (o) => ({ ...(await o<object>()), findCrossSourceDuplicate: async () => null }));
vi.mock('@/lib/providers/health', async (o) => ({ ...(await o<object>()), markProviderSynced: spies.synced, markProviderAuthFailed: vi.fn() }));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], garminProfileFields: async () => ({}) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: spies.athlete, notifyTeammatesOfActivity: spies.teammates }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: spies.feedback }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ matchAthleteActivities: async () => ({ matched: 0, plans: 0 }) }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: spies.badges }));
vi.mock('@/lib/prs/new-record-alert', () => ({ notifyNewRecords: spies.records }));
vi.mock('@/lib/challenges/engine', () => ({ checkAndAwardChallenges: spies.challenges }));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: spies.shoe }));
vi.mock('@/lib/youth/no-gps-store', async (o) => ({ ...(await o<object>()), youthGpsStoreGuard: async () => () => false }));
vi.mock('@/lib/activities/strength-sync', () => ({ syncGarminStrength: async () => null }));
vi.mock('@/lib/garmin/stream-store', () => ({ saveActivityStream: async (_s: unknown, a: { garminActivityId: number }) => { if (h.traceFails) throw new Error('storage'); h.streams.push(a.garminActivityId); return true; } }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }), resolveVerifiedCaller: async () => ({ user: null }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      let write: Array<Record<string, unknown>> | null = null;
      for (const m of ['select', 'eq', 'or', 'not', 'neq', 'order', 'in', 'is', 'update', 'returns']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null, error: null });
      q.upsert = (rows: Array<Record<string, unknown>>) => { write = rows; return q; };
      q.then = (res: (v: unknown) => unknown) => {
        if (table === 'athletes') return Promise.resolve({ data: [{ id: 'ath', name: 'A', garmin_auth: { email: 'x' }, active_shoe_id: 'shoe' }], error: null }).then(res);
        if (table !== 'athlete_activities') return Promise.resolve({ data: [], error: null }).then(res);
        if (!write) return Promise.resolve({ data: h.stored.map((r) => ({ garmin_activity_id: r.garmin_activity_id })), error: null }).then(res);
        h.tries++;
        if (h.badColumn && write.some((r) => h.badColumn! in r)) return Promise.resolve({ data: null, error: { code: '42703', message: `column "${h.badColumn}" does not exist` } }).then(res);
        const no = h.refuses[write[0].garmin_activity_id as number];
        if (no != null) return Promise.resolve({ data: null, error: { code: no, message: 'Failing row contains (SECRET-START)' } }).then(res);
        h.stored.push(...write);
        return Promise.resolve({ data: write.map((r) => ({ id: `row-${r.garmin_activity_id}`, garmin_activity_id: r.garmin_activity_id })), error: null }).then(res);
      };
      return q;
    },
  }),
}));

const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
const sync = async (body: object = { athleteId: 'ath' }) => (await (await runSyncRequest(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))).json());
const NOW = Date.parse('2026-12-25T10:00:00Z');
const run = (id: number, daysAgo: number, activityType = 'running'): Listed => ({
  activityId: id, activityName: `run ${id}`, activityType, distance: 10_000, duration: 3000,
  startTimeLocal: new Date(NOW - daysAgo * 86_400_000 - 2 * 3_600_000).toISOString().slice(0, 19).replace('T', ' '),
});
const storedIds = () => h.stored.map((r) => r.garmin_activity_id);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.assign(h, { listed: [], stored: [], built: [], streams: [], duringBuild: null, badColumn: null, tries: 0, refuses: {}, traceFails: false });
  for (const s of Object.values(spies)) s.mockReset();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('which activities are runs', () => {
  it('every type the boards count as a run is stored; walking, hiking, cardio and an unknown type are not', async () => {
    const runs = ['running', 'virtual_run', 'ultra_run', 'obstacle_run', 'treadmill_running'];
    const others = ['walking', 'hiking', 'indoor_cardio', 'other', 'unknown', 'cycling'];
    h.listed = [...runs, ...others].map((t, i) => run(i + 1, i, t));
    await sync();
    expect(h.stored.map((r) => r.activity_type).sort()).toEqual([...runs].sort());
  });
});

describe('a long history comes in a few runs at a time', () => {
  const history = () => { h.listed = Array.from({ length: 12 }, (_, i) => run(i + 1, 12 - i - 1)); };   // oldest first on purpose; 12 = today

  it('newest first, five a pass, and says how many are left until none is', async () => {
    history();
    const first = await sync();
    expect(storedIds()).toEqual([12, 11, 10, 9, 8]);
    expect(first.results[0]).toMatchObject({ synced: 5, remaining: 7 });
    expect((await sync()).results[0]).toMatchObject({ synced: 5, remaining: 2 });
    const last = await sync();
    expect(last.results[0]).toMatchObject({ synced: 2 });
    expect(last.results[0]).not.toHaveProperty('remaining');
    expect(storedIds()).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(h.streams).toEqual(storedIds());
  });

  it('a function killed in the middle keeps what was built, and the next pass goes on', async () => {
    history();
    h.duringBuild = (id) => (id === 10 ? new Promise<void>(() => {}) : Promise.resolve());   // never comes back
    void sync();
    await vi.advanceTimersByTimeAsync(1000);
    expect(storedIds()).toEqual([12, 11]);
    expect(h.streams).toEqual([12, 11]);
    h.duringBuild = null;
    await sync();
    expect(storedIds()).toEqual([12, 11, 10, 9, 8, 7, 6]);
  });

  it('when the time is up it stops after the run it is on; one is stored in any case', async () => {
    history();
    h.duringBuild = async () => { vi.setSystemTime(Date.now() + 61_000); };
    expect((await sync({ budgetMs: 60_000 })).results[0]).toMatchObject({ synced: 1, remaining: 11 });
    h.built = [];
    expect((await sync({ budgetMs: 100_000 })).results[0]).toMatchObject({ synced: 2, remaining: 9 });
    expect(h.built).toEqual([11, 10]);
  });

  it('a column the database lacks is dropped once, for the runs after it too', async () => {
    history();
    h.badColumn = 'shoe_id';
    await sync();
    expect(storedIds()).toHaveLength(5);
    expect(h.tries).toBe(6);
  });
});

describe('an old run arriving late tells nobody', () => {
  const nobody = () => { for (const s of [spies.athlete, spies.feedback, spies.shoe]) expect(s).not.toHaveBeenCalled(); };

  it('a pass of old runs only: no question, no post nudge, no shoe alert', async () => {
    h.listed = [run(1, 40), run(2, 41)];
    await sync();
    expect(storedIds()).toEqual([1, 2]);
    nobody();
  });

  it("today's run among them: asked about once, for today, and not again by the passes that bring the rest", async () => {
    h.listed = [run(99, 0), ...Array.from({ length: 7 }, (_, i) => run(i + 1, 30 + i))];
    await sync();
    expect(spies.feedback.mock.calls).toEqual([[{ athleteId: 'ath', dateStr: '2026-12-25' }]]);
    expect(spies.athlete).toHaveBeenCalledTimes(1);
    for (const s of Object.values(spies)) s.mockReset();
    await sync();
    expect(storedIds()).toHaveLength(8);
    nobody();
  });

  it('badges, records and challenges wait until the whole list is in', async () => {
    h.listed = Array.from({ length: 6 }, (_, i) => run(i + 1, i));
    await sync();
    for (const s of [spies.badges, spies.records, spies.challenges]) expect(s).not.toHaveBeenCalled();
    await sync();
    for (const s of [spies.badges, spies.records, spies.challenges]) expect(s).toHaveBeenCalledTimes(1);
  });
});

describe('a run the database will not take', () => {
  const told = () => spies.teammates.mock.calls.map((c) => (c[0] as { activityId: string }).activityId);

  it('the second of three: the others are stored, announced and counted; the refused one is not; the next pass is the same', async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
    h.listed = [run(3, 0), run(2, 0.2), run(1, 0.4)];
    h.refuses = { 2: '23514' };
    const r = (await sync()).results[0];
    expect(storedIds()).toEqual([3, 1]);
    expect(told()).toEqual(['row-3', 'row-1']);
    expect(spies.feedback).toHaveBeenCalledTimes(1);
    for (const s of [spies.badges, spies.records, spies.challenges]) expect(s).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ synced: 2, notStored: 1 });
    expect(r).not.toHaveProperty('remaining');
    expect(r).not.toHaveProperty('error');
    const lines = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(lines).toContain('"code":"23514"');
    expect(lines).not.toContain('garminActivityId');
    expect(lines).not.toContain('SECRET-START');
    const marks = () => vi.mocked(console.error).mock.calls.filter((c) => c[0] === 'Garmin sync: run not stored').map((c) => (c[1] as { run: string }).run);
    expect(marks()).toEqual([expect.stringMatching(/^[\w-]{10}$/)]);
    expect(lines).toContain(`"day":"${(h.listed[1] as Listed).startTimeLocal.slice(0, 10)}"`);

    // Next pass, and somebody ran again: the refused one is tried, fails, and takes nothing from the new run.
    for (const s of Object.values(spies)) s.mockReset();
    h.listed = [run(4, 0), ...(h.listed as Listed[])];
    expect((await sync()).results[0]).toMatchObject({ synced: 1, notStored: 1 });
    expect(told()).toEqual(['row-4']);
    expect(spies.badges).toHaveBeenCalledTimes(1);
    expect(new Set(marks()).size).toBe(1); // the same run again
    h.refuses = { 1: '23514', 2: '23514' };
    h.stored = h.stored.filter((r) => r.garmin_activity_id !== 1);
    await sync();
    expect(new Set(marks()).size).toBe(2); // and another one
    vi.unstubAllEnvs();
  });

  it('refused for good and the newest: the older ones still come in, pass after pass', async () => {
    h.listed = Array.from({ length: 10 }, (_, i) => run(i + 1, i));
    h.refuses = { 1: 'P0001' };
    for (let i = 0; i < 3; i++) await sync();
    expect(storedIds()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('all refused: every one of the pass is tried, nobody is told, and the answer is a failure', async () => {
    h.listed = [run(3, 0), run(2, 0.2), run(1, 0.4)];
    h.refuses = { 1: '23514', 2: '22003', 3: '23514' };
    const r = (await sync()).results[0];
    expect(h.built).toEqual([3, 2, 1]);
    expect(r).toMatchObject({ synced: 0, notStored: 3, error: 'Internal error' });
    for (const s of [spies.teammates, spies.feedback, spies.athlete, spies.shoe]) expect(s).not.toHaveBeenCalled();
  });

  it('the database is down: two tries and it stops; what was not tried remains', async () => {
    h.listed = Array.from({ length: 5 }, (_, i) => run(i + 1, i));
    h.refuses = { 1: '', 2: '', 3: '', 4: '', 5: '' };
    const r = (await sync()).results[0];
    expect(h.built).toEqual([1, 2]);
    expect(r).toMatchObject({ synced: 0, notStored: 2, remaining: 3, error: 'Internal error' });
    expect(spies.badges).not.toHaveBeenCalled();
  });

  it('only the trace failed: the run counts as stored', async () => {
    h.listed = [run(1, 0)];
    h.traceFails = true;
    const r = (await sync()).results[0];
    expect(r).toMatchObject({ synced: 1 });
    expect(r).not.toHaveProperty('notStored');
    expect(told()).toEqual(['row-1']);
  });
});

it("today's shoe goes on a run of the last week, not on an older one", async () => {
  h.listed = [run(1, 0), run(2, 6), run(3, 8)];
  await sync();
  expect(h.stored.map((r) => r.shoe_id)).toEqual(['shoe', 'shoe', null]);
});
