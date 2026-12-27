import { afterEach, expect, it, vi } from 'vitest';
import { fakeDb, newHarnessState } from './helpers/notifSenderHarness';

/** A scheduled plan that is over 12 h late: the tick reports it once, sends nothing, and leaves it for the staff. */
const h = vi.hoisted(() => ({} as ReturnType<typeof import('./helpers/notifSenderHarness').newHarnessState>));
const captureMessage = vi.hoisted(() => vi.fn());
vi.mock('@sentry/nextjs', async (orig) => ({ ...(await orig<object>()), captureMessage }));
vi.mock('@/lib/push', async (orig) => (await import('./helpers/notifSenderHarness')).pushMock(await orig(), h));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/supabase/server', async () => ({ createServerClient: () => (globalThis as { __db?: unknown }).__db }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('reported on the first tick only, and never published', async () => {
  Object.assign(h, newHarnessState());
  delete process.env.CRON_SECRET;
  for (const m of ['info', 'error', 'log', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T01:00:00Z')); // 03:00 Israel: no other stage is due
  const writes: Array<[string, string, Record<string, unknown>]> = [];
  const late = { id: 'v1', week_start: '2026-11-22', athlete_id: null, version: 1, state: 'scheduled', publish_at: '2026-11-20T18:00:00Z', publish_opts: { notify: true, push: true }, body: { workouts: [] } };
  const base = fakeDb({ weekly_plan_versions: (f: unknown[][]) => (f.some((x) => x[0] === 'eq' && x[2] === 'scheduled') ? [late] : []) }, writes) as { from: (t: string) => unknown };
  // The ledger remembers: a head count answers how many rows carry the asked url.
  const ledger = () => writes.filter(([t, op]) => t === 'scheduled_notifications' && op === 'insert').map(([, , v]) => v.url);
  (globalThis as { __db?: unknown }).__db = new Proxy(base, {
    get(t, prop) {
      if (prop !== 'from') return (t as unknown as Record<string | symbol, unknown>)[prop];
      return (table: string) => {
        const q = t.from(table) as { select: (...a: unknown[]) => unknown };
        if (table !== 'scheduled_notifications') return q;
        return new Proxy(q, {
          get(inner, p) {
            if (p !== 'select') return (inner as unknown as Record<string | symbol, unknown>)[p];
            return (cols: string, o?: { head?: boolean }) => {
              if (!o?.head) return inner.select(cols, o);
              let url: unknown;
              const c = { eq: (k: string, v: unknown) => { if (k === 'url') url = v; return c; }, then: (ok: (v: unknown) => unknown) => Promise.resolve({ count: ledger().filter((u) => u === url).length, error: null }).then(ok) };
              return c;
            };
          },
        });
      };
    },
  });
  const { GET } = await import('@/app/api/cron/tick/route');
  const tick = async () => (await (await GET(new Request('http://localhost/api/cron/tick'))).json()) as { fired: string[]; errors: { failed: Array<{ step: string }> } };

  const first = await tick();
  expect(first.fired).toContain('planPublishLate 2026-11-22');
  expect(first.errors.failed.map((f) => f.step)).toContain('plan publish late');
  vi.setSystemTime(new Date('2026-12-01T01:05:00Z'));
  const second = await tick();
  expect(second.fired).not.toContain('planPublishLate 2026-11-22');
  expect(second.errors.failed.map((f) => f.step)).not.toContain('plan publish late');

  expect(captureMessage.mock.calls.filter(([m]) => /scheduled plan is late/i.test(m))).toHaveLength(1);
  expect(writes.filter(([t]) => t === 'weekly_plans' || t === 'weekly_plan_versions')).toEqual([]);
  expect(h.calls).toEqual([]);
}, 30_000);
