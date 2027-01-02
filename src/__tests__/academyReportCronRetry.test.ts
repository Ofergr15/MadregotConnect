import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIMEOUT } from './helpers/failing-reads';

/** cron/academy-report: a failed read gets one more try, then the mail is not sent and the answer says why. */

vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ report: { on: true, recipients: [], day: 0 } }) }));
type Answer = { ok: true } | { ok: false; status: string; code: string; reason: string };
const send = vi.fn(async (_mail: { idempotencyKey?: string }): Promise<Answer> => ({ ok: true }));
vi.mock('@/lib/email', () => ({ sendAcademyWeeklyReport: (m: { idempotencyKey?: string }) => send(m) }));
const build = vi.fn();
vi.mock('@/lib/academy/weekly-report', () => ({
  buildWeeklyReport: (w: string) => build(w),
  mailParams: () => ({}),
  reportPlanWeek: () => '2026-10-04',
  skipReason: () => null,
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [] }));
vi.mock('@/lib/academy/load-server', () => ({ sweepActivityLoads: async () => ({ athletes: 0, priced: 0, pending: 0, timedOut: false }) }));

const { GET } = await import('@/app/api/cron/academy-report/route');
const run = async () => {
  const answer = GET(new Request('http://x/api/cron/academy-report?force=1'));
  await vi.advanceTimersByTimeAsync(10_000);
  return answer;
};
const REPORT = { weekStart: '2026-10-04', kmWeekStart: '2026-10-05', rows: [{}] };

beforeEach(() => {
  delete process.env.CRON_SECRET;
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  build.mockReset();
  send.mockReset();
  send.mockResolvedValue({ ok: true });
});
afterEach(() => { vi.useRealTimers(); });

describe('the weekly report when a read fails', () => {
  it('once: it is built again and sent once', async () => {
    build.mockRejectedValueOnce(TIMEOUT).mockResolvedValue(REPORT);
    const res = await run();
    expect(res.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('twice: nothing is sent, the run is an error, and the reason is in words', async () => {
    build.mockRejectedValue(TIMEOUT);
    const res = await run();
    expect(res.status).toBe(500);
    expect(send).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ sent: false, error: expect.stringContaining(TIMEOUT.message) });
    expect(lastLogged()).toMatchObject({ name: 'AcademyWeeklyMailNotSent', message: expect.stringContaining(TIMEOUT.message) });
  });
});

/** The error that reaches Sentry with the 500. */
const lastLogged = () => (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(-1)?.[1];
const no = (code: string): Answer => ({ ok: false, status: 'refused', code, reason: code });

describe('the weekly report when the mail service does not take it', () => {
  it.each([
    ['validation_error', 'the mail service refused it: validation_error', 1],
    ['daily_quota_exceeded', 'the mail service refused it: daily_quota_exceeded', 1],
    ['application_error', 'may have gone out', 1],
    ['outbound_timeout', 'may have gone out', 1],
    ['exception', 'may have gone out', 1],
    ['rate_limit_exceeded', 'the mail service refused it: rate_limit_exceeded', 2],
  ])('%s: a failed run with the reason, and only a rate limit is tried again', async (code, says, tries) => {
    build.mockResolvedValue(REPORT);
    send.mockResolvedValue(no(code));
    const res = await run();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ sent: false, loads: { athletes: 0 } });
    expect(send).toHaveBeenCalledTimes(tries);
    expect(lastLogged()).toMatchObject({ name: 'AcademyWeeklyMailNotSent', message: expect.stringContaining(says) });
  });

  it('a rate limit, then taken: a good run, and the second try is the same mail under the same key', async () => {
    build.mockResolvedValue(REPORT);
    send.mockResolvedValueOnce(no('rate_limit_exceeded'));
    const res = await run();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: true, athletes: 1 });
    expect(build).toHaveBeenCalledTimes(1);
    const [first, second] = send.mock.calls.map((c) => c[0]);
    expect(first.idempotencyKey).toBeTruthy();
    expect(second).toEqual(first);
  });

  it('the dev deployment, which writes to nobody on purpose, is not a failed run', async () => {
    build.mockResolvedValue(REPORT);
    send.mockResolvedValue({ ok: false, status: 'skipped', code: 'dev-surface-guard', reason: 'dev' });
    const res = await run();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: false, reason: 'dev' });
  });
});
