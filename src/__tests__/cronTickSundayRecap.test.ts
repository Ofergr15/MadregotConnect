import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/**
 * The Sunday 19:00 weekly recap, through the real cron/tick route: it is about the Monday–Sunday week
 * closing THAT evening, not the one before it and not the Sunday-anchored plan week that opened that morning.
 *
 * Today this is the week-summary push (lib/week-summary/sender.ts) for a runner on the `monSun` range with
 * notifyAt 19:00. The older club-wide recap moved to Saturday (`report7:`, last7Report.test.ts), so the
 * last case pins that it does not also go out on Sunday.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const recaps = vi.hoisted(() => [] as Array<{ athleteId: string; tag?: string; body: string }>);
vi.mock('@/lib/push', async (orig) => ({
  ...(await import('./helpers/notifSenderHarness')).pushMock(await orig(), h),
  notifyAthlete: async (o: { athleteId: string; kind: string; tag?: string; copy: (l: string) => { body: string } }) => {
    if (o.kind === 'week_summary') recaps.push({ athleteId: o.athleteId, tag: o.tag, body: o.copy('en').body });
    return { subscriptions: 1, delivered: 1 };
  },
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  enablementRows: async (feature: string) => (feature === 'native_week_summary'
    ? [{ feature, scope_type: 'club', scope_id: '*', enabled: true }] : []),
}));

type Filter = [string, ...unknown[]];
const arg = (filters: Filter[], op: string, column: string) => filters.find((f) => f[0] === op && f[1] === column)?.[2];

const RUNNER = 'r1';
const run = (start: string, km: number) => ({
  id: start, athlete_id: RUNNER, activity_type: 'running', start_time: start, distance: km * 1000, duration: km * 300, calories: null, source: 'garmin',
});

let runs: ReturnType<typeof run>[] = [];
let writes: unknown[] = [];

/** Honours the filters the recap depends on: the activity bounds, the setting's key, the ledger's urls. */
function seed() {
  writes = [];
  (globalThis as { __db?: unknown }).__db = fakeDb({
    app_settings: (f: Filter[]) => (arg(f, 'eq', 'key') === 'week_summary_push' ? [{ value: 'on' }] : []),
    athletes: (f: Filter[]) => (f.some((x) => x[0] === 'not') ? [] : [{
      id: RUNNER, group_id: null, role: 'runner', extra_roles: [], is_academy: false,
      notification_prefs: { weekSummary: { range: 'monSun', notifyAt: '19:00' } },
    }]),
    athlete_activities: (f: Filter[]) => {
      const from = arg(f, 'gte', 'start_time') as string | undefined;
      const until = arg(f, 'lt', 'start_time') as string | undefined;
      return runs.filter((r) => (!from || r.start_time >= from) && (!until || r.start_time < until));
    },
    scheduled_notifications: (f: Filter[]) => {
      const asked = arg(f, 'in', 'url') as string[] | undefined;
      return asked ? ledger().filter((url) => asked.includes(url)).map((url) => ({ url })) : [];
    },
  }, writes);
}
const ledger = () => (writes as Array<[string, string, { url?: string }]>)
  .filter(([table, op]) => table === 'scheduled_notifications' && op === 'insert').map(([, , row]) => String(row.url));

async function tickAt(utc: string) {
  vi.setSystemTime(new Date(utc));
  const { GET } = await import('@/app/api/cron/tick/route');
  const res = await GET(new Request('http://localhost/api/cron/tick'));
  expect(res.status).toBe(200);
  return res.json() as Promise<{ israel: { weekday: number; hour: number }; fired: string[]; weekSummary: { due: number; outcomes: unknown[] } | null }>;
}

beforeEach(() => {
  Object.assign(h, newHarnessState());
  recaps.length = 0;
  vi.stubEnv('CRON_SECRET', '');
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  // Distinct powers of two, so a total says exactly which runs were counted. 2026-12-13 is a Sunday.
  runs = [
    run('2026-12-06T18:00:00', 32), // the Sunday before: last week's closing day
    run('2026-12-07T00:05:00', 4), //  Monday, just after midnight: the week's first day
    run('2026-12-12T07:00:00', 8), //  Saturday
    run('2026-12-13T18:30:00', 16), // tonight, half an hour before the recap
    run('2026-12-14T06:00:00', 64), // tomorrow's Monday: next week
  ];
  seed();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('cron/tick — the Sunday 19:00 weekly recap', () => {
  it('recaps Monday through tonight: both edge days in, last Sunday and next Monday out', async () => {
    const res = await tickAt('2026-12-13T17:00:00Z');
    expect(res.israel).toEqual({ weekday: 0, hour: 19 });
    expect(recaps).toEqual([{ athleteId: RUNNER, tag: 'week-summary-2026-12-13', body: '28.0 km, 3 runs. Tap to edit and share.' }]);
    expect(res.weekSummary?.outcomes).toEqual([{ athleteId: RUNNER, weekEnd: '2026-12-13', range: 'monSun', result: 'sent' }]);
    expect(res.fired).toContain('weekSummary → 1');
  }, 30_000);

  it('a runner whose only run was last Sunday gets nothing: that week already closed', async () => {
    runs = [run('2026-12-06T18:00:00', 32)];
    const res = await tickAt('2026-12-13T17:00:00Z');
    expect(res.weekSummary?.outcomes).toEqual([{ athleteId: RUNNER, weekEnd: '2026-12-13', range: 'monSun', result: 'no_runs' }]);
    expect(recaps).toEqual([]);
  }, 30_000);

  it('not at 18:55; once at 19:00; the next tick does not repeat it', async () => {
    expect((await tickAt('2026-12-13T16:55:00Z')).weekSummary?.due).toBe(0);
    expect(recaps).toHaveLength(0);
    await tickAt('2026-12-13T17:00:00Z');
    expect(recaps).toHaveLength(1);
    expect(ledger()).toContain(`#ledger:weekSummary:${RUNNER}:2026-12-13`);
    const next = await tickAt('2026-12-13T17:05:00Z');
    expect(next.weekSummary?.outcomes).toEqual([expect.objectContaining({ result: 'already' })]);
    expect(recaps).toHaveLength(1);
  }, 30_000);

  it('19:00 is Israel time in summer too (16:00 UTC)', async () => {
    runs = [run('2026-07-06T06:00:00', 4), run('2026-07-12T06:00:00', 8), run('2026-07-05T06:00:00', 32)];
    expect((await tickAt('2026-07-12T15:55:00Z')).weekSummary?.due).toBe(0);
    const res = await tickAt('2026-07-12T16:00:00Z');
    expect(res.israel).toEqual({ weekday: 0, hour: 19 });
    expect(recaps).toEqual([{ athleteId: RUNNER, tag: 'week-summary-2026-07-12', body: '12.0 km, 2 runs. Tap to edit and share.' }]);
  }, 30_000);

  it.each([
    ['Saturday', '2026-12-12T17:00:00Z', 6],
    ['Monday', '2026-12-14T17:00:00Z', 1],
  ])('%s 19:00 sends no Monday–Sunday recap', async (_day, at, weekday) => {
    const res = await tickAt(at);
    expect(res.israel).toEqual({ weekday, hour: 19 });
    expect(res.weekSummary?.due ?? 0).toBe(0);
    expect(recaps).toEqual([]);
  }, 30_000);

  it("Saturday's club-wide story and club post do not also fire on Sunday at 19:00", async () => {
    const res = await tickAt('2026-12-13T17:00:00Z');
    expect([...res.fired, ...ledger()].filter((t) => /report7:|clubweek:/.test(t))).toEqual([]);
  }, 30_000);
});
