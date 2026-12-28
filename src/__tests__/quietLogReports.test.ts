// The log says a code; the error report behind it still knows which failure it was, without what the error quoted.
import type { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage;
});
const captureException = vi.fn();
vi.mock('@sentry/nextjs', () => ({ captureException: (...a: unknown[]) => captureException(...a), flush: async () => true }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { isStaff: true } }) }));
const read = vi.fn();
vi.mock('@/lib/plans/watch-status', () => ({ planWatchStatus: (...a: unknown[]) => read(...a) }));

import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { NextResponse } from 'next/server';
import { errorCode } from '@/lib/errors/swallowed';
import type { ErrorGroupRow } from '@/lib/observability/error-groups';
import { installErrorGrouping } from '@/lib/observability/error-groups-install';
import { installCapture5xx } from '@/lib/sentry/capture-5xx';
import { reportRouteError } from '@/lib/sentry/report-route-error';

const ID = '7f3c2a10-1b2c-4d5e-8f90-123456789abc';
const LEAKS = ['person@example.test', ID, '4821', 'Synthetic Runner', 'רץ'];
const quoting = (what: string) => `${what} person@example.test ${ID} 4821 "Synthetic Runner" רץ בדוי`;

const inRoute = <T,>(route: string, fn: () => T): T => (workAsyncStorage as unknown as AsyncLocalStorage<unknown>).run({ route }, fn);
const fail = (err: unknown, line = 'x failed:') => { console.error(line, errorCode(err)); return NextResponse.json({ error: 'failed' }, { status: 500 }); };
const sent = (i = 0) => captureException.mock.calls[i][0] as Error;

let printed: unknown[][]; let rows: ErrorGroupRow[]; let undo: () => void; let flush: () => Promise<void>;
const real = console.error;
beforeEach(() => {
  captureException.mockReset(); printed = []; rows = [];
  // As the server starts: the groups first, the 5xx capture around them. A target of its own, so each test installs afresh.
  const target = { error: (...a: unknown[]) => { printed.push(a); } } as unknown as Console;
  flush = installErrorGrouping(target, async (r) => { rows.push(...r); return 'ok'; }).flush;
  console.error = target.error;
  undo = installCapture5xx();
});
afterEach(() => { undo(); console.error = real; vi.restoreAllMocks(); });

it('a real route: the code in the log, the error with its name and stack in the report', async () => {
  const boom = new TypeError('row is not iterable');
  read.mockRejectedValue(boom);
  const { GET } = await import('@/app/api/plans/watch-status/route');
  const res = await inRoute('/api/plans/watch-status', () => GET(new Request(`http://x/api/plans/watch-status?planId=${ID}&weekStart=2026-12-27`)));
  expect(res.status).toBe(500);
  expect(printed).toEqual([['[plans/watch-status] failed:', 'TypeError']]);
  expect(captureException).toHaveBeenCalledTimes(1);
  expect(sent()).toMatchObject({ name: 'TypeError', message: 'row is not iterable' });
  expect(sent().stack).toBe(boom.stack);
  expect(captureException.mock.calls[0][1]).toMatchObject({ tags: { route: 'plans/watch-status', status: '500' } });
  await flush();
  expect(rows).toMatchObject([{ source: '[plans/watch-status] failed', error_name: 'TypeError', message: 'row is not iterable' }]);
});

it('no address, id, number, quoted value or Hebrew goes with it, in the message or in the stack', async () => {
  const refused = { code: '23505', message: quoting('duplicate for'), details: quoting('Key') };
  const web = Object.assign(new Error(quoting('refused')), { code: 'ERR_BAD_REQUEST', response: { status: 400 }, config: { data: quoting('body') } });
  for (const err of [new Error(quoting('no runner')), refused, web, quoting('said')]) inRoute('/api/x', () => fail(err));
  await flush(); await flush();
  const out = JSON.stringify([printed, rows, captureException.mock.calls.map(([e, ctx]) => [e.name, e.message, e.stack, e, ctx])]);
  for (const leak of LEAKS) expect(out).not.toContain(leak);
  expect(sent(0).message).toBe('no runner [email] <id> <n> <str> <he>');
  expect(sent(0).stack).toMatch(/^Error: no runner \[email\] <id> <n> <str> <he>\n\s+at /);
  expect(sent(1).message).toContain('duplicate for');
  expect(sent(2).stack).toBeUndefined(); // a failed call: its stack can hold the address it called
});

