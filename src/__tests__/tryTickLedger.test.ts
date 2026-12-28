import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { assertTryTarget, tryTickLedger } from '../../scripts/try-tick-ledger';
import { PRODUCTION_REFS } from '@/lib/dev-seed/club';

/** scripts/try-tick-ledger.ts: which addresses it refuses, and that its eight points can both pass and fail. No network. */

const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.x`;
const key = jwt({ iss: 'supabase-demo', role: 'service_role' });
const HOST = 'abcdefghijklmnopqrst.supabase.co';

describe('the address', () => {
  it.each(['http://127.0.0.1:54321', 'http://localhost:54321', 'http://[::1]:54321'])('%s: local, goes', (url) => {
    expect(assertTryTarget({ url, key })).toBe(url);
  });

  it('another one goes only when it is named as a test database', () => {
    const url = `https://${HOST}`;
    expect(() => assertTryTarget({ url, key })).toThrow(/not local/);
    expect(() => assertTryTarget({ url, key, testDb: 'other.supabase.co' })).toThrow(/not local/);
    expect(assertTryTarget({ url, key, testDb: HOST })).toBe(url);
  });

  it.each([...PRODUCTION_REFS])('production (%s) never, whatever is named', (ref) => {
    for (const url of [`https://${ref}.supabase.co`, `https://${ref.toUpperCase()}.supabase.co`, `https://db.${ref}.supabase.co`, `https://pooler.example.com/${ref}`, `http://localhost:54321/${ref}`]) {
      expect(() => assertTryTarget({ url, key, testDb: new URL(url).hostname })).toThrow(/production/);
    }
    expect(() => assertTryTarget({ url: 'http://localhost:54321', key: jwt({ ref }) })).toThrow(/key is of the production/);
  });

  it.each<[string | undefined, RegExp]>([
    [undefined, /no address/], ['', /no address/], ['127.0.0.1', /not an address/], ['postgres://localhost:5432/postgres', /http address/],
    ['http://localhost@evil.example', /no user/], ['http://localhost.evil.example', /not local/], ['http://127.0.0.1.evil.example', /not local|not an address/],
    ['http://192.168.1.5:54321', /not local/],
  ])('%s: refused', (url, why) => { expect(() => assertTryTarget({ url, key })).toThrow(why); });

  it('the address the app uses here, a production environment, and no key', () => {
    const url = `https://${HOST}`;
    expect(() => assertTryTarget({ url, key, testDb: HOST, env: { NEXT_PUBLIC_SUPABASE_URL: `${url}/` } })).toThrow(/the app itself uses/);
    expect(() => assertTryTarget({ url: 'http://localhost:54321', key, env: { VERCEL_ENV: 'production' } })).toThrow(/VERCEL_ENV/);
    expect(() => assertTryTarget({ url: 'http://localhost:54321' })).toThrow(/no key/);
  });
});

describe('the eight points, on a stand-in for the Supabase API', () => {
  type Row = Record<string, unknown>;
  const server = (rows: Row[], o: { key?: boolean; ignoreMark?: boolean }) => (async (input: unknown, init?: RequestInit) => {
    const u = new URL(String(input)), method = init?.method ?? 'GET';
    const tests = [...u.searchParams].filter(([k]) => !['select', 'limit', 'columns'].includes(k)).map(([k, v]) => (r: Row) => {
      if (o.ignoreMark && k === 'body_en' && v.startsWith('eq.')) return true;
      const [, not, op, arg] = /^(not\.)?(\w+)\.(.*)$/.exec(v)!;
      const val = r[k] ?? null, s = String(val);
      const hit = op === 'is' ? val === null : op === 'in' ? arg.slice(1, -1).split(',').map((x) => x.replace(/"/g, '')).includes(s)
        : op === 'like' ? s.startsWith(arg.replace('%', '')) : op === 'lt' ? s < arg : op === 'gte' ? s >= arg : s === arg;
      return not ? !hit : hit;
    });
    const hits = rows.filter((r) => tests.every((t) => t(r)));
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': `*/${hits.length}` } });
    if (method === 'GET') return json(200, hits);
    if (method === 'DELETE') { for (const r of hits) rows.splice(rows.indexOf(r), 1); return new Response(null, { status: 204 }); }
    const body = JSON.parse(String(init!.body)) as Row;
    if (method === 'PATCH') { for (const r of hits) Object.assign(r, body); return json(200, hits); }
    if (o.key !== false && rows.some((r) => r.id === body.id)) return json(409, { code: '23505', message: 'duplicate key value violates unique constraint "scheduled_notifications_pkey"', details: null, hint: null });
    rows.push(body);
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const go = async (rows: Row[], o: { key?: boolean; ignoreMark?: boolean } = {}) => {
    const lines: string[] = [];
    // The client waits 1, 2 and 4 seconds before it asks a failed read again: the clock is moved, nobody waits.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let done = false;
    onTestFinished(() => { done = true; });
    const run = tryTickLedger({ url: 'http://127.0.0.1:1', key, log: (l) => lines.push(l), fetch: server(rows, o) }).finally(() => { done = true; });
    while (!done) { await vi.advanceTimersByTimeAsync(500); await new Promise((ok) => { setImmediate(ok); }); }
    const good = await run;
    return { good, lines, failed: lines.filter((l) => l.startsWith('FAIL')).map((l) => l.slice(5, 7)) };
  };
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("all pass, its rows are gone, and nobody else's row was touched", async () => {
    const other: Row = { id: 'someone-else', kind: 'training_before', status: 'sent', url: '#ledger:theirs', body_en: 'm', last_sent_at: new Date().toISOString() };
    const before = { ...other }, rows = [other];
    const r = await go(rows);
    expect(r.failed).toEqual([]);
    expect(r.good).toBe(true);
    expect(r.lines).toHaveLength(9);
    expect(rows).toEqual([before]);
  });

  it('a table with no key, and a delete that does not look at the mark, are caught', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const rows: Row[] = [];
    const r = await go(rows, { key: false });
    expect(r.good).toBe(false);
    expect(r.failed).toEqual(expect.arrayContaining(['1.', '2.']));
    expect(rows).toEqual([]);
    expect((await go([], { ignoreMark: true })).failed).toContain('4.');
  });
});
