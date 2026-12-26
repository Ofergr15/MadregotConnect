// A database read that ran into our own timeout was repeated three more times by the Supabase library, so 30 s were 127 s and a
// cron died before it could give back a push it had claimed. The REAL client over a made-up network. Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { isNetworkError } from '@/lib/observability/log';
import { looksLikeTimeout } from '@/lib/http/timeout';
import { resetObservations } from '@/lib/supabase/observe';
import { createServerClient } from '@/lib/supabase/server';

const captured = vi.hoisted(() => vi.fn());
vi.mock('@sentry/nextjs', () => ({ captureMessage: captured, captureException: vi.fn() }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/sentry/cron', () => ({ monitorCron: (_n: string, fn: unknown) => fn }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => {} }));
const pushed = vi.hoisted(() => [] as string[][]);
vi.mock('@/lib/push', async (orig) => ({
  ...(await orig<object>()),
  sendPushLocalized: async (subs: Array<{ athlete_id: string }>) => { pushed.push(subs.map((s) => s.athlete_id)); return { sent: subs.length, byAthlete: {} }; },
}));

const LIMIT = 40;
type Answer = (url: URL, init: RequestInit) => Response | Promise<Response>;
let calls: Array<{ method: string; table: string }>;
let net: Answer;
/** As fetch does: nothing comes back until the signal says so, and then its reason is thrown. */
const hang: Answer = (_u, init) => new Promise((_ok, no) => {
  if (init.signal?.aborted) no(init.signal.reason);
  init.signal?.addEventListener('abort', () => no(init.signal!.reason));
});
const drop: Answer = () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket'), { code: 'ECONNRESET' }) }); };
const rows = (body: unknown): Answer => () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const first = (...answers: Answer[]): Answer => { let i = 0; return (u, init) => answers[Math.min(i++, answers.length - 1)](u, init); };

const realSetTimeout = setTimeout;
/** Waits for a call while the library's pauses (setTimeout) are skipped. The time limit itself is real: vitest does not fake AbortSignal.timeout. */
async function settle<T>(call: PromiseLike<T>): Promise<T> {
  let done = false;
  const out = Promise.resolve(call).finally(() => { done = true; });
  out.catch(() => {});
  while (!done) { await new Promise((r) => realSetTimeout(r, 2)); await vi.advanceTimersByTimeAsync(10_000); }
  return out;
}

beforeEach(() => {
  calls = []; pushed.length = 0; captured.mockClear(); resetObservations();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'key');
  vi.stubEnv('SUPABASE_DB_TIMEOUT_MS', String(LIMIT));
  vi.stubEnv('DB_REPEAT_AFTER_TIMEOUT', undefined);
  vi.stubEnv('CRON_SECRET', undefined);
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ method: init.method ?? 'GET', table: url.pathname.split('/').at(-1)! });
    return net(url, init);
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const READS = [
  ['GET', () => createServerClient().from('athletes').select('id')],
  ['HEAD', () => createServerClient().from('athletes').select('id', { count: 'exact', head: true })],
] as const;
const WRITES = [
  ['insert', () => createServerClient().from('athletes').insert({ id: 'a' })],
  ['update', () => createServerClient().from('athletes').update({ name: 'x' }).eq('id', 'a')],
  ['delete', () => createServerClient().from('athletes').delete().eq('id', 'a')],
  ['rpc', () => createServerClient().rpc('claim', { p: 1 })],
] as const;

describe('a read that hangs', () => {
  it.each(READS)('%s: one call, an ordinary error, about when the limit ends', async (method, read) => {
    net = hang;
    vi.useRealTimers(); // no pause may be needed
    const t0 = performance.now();
    const { data, error } = await read();
    expect(performance.now() - t0).toBeLessThan(LIMIT + 700); // the first pause alone is 1,000
    expect(calls).toEqual([{ method, table: 'athletes' }]);
    expect(data).toBeNull();
    expect(error!.message).toMatch(/^TimeoutError: /);
    expect(error!.code).toBe('');
  });

  it('is reported as a timeout, once, and is no cancelled request to whoever looks at the error', async () => {
    net = hang;
    const { error } = await settle(READS[0][1]());
    expect(captured).toHaveBeenCalledTimes(1);
    expect(captured.mock.calls[0]).toMatchObject(['Supabase call timed out: GET athletes', { tags: { supabase_kind: 'db_timeout' } }]);
    expect(looksLikeTimeout(error)).toBe(true);
    // Thrown as it is, which `from()` does only with throwOnError.
    const thrown = await settle(createServerClient().from('athletes').select('id').throwOnError()).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ name: 'TimeoutError', code: 'ABORT_ERR' });
    expect(thrown).toBeInstanceOf(Error);
    expect(looksLikeTimeout(thrown)).toBe(true);
    expect(isNetworkError(thrown)).toBe(false); // or the report would lose its stack
  });
});

