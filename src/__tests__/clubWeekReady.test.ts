import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/**
 * R132-01. Saturday 20:00 asks the staff for next week's plans. "Workouts ❌" was said by the PDF alone, so a week built and
 * published in the app was asked for again.
 */
const said = vi.hoisted(() => ({ off: {} as Record<string, unknown> }));
const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
let routeDb: unknown;
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => routeDb }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/notifications/approval-server', async (orig) => ({ ...(await orig<object>()), loadApprovals: async () => null }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), loadOverrides: async () => said.off }));
vi.mock('@/lib/notifications/routing', async (orig) => ({ ...(await orig<object>()), recipientsForKind: async (k: string) => (k === 'program_week_missing' ? ['c1'] : null) }));

const { clubWeekReady } = await import('@/lib/plans/club-week-ready');
const WEEK = '2026-12-27';

describe('clubWeekReady', () => {
  let db: ReturnType<typeof createMemoryDb>;
  let broken: string | null;
  const ready = () => clubWeekReady(db.client as never, WEEK);
  const plan = (o: object) => db.tables.weekly_plans.push({ id: 'p', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'draft', ...o });
  const version = (o: object) => db.tables.weekly_plan_versions.push({ id: 'v', athlete_id: null, week_start: WEEK, state: 'draft', ...o });
  beforeEach(() => {
    broken = null;
    db = createMemoryDb({
      schema: { weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status'], weekly_plan_versions: ['id', 'athlete_id', 'week_start', 'state'] },
    });
    const from = db.client.from.bind(db.client);
    const down = { data: null, error: { message: 'down' } };
    const failing: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? (res: (v: unknown) => unknown) => Promise.resolve(down).then(res) : () => failing) });
    db.client.from = ((t: string) => (t === broken ? failing : from(t))) as typeof db.client.from;
  });

  it.each(['pushed', 'partial'])('a %s club week is there', async (status) => {
    plan({ status });
    expect(await ready()).toBe(true);
  });
  it.each(['scheduled', 'published'])('so is one whose version is %s', async (state) => {
    plan({}); version({ state });
    expect(await ready()).toBe(true);
  });
  it('a draft, one taken back, another week and a trainee\'s own week are not', async () => {
    plan({}); version({}); version({ state: 'unpublished' });
    plan({ status: 'pushed', week_start_date: '2026-12-20' }); version({ state: 'published', week_start: '2026-12-20' });
    plan({ status: 'pushed', athlete_id: 't1' }); version({ state: 'scheduled', athlete_id: 't1' });
    expect(await ready()).toBe(false);
  });
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s not read is not "missing"', async (table) => {
    broken = table;
    await expect(ready()).rejects.toMatchObject({ message: 'down' });
  });
});

describe('the Saturday 20:00 alert', () => {
  beforeEach(() => {
    Object.assign(h, newHarnessState());
    delete process.env.CRON_SECRET;
    for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T18:00:00Z'));
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  /** The alert's pushes, and whether the run wrote down that this Saturday is done. */
  async function saturday(fixtures: Record<string, unknown>) {
    const writes: unknown[] = [];
    routeDb = fakeDb(fixtures, writes);
    await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));
    const pushes = (h.calls as Array<[string, unknown, { tag?: string; body?: string }]>).filter((c) => c[0] === 'sendPushLocalized' && c[2]?.tag === `rollover:${WEEK}`);
    return { bodies: pushes.map((c) => c[2].body), done: JSON.stringify(writes).includes(`rollover:${WEEK}`) };
  }
  const noPdf = { training_pdf_url: null, nutrition_pdf_url: 'n.pdf' };

  it('a week published in the app: nobody is asked for it', async () => {
    expect(await saturday({ program_weeks: [noPdf], weekly_plans: [{ id: 'p' }] })).toEqual({ bodies: [], done: true });
  }, 60_000);
  it('only the nutrition is missing: the workouts are not said to be', async () => {
    const { bodies } = await saturday({ program_weeks: [], weekly_plans: [{ id: 'p' }] });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('אימונים ✅');
    expect(bodies[0]).toContain('תזונה ❌');
  }, 60_000);
  it('really missing: they are asked, as before', async () => {
    const { bodies, done } = await saturday({ program_weeks: [noPdf] });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('אימונים ❌');
    expect(done).toBe(true);
  }, 60_000);
  it('"no plan this week": the workouts are not asked for, a missing nutrition file still is', async () => {
    const on = [{ feature: 'coach_plan_deadline', scope_type: 'club', scope_id: '*', enabled: true }];
    said.off = { [WEEK]: { planDeadline: { off: true } } };
    try {
      expect(await saturday({ feature_enablements: on, program_weeks: [noPdf] })).toEqual({ bodies: [], done: true });
      const { bodies } = await saturday({ feature_enablements: on, program_weeks: [] });
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toContain('תזונה ❌'); expect(bodies[0]).not.toContain('אימונים');
    } finally { said.off = {}; }
  }, 60_000);
  it('not read: nothing is sent, and the next run looks again', async () => {
    const down = () => { throw new Error('down'); };
    expect(await saturday({ program_weeks: [noPdf], weekly_plans: down })).toEqual({ bodies: [], done: false });
  }, 60_000);
});
