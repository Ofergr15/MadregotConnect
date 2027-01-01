import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

/** The Monday mail for a week nobody had a plan for: one line, once a week, and only with `academy_report_no_plan` on. */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let failTable: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ report: { on: true, recipients: ['r@example.com'], day: 0 } }) }));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [] }));
vi.mock('@/lib/academy/load-server', () => ({ sweepActivityLoads: async () => ({ athletes: 0, priced: 0, pending: 0, timedOut: false }) }));
type Answer = { ok: true } | { ok: false; status: string; code: string; reason: string };
const send = vi.fn(async (_mail: { idempotencyKey?: string }): Promise<Answer> => ({ ok: true }));
vi.mock('@/lib/email', async (orig) => ({ ...(await orig<object>()), sendAcademyWeeklyReport: (m: { idempotencyKey?: string }) => send(m) }));
const build = vi.fn();
vi.mock('@/lib/academy/weekly-report', async (orig) => ({ ...(await orig<object>()), buildWeeklyReport: () => build() }));

const { GET } = await import('@/app/api/cron/academy-report/route');
const { academyWeeklyReportEmail } = await import('@/lib/email');
const { mailParams } = await import('@/lib/academy/weekly-report');
const run = async () => (await GET(new Request('http://x/api/cron/academy-report?force=1'))).json();
const person = (more: object = {}) => ({ athleteId: 'a', name: 'Noa', completedCount: 0, plannedCount: 0, completionRate: 0, avgScore: null, kmWeek: 12.3, noPlan: true, ...more });
const week = (rows: object[]) => ({ weekStart: '2026-12-13', weekEnd: '2026-12-19', kmWeekStart: '2026-12-14', kmWeekEnd: '2026-12-20', rows });
const no = (code: string): Answer => ({ ok: false, status: 'refused', code, reason: code });
const flag = () => db.tables.feature_enablements.push({ feature: 'academy_report_no_plan', scope_type: 'club', scope_id: '*', enabled: true });

beforeEach(() => {
  delete process.env.CRON_SECRET;
  failTable = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (q.table === failTable ? { code: '57014', message: 'timeout' } : null) });
  db.tables.scheduled_notifications ??= []; db.tables.feature_enablements ??= [];
  send.mockReset(); send.mockResolvedValue({ ok: true });
  build.mockReset(); build.mockResolvedValue(week([person()]));
});

it('off: no mail, as before', async () => {
  expect(await run()).toMatchObject({ sent: false, reason: 'no planned workouts' });
  expect(send).not.toHaveBeenCalled();
});

describe('on', () => {
  beforeEach(() => { flag(); });
  it('one mail for the week, however many times it runs', async () => {
    expect(await run()).toMatchObject({ sent: true });
    expect(await run()).toMatchObject({ sent: false, reason: 'sent already' });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('two servers: one mail', async () => {
    await Promise.all([run(), run()]);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('refused for sure: the week is free again', async () => {
    send.mockResolvedValueOnce(no('validation_error'));
    await run();
    expect(await run()).toMatchObject({ sent: true });
  });
  it('no clear answer: it may have gone out, and is not sent again', async () => {
    send.mockResolvedValueOnce(no('outbound_timeout'));
    await run(); await run();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('a rate limit: the same mail once more in the same run', async () => {
    send.mockResolvedValueOnce(no('rate_limit_exceeded'));
    expect(await run()).toMatchObject({ sent: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    await run();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('the switch not read: no mail', async () => {
    failTable = 'feature_enablements';
    await run();
    expect(send).not.toHaveBeenCalled();
  });
  it.each([[5_000, 500, 0], [2_000, 200, 1]])('the row not written for %i ms: tried once more, then a failed run', async (until, status, mails) => {
    vi.useFakeTimers();
    failTable = 'scheduled_notifications';
    const answer = GET(new Request('http://x/api/cron/academy-report?force=1'));
    await vi.advanceTimersByTimeAsync(until - 1000);
    if (mails) failTable = null;
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await answer;
    vi.useRealTimers();
    expect(res.status).toBe(status);
    expect(send).toHaveBeenCalledTimes(mails);
    failTable = null;
    expect(await run()).toMatchObject({ sent: !mails });
  });
  it('plans that were not read are never "nobody had a plan"', async () => {
    vi.useFakeTimers();
    build.mockRejectedValue(new Error('timeout'));
    const answer = run();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toMatchObject({ sent: false });
    vi.useRealTimers();
    expect(send).not.toHaveBeenCalled();
  });
  it('no trainees at all: still no mail', async () => {
    build.mockResolvedValue(week([]));
    expect(await run()).toMatchObject({ sent: false, reason: 'no academy athletes' });
  });
});

it('the mail says it in one line and shows no percent; a week with a plan is as it was', () => {
  const LINE = 'בשבוע שעבר לא היו אימונים מתוכננים באקדמיה.';
  const none = academyWeeklyReportEmail(mailParams(week([person()]) as never)).html;
  expect(none).toContain(LINE);
  expect(none).not.toMatch(/>0%|0% מהאימונים/);
  expect(none).toContain('12.3');
  expect(none).not.toContain('לשבוע הזה');
  const some = academyWeeklyReportEmail(mailParams(week([person({ noPlan: undefined, plannedCount: 4, completedCount: 2, completionRate: 0.5 })]) as never)).html;
  expect(some).not.toContain(LINE);
  expect(some).toContain('50%');
});
