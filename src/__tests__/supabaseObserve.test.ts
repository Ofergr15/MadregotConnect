import { describe, expect, it, vi } from 'vitest';
import { hitRowCap, observedFetch, tableOf, type Observation } from '@/lib/supabase/observe';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

/**
 * lib/supabase/observe.ts: every database call through createServerClient is watched for a
 * failed read, the silent 1000-row cap and a hang — and the answer it returns never changes.
 */
const BASE = 'https://db.example.supabase.co/rest/v1';

function fakeFetch(res: () => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return res();
  }) as typeof fetch;
  return { fn, calls };
}

function watch(res: () => Response, timeoutMs = 0) {
  const seen: Observation[] = [];
  const { fn, calls } = fakeFetch(res);
  const f = observedFetch(fn, { timeoutMs, onObserve: (o) => seen.push(o) });
  return { f, seen, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('tableOf', () => {
  it('reads the table or rpc name and nothing else', () => {
    expect(tableOf(`${BASE}/athlete_activities?select=id&athlete_id=eq.abc`)).toBe('athlete_activities');
    expect(tableOf(`${BASE}/rpc/merge_athlete_rows`)).toBe('rpc/merge_athlete_rows');
    expect(tableOf('https://db.example.supabase.co/storage/v1/object/avatars/x.jpg')).toBeNull();
  });
});

describe('hitRowCap', () => {
  const h = new Headers();
  it('flags an unpaged select that came back as rows 0-999', () => {
    expect(hitRowCap(`${BASE}/t?select=id`, 'GET', h, '0-999/*')).toBe(true);
    expect(hitRowCap(`${BASE}/t?select=id`, 'GET', h, '0-999/3870')).toBe(true);
  });
  it('leaves alone a read that asked for a page, a full count of 1000, a shorter result and writes', () => {
    expect(hitRowCap(`${BASE}/t?select=id&offset=0&limit=1000`, 'GET', h, '0-999/*')).toBe(false);
    expect(hitRowCap(`${BASE}/t?select=id&limit=1000`, 'GET', h, '0-999/*')).toBe(false);
    expect(hitRowCap(`${BASE}/t?select=id`, 'GET', new Headers({ range: '0-999' }), '0-999/*')).toBe(false);
    expect(hitRowCap(`${BASE}/t?select=id`, 'GET', h, '0-999/1000')).toBe(false);
    expect(hitRowCap(`${BASE}/t?select=id`, 'GET', h, '0-998/*')).toBe(false);
    expect(hitRowCap(`${BASE}/t?select=id`, 'GET', h, '*/0')).toBe(false);
    expect(hitRowCap(`${BASE}/t`, 'PATCH', h, '0-999/*')).toBe(false);
  });
});

describe('observedFetch', () => {
  it('reports a failed read with table, status and code — and returns the response untouched', async () => {
    const { f, seen } = watch(() => json({ code: '42501', message: 'permission denied for table athletes' }, 403));
    const res = await f(`${BASE}/athletes?select=id&email=eq.someone%40example.com`);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('42501');
    expect(seen).toEqual([{ kind: 'db_error', table: 'athletes', status: 403, code: '42501', method: 'GET' }]);
    expect(JSON.stringify(seen)).not.toContain('example.com');
  });

  it.each(['42703', 'PGRST204', '42P01', 'PGRST205', '23505', 'PGRST116'])('does not report the expected code %s', async (code) => {
    const { f, seen } = watch(() => json({ code }, 400));
    await f(`${BASE}/cron_tick_locks`, { method: 'POST' });
    expect(seen).toEqual([]);
  });

  it('reports a read that hit the 1000-row cap unpaged', async () => {
    const { f, seen } = watch(() => json([], 200, { 'content-range': '0-999/*' }));
    await f(`${BASE}/scheduled_notifications?select=kind&status=eq.sent`);
    expect(seen).toEqual([{ kind: 'row_cap', table: 'scheduled_notifications', method: 'GET' }]);
  });

  it('is quiet on an ordinary successful read', async () => {
    const { f, seen } = watch(() => json([{ id: 1 }], 200, { 'content-range': '0-0/*' }));
    await f(`${BASE}/athletes?select=id`);
    expect(seen).toEqual([]);
  });

  it('passes storage and auth calls straight through, with no timeout signal', async () => {
    const { f, seen, calls } = watch(() => json({ error: 'x' }, 500), 5);
    await f('https://db.example.supabase.co/storage/v1/object/feed-media/v.mp4', { method: 'POST' });
    await f('https://db.example.supabase.co/auth/v1/admin/users', { method: 'POST' });
    expect(seen).toEqual([]);
    expect(calls.every((c) => c.init?.signal === undefined)).toBe(true);
  });

  it('gives a database call a timeout signal, combined with the caller’s own', async () => {
    const { f, calls } = watch(() => json([]), 30_000);
    const own = new AbortController();
    await f(`${BASE}/athletes`, { signal: own.signal });
    const signal = calls[0].init?.signal as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    own.abort();
    expect(signal.aborted).toBe(true);
  });

  it('a call that hangs past the timeout rejects with TimeoutError and is reported', async () => {
    const seen: Observation[] = [];
    const hang = ((_: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(init.signal!.reason));
    })) as typeof fetch;
    const f = observedFetch(hang, { timeoutMs: 20, onObserve: (o) => seen.push(o) });
    await expect(f(`${BASE}/athlete_activities?select=id`)).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(seen).toEqual([{ kind: 'db_timeout', table: 'athlete_activities', method: 'GET' }]);
  });

  it('timeoutMs 0 adds no signal (Data Cache reads)', async () => {
    const { f, calls } = watch(() => json([]), 0);
    await f(`${BASE}/athletes`);
    expect(calls[0].init?.signal).toBeUndefined();
  });
});

describe('default reporter', () => {
  it('sends one Sentry warning per table and code, not one per call', async () => {
    const Sentry = await import('@sentry/nextjs');
    const { observedFetch: of, resetObservations } = await import('@/lib/supabase/observe');
    resetObservations();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = of((async () => json({ code: 'XX000' }, 500)) as typeof fetch, { timeoutMs: 0 });
    await f(`${BASE}/feed_items?select=id`);
    await f(`${BASE}/feed_items?select=id`);
    expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(Sentry.captureMessage).mock.calls[0][1]).toMatchObject({
      level: 'warning',
      tags: { supabase_kind: 'db_error', supabase_table: 'feed_items', supabase_code: 'XX000', supabase_status: '500' },
    });
    warn.mockRestore();
  });
});
