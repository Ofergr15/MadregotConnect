import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

// The club's "practice tomorrow" pushes when tomorrow is in another plan week, or in another year: the day before a Sunday
// practice is a Saturday, and the answer has to be written for the week that begins. The real tick; nothing is sent.
const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const asked = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/stories/gate', async (orig) => ({ ...(await orig<object>()), readStorySettings: async () => null, storyGateMany: async (_: string, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/stories/instances', async (orig) => ({ ...(await orig<object>()), readInstances: async () => ({ map: new Map() }) }));
vi.mock('@/lib/day-session/who-sees', () => ({ whoOfTheseSees: async (_db: unknown, ids: string[], date: string) => { asked.push(date); return ids; } }));

const pushes = async (iso: string, teamDays: number[]) => {
  vi.setSystemTime(new Date(iso));
  (globalThis as { __db?: unknown }).__db = fakeDb({ app_settings: (f: unknown[]) => (JSON.stringify(f).includes('reminder_config') ? [{ value: JSON.stringify({ teamDays }) }] : []) });
  await (await import('@/app/api/cron/tick/route')).GET(new Request('http://localhost/api/cron/tick'));
  return (h.calls as Array<[string, unknown, { tag?: string; url?: string }]>).filter((c) => c[0] === 'sendPushLocalized' && /^(dayBefore|eveningBefore):/.test(String(c[2]?.tag))).map((c) => [c[2].tag, c[2].url]);
};
beforeEach(() => {
  Object.assign(h, newHarnessState()); h.audience['all:'] = ['a1']; asked.length = 0; delete process.env.CRON_SECRET;
  for (const m of ['info', 'warn', 'error', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([
  ['Saturday 2.1, before Sunday 3.1', '2027-01-02', [0], '2027-01-03', '2027-01-03', 0],
  ['Thursday 31.12, before Friday 1.1', '2026-12-31', [5], '2026-12-27', '2027-01-01', 5],
] as const)('%s: both pushes are for that day, in its own week', async (_n, today, teamDays, week, date, dow) => {
  expect(await pushes(`${today}T08:00:00+02:00`, [...teamDays])).toEqual([[`dayBefore:${week}:${dow}`, expect.stringContaining(`${week}:${dow}`)]]);
  h.calls.length = 0;
  expect(await pushes(`${today}T18:00:00+02:00`, [...teamDays])).toEqual([[`eveningBefore:${week}:${dow}`, expect.stringContaining(`${week}:${dow}`)]]);
  expect(new Set(asked)).toEqual(new Set([date]));
}, 30_000);
it('Friday 1.1 and Saturday 2.1 with a Tuesday and Friday practice: nobody is asked about a practice that is over', async () => {
  expect(await pushes('2027-01-01T08:00:00+02:00', [2, 5])).toEqual([]);
  expect(await pushes('2027-01-02T18:00:00+02:00', [2, 5])).toEqual([]);
}, 30_000);