it('two failures of one route stay two groups, the same one with other values is one', async () => {
  for (const m of ['no plan 12', 'no plan 345', 'no session']) inRoute('/api/x', () => fail(new Error(m)));
  await flush(); await flush();
  const total = new Map<string, number>();
  for (const r of rows) total.set(r.message, (total.get(r.message) ?? 0) + r.count);
  expect(Object.fromEntries(total)).toEqual({ 'no plan <n>': 2, 'no session': 1 });
  expect(new Set(rows.map((r) => r.source))).toEqual(new Set(['x failed']));
});

it('an outage reads `network` in the log and groups as it would with the whole error in the line', async () => {
  const errs = [
    { code: '', message: 'TypeError: fetch failed', details: '', hint: '' }, { code: '', message: 'AbortError: This operation was aborted', details: '', hint: '' },
    new TypeError('fetch failed'), Object.assign(new Error('database timed out'), { name: 'TimeoutError', code: 'ABORT_ERR' }),
  ];
  const groups = async (say: (e: unknown) => void) => {
    captureException.mockReset(); rows.length = 0; printed.length = 0;
    // Each one twice; and a step whose own words hold the word.
    for (const e of [...errs, ...errs]) inRoute('/api/x', () => { say(e); return NextResponse.json({ error: 'failed' }, { status: 500 }); });
    await flush(); await flush();
    return {
      stored: [...new Set(rows.map((r) => [r.source, r.error_name, r.message].join(' | ')))].sort(),
      reports: captureException.mock.calls.map(([e, ctx]) => [e.name, e.message, ctx.fingerprint]),
    };
  };
  for (const line of ['x failed:', 'network check failed:']) {
    const before = await groups((e) => console.error(line, e));
    const after = await groups((e) => console.error(line, errorCode(e)));
    expect(printed.map((p) => p[1])).toEqual(Array(8).fill('network'));
    expect(after.stored).toEqual(before.stored);
    expect(new Set(after.stored).size).toBe(4);
    // As many reports, and no two failures that were apart are together now.
    expect(after.reports).toHaveLength(8);
    expect(new Set(after.reports.map((r) => JSON.stringify(r))).size).toBe(new Set(before.reports.map((r) => JSON.stringify(r))).size);
  }
});

it('a request never takes the error of another one', async () => {
  // One reads a code and logs nothing; the other logs the same word at every moment it can.
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  const other = inRoute('/api/two', async () => { await gate; console.error('two failed:', 'Error'); return NextResponse.json({}, { status: 500 }); });
  await inRoute('/api/one', async () => {
    go();
    errorCode(new Error('of the first'));
    inRoute('/api/three', () => { console.error('three failed:', 'Error'); NextResponse.json({}, { status: 500 }); });
  });
  await other;
  await Promise.all(['a', 'b', 'c'].map((n, i) => inRoute(`/api/${n}`, async () => {
    await new Promise((r) => setTimeout(r, 3 - i));
    try { throw new Error(`own ${n}`); } catch (e) { return fail(e); }
  })));
  const seen = Object.fromEntries(captureException.mock.calls.map(([e, ctx]) => [ctx.tags.route, e.message]));
  expect(seen).toEqual({ two: 'two failed: Error', three: 'three failed: Error', a: 'own a', b: 'own b', c: 'own c' });
  await flush(); await flush();
  expect(rows.map((r) => r.message)).not.toContain('of the first');
});

it('a code read earlier in the same request is not taken for a later line', async () => {
  await inRoute('/api/x', async () => {
    errorCode(new Error('handled'));
    await null;
    console.error('x failed:', 'Error');
    return NextResponse.json({}, { status: 500 });
  });
  expect(sent().message).toBe('x failed: Error');
});

it('what was reported by hand is not reported again when its code is logged', () => {
  inRoute('/api/x', () => { const e = new Error('once'); reportRouteError('x', e); return fail(e); });
  expect(captureException).toHaveBeenCalledTimes(1);
});
