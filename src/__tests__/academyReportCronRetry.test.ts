import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIMEOUT } from './helpers/failing-reads';

/** cron/academy-report: a failed read gets one more try, then the mail is not sent and the answer says why. */

vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ report: { recipients: [], day: 0 } }) }));
const send = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/email', () => ({ sendAcademyWeeklyReport: () => send() }));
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
  send.mockClear();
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
  });
});
