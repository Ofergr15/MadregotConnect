import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** /api/cron/partner-orders — pause switch, CRON_SECRET, the `?all=1` backfill window (synthetic data). */

const paused = { current: false };
const sync = vi.fn(async (_db: unknown, _days: number | null) => ({ read: 3, saved: 2 }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => paused.current }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ tag: 'db' }) }));
vi.mock('@/lib/partner-orders/sync', () => ({ syncPartnerOrders: (db: unknown, d: number | null) => sync(db, d) }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_p: string, inner: (r: Request) => Promise<Response>) => inner }));

const { GET, POST } = await import('@/app/api/cron/partner-orders/route');
const req = (q = '', auth?: string) =>
  new Request(`http://x/api/cron/partner-orders${q}`, { headers: auth ? { authorization: auth } : {} });

describe('cron/partner-orders', () => {
  const prev = process.env.CRON_SECRET;
  beforeEach(() => { paused.current = false; sync.mockClear(); process.env.CRON_SECRET = 'secret'; vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); if (prev === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prev; });

  it('answers paused without reading the mailbox, even before the secret check', async () => {
    paused.current = true;
    const res = await GET(req());
    expect(await res.json()).toEqual({ paused: true });
    expect(sync).not.toHaveBeenCalled();
  });

  it('rejects a missing or wrong bearer with 401', async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await POST(req('', 'Bearer nope'))).status).toBe(401);
    expect(sync).not.toHaveBeenCalled();
  });

  it('reads the last 45 days by default and returns the result', async () => {
    const res = await POST(req('', 'Bearer secret'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, read: 3, saved: 2 });
    expect(sync).toHaveBeenCalledWith({ tag: 'db' }, 45);
  });

  it('?all=1 reads the whole mailbox (null window); other values do not', async () => {
    await GET(req('?all=1', 'Bearer secret'));
    expect(sync).toHaveBeenLastCalledWith({ tag: 'db' }, null);
    await GET(req('?all=true', 'Bearer secret'));
    expect(sync).toHaveBeenLastCalledWith({ tag: 'db' }, 45);
  });

  it('a failed sync is a generic 500 that does not echo the error', async () => {
    sync.mockRejectedValueOnce(new Error('imap password wrong'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await GET(req('', 'Bearer secret'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('imap');
  });
});
