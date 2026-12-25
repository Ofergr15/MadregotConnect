import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dev, fakeDb, newHarnessState, offThenOn } from './helpers/notifSenderHarness';

/**
 * R10 (EFFICIENCY.md, "Other tick loops") — Saturday's weekly-story push in cron/tick: one send per runner,
 * now through a pool of NOTIFY_FANOUT_CONCURRENCY (10, the notifyAthletes cap) instead of every runner at
 * once. Measured as the peak number of sends in flight with 25 runners: 10 (it was 25, i.e. N). The sends
 * themselves are unchanged: one weekly-recap push per runner (switch `week_summary`, kind `achievements` for the phone, S21), to that runner's device, flag OFF and ON alike.
 */

const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const flight = vi.hoisted(() => ({ now: 0, peak: 0 }));
vi.mock('@/lib/push', async (orig) => {
  const m = (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h);
  const inner = m.sendPushLocalized;
  // A send that takes a moment, so overlapping sends are visible.
  m.sendPushLocalized = async (...args: Parameters<typeof inner>) => {
    flight.now++;
    flight.peak = Math.max(flight.peak, flight.now);
    try {
      await new Promise((r) => setTimeout(r, 5));
      return await inner(...args);
    } finally { flight.now--; }
  };
  return m;
});
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => h.flag }));
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/notifications/approval-server', async (orig) => ({ ...(await orig<object>()), loadApprovals: async () => null }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), loadOverrides: async () => ({}) }));
vi.mock('@/lib/notifications/routing', async (orig) => ({ ...(await orig<object>()), recipientsForKind: async () => null }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));

type Call = [string, ...unknown[]];
const RUNNERS = Array.from({ length: 25 }, (_, i) => `r${String(i).padStart(2, '0')}`);
const acts = RUNNERS.map((id, i) => ({ id: `x${i}`, athlete_id: id, activity_type: 'running', start_time: '2026-12-04T06:00:00', distance: 8000 + i * 100, duration: 2800 }));

beforeEach(() => {
  Object.assign(h, newHarnessState());
  flight.now = 0; flight.peak = 0;
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('cron/tick weekly story: bounded fan-out (R10)', () => {
  it('25 runners: at most 10 sends in flight (was 25), still one push per runner, OFF and ON equal', async () => {
    const { GET } = await import('@/app/api/cron/tick/route');
    vi.useFakeTimers({ toFake: ['Date'] });
    const peaks: number[] = [];
    const { off, on } = await offThenOn(h, async () => {
      // Saturday 14:00 Israel.
      vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
      (globalThis as { __db?: unknown }).__db = fakeDb({ athletes: RUNNERS.map((id) => ({ id })), athlete_activities: acts });
      flight.peak = 0;
      await GET(new Request('http://localhost/api/cron/tick'));
      peaks.push(flight.peak);
    });
    const report = (log: Call[]) => (log as Call[]).filter((c) => c[0] === 'sendPushLocalized' && /^report7:/.test(String((c[2] as { tag?: string })?.tag)));
    for (const log of [off, on] as Call[][]) {
      const sent = report(log);
      expect(sent).toHaveLength(25);
      // Every runner exactly once, to that runner's own device.
      expect(sent.map((c) => (c[1] as Array<{ athlete_id: string }>).map((d) => d.athlete_id)).flat().sort()).toEqual(RUNNERS);
      for (const c of sent) {
        expect((c[1] as unknown[]).length).toBe(1);
        expect(c[1]).toEqual([dev((c[1] as Array<{ athlete_id: string }>)[0].athlete_id)]);
        expect(c[2]).toMatchObject({ url: '/feed?weekStory=1', tag: 'report7:2026-12-05', category: 'week_summary', kind: 'achievements' });
      }
    }
    expect(peaks).toEqual([10, 10]);
    // Same pushes, same payloads, whichever transport the flag picks (order aside: the pool interleaves).
    const key = (c: Call) => JSON.stringify(c);
    expect(report(on as Call[]).map(key).sort()).toEqual(report(off as Call[]).map(key).sort());
  }, 30_000);
});