describe('what is still repeated', () => {
  it.each([['a dropped connection', drop], ['a 503', () => new Response('{}', { status: 503 })]] as Array<[string, Answer]>)('%s, and then an answer: two calls, and the data arrives', async (_n, bad) => {
    net = first(bad, rows([{ id: 'a' }]));
    expect(await settle(READS[0][1]())).toMatchObject({ data: [{ id: 'a' }], error: null });
    expect(calls).toHaveLength(2);
  });
  it('a drop and then a hang ends there', async () => {
    net = first(drop, hang);
    expect((await settle(READS[0][1]())).error!.message).toMatch(/^TimeoutError: /);
    expect(calls).toHaveLength(2);
  });
});

describe.each([['unset', undefined], ['DB_REPEAT_AFTER_TIMEOUT=1', '1']])('a write (%s)', (_n, env) => {
  it.each(WRITES)('%s: exactly one call on a hang and on a drop', async (_w, write) => {
    vi.stubEnv('DB_REPEAT_AFTER_TIMEOUT', env);
    for (const [bad, says] of [[hang, /^TimeoutError: /], [drop, /^TypeError: fetch failed/]] as const) {
      calls = []; net = bad;
      const { error } = await settle<{ error: { message: string } | null }>(write());
      expect(error!.message).toMatch(says);
      expect(calls).toHaveLength(1);
    }
  });
});

describe("the caller's own signal", () => {
  it('cancelled by the caller: one call, AbortError, and no timeout is reported', async () => {
    vi.stubEnv('SUPABASE_DB_TIMEOUT_MS', '60000');
    net = hang;
    const own = new AbortController();
    const call = createServerClient().from('athletes').select('id').abortSignal(own.signal);
    realSetTimeout(() => own.abort(), 10);
    expect((await settle(call)).error!.message).toMatch(/^AbortError: /);
    expect(calls).toHaveLength(1);
    expect(captured).not.toHaveBeenCalled();
  });
  it('there, and our limit ends first: ours, so one call', async () => {
    net = hang;
    expect((await settle(createServerClient().from('athletes').select('id').abortSignal(new AbortController().signal))).error!.message).toMatch(/^TimeoutError: /);
    expect(calls).toHaveLength(1);
  });
  it("the caller's own time limit is not ours: as before", async () => {
    vi.stubEnv('SUPABASE_DB_TIMEOUT_MS', '60000');
    net = hang;
    await settle(createServerClient().from('athletes').select('id').abortSignal(AbortSignal.timeout(10)));
    expect(calls).toHaveLength(4);
  });
});

it('DB_REPEAT_AFTER_TIMEOUT=1: four calls, as it was', async () => {
  vi.stubEnv('DB_REPEAT_AFTER_TIMEOUT', '1');
  net = hang;
  expect((await settle(READS[0][1]())).error!.message).toMatch(/^TimeoutError: /);
  expect(calls).toHaveLength(4);
});

describe('a scheduled push whose people were not read', () => {
  const DUE = '2026-10-18T05:00:00.000Z';
  let row: Record<string, unknown>;
  let audience: Answer;
  /** The one row and the club, as PostgREST answers: a PATCH changes the row only while every `eq` of it holds. */
  const database: Answer = async (url, init) => {
    const table = url.pathname.split('/').at(-1)!;
    if (table === 'scheduled_notifications') {
      const holds = [...url.searchParams].every(([k, v]) => !v.startsWith('eq.') || String(row[k]) === v.slice(3));
      if (init.method === 'PATCH' && holds) Object.assign(row, JSON.parse(String(init.body)));
      return rows(holds ? [row] : [])(url, init);
    }
    if (table === 'athletes' && url.searchParams.get('coach_id') === `eq.${COACH_ID}`) return audience(url, init);
    if (table === 'push_subscriptions') return rows([{ id: 's1', endpoint: 'e', p256dh: 'k', auth: 'a', athlete_id: 'a1' }])(url, init);
    if (table === 'athletes') return rows([{ id: 'a1', status: 'active' }])(url, init);
    return rows([])(url, init);
  };

  it('is given back inside the run, and goes out on the next one, once', async () => {
    const { GET } = await import('@/app/api/cron/notifications/route');
    const scan = () => settle(GET(new Request('http://x/api/cron/notifications')) as Promise<Response>);
    row = { id: 'n1', kind: 'custom', status: 'scheduled', schedule_type: 'once_at', next_run_at: DUE, last_sent_at: null, sent_count: 0, audience_type: 'all', audience_id: null, title_he: 'x', body_he: 'y' };
    net = database;
    audience = hang;
    expect((await scan()).status).toBe(200);
    expect(calls.filter((c) => c.table === 'athletes')).toHaveLength(1);
    expect(row).toMatchObject({ status: 'scheduled', next_run_at: DUE, last_sent_at: null, sent_count: 0 });
    expect(pushed).toEqual([]);
    audience = rows([{ id: 'a1' }]);
    await scan();
    await scan();
    expect(pushed).toEqual([['a1']]);
    expect(row).toMatchObject({ status: 'sent', sent_count: 1 });
  });
});
