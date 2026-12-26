import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Q-052: every API 5xx reaches Sentry with its route name. The first test drives a real
 * route (academy/threads/unhandled) whose own catch logs the error and answers the 500.
 */

// Next installs this global in its server; its request storage needs it at import time.
vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage;
});

const captureException = vi.fn();
const captureRequestError = vi.fn();
const setTags = vi.fn();
const flush = vi.fn(async (_ms?: number) => true);
vi.mock('@sentry/nextjs', () => ({
  captureException: (...a: unknown[]) => captureException(...a),
  captureRequestError: (...a: unknown[]) => captureRequestError(...a),
  withScope: (fn: (s: unknown) => unknown) => fn({ setTags }),
  flush: (...a: unknown[]) => flush(...(a as [number?])),
}));
const requireStaffCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireStaffCaller: (...a: unknown[]) => requireStaffCaller(...a),
}));

import { NextResponse } from 'next/server';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { answerMark, installCapture5xx } from '@/lib/sentry/capture-5xx';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { authError } from '@/lib/auth-session';
import { json as deviceJson } from '@/lib/watch/http';

/** Run a handler the way Next does: inside the request's work store. */
const inRoute = <T,>(route: string, fn: () => T): T =>
  (workAsyncStorage as unknown as AsyncLocalStorage<unknown>).run({ route }, fn);
const call = (i = 0) => ({ err: captureException.mock.calls[i][0] as Error, ctx: captureException.mock.calls[i][1] });

let undo: () => void;
beforeEach(() => {
  captureException.mockReset();
  captureRequestError.mockReset();
  setTags.mockReset();
  flush.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  undo = installCapture5xx();
});
afterEach(() => {
  undo();
  vi.restoreAllMocks();
});

describe('a 5xx a route answers itself', () => {
  it('captures the error a real route caught and logged, tagged with the route', async () => {
    const boom = new Error('db down');
    requireStaffCaller.mockRejectedValue(boom);
    const { GET } = await import('@/app/api/academy/threads/unhandled/route');
    const res = await inRoute('/api/academy/threads/unhandled', () => GET(new Request('http://x/api/academy/threads/unhandled')));
    expect(res.status).toBe(500);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(call().err.message).toBe('db down');
    expect(call().err.stack).toBe(boom.stack);
    expect(call().ctx.tags).toEqual({ route: 'academy/threads/unhandled', status: '500' });
    expect(call().ctx.level).toBe('error');
    expect(call().ctx.fingerprint).toBeUndefined();
  });

  it('captures a 5xx nothing logged, grouped by route, status and a hash of its fixed text', () => {
    const res = inRoute('/api/plans/[id]', () => NextResponse.json({ error: 'Failed to load' }, { status: 502 }));
    expect(res.status).toBe(502);
    expect(call().err.message).toBe(`502 from plans/[id] #${answerMark({ error: 'Failed to load' })}`);
    expect(call().ctx.tags).toEqual({ route: 'plans/[id]', status: '502' });
    expect(call().ctx.fingerprint.slice(0, 3)).toEqual(['api-5xx', 'plans/[id]', '502']);
  });

  it('two different unlogged failures of one route are two issues; the same one with other values is one', () => {
    const fail = (error?: string) => inRoute('/api/a', () => NextResponse.json(error ? { error } : {}, { status: 500 }));
    ['Failed to load', 'Failed to save', 'Failed to load', 'Run 12 is gone', 'Run 345 is gone'].forEach(fail);
    fail();
    const groups = captureException.mock.calls.map((c) => JSON.stringify(c[1].fingerprint));
    expect(groups[0]).not.toBe(groups[1]);
    expect(groups[2]).toBe(groups[0]);
    expect(groups[4]).toBe(groups[3]);
    expect(new Set(groups).size).toBe(4);
    expect(call(5).err.message).toBe('500 from a');
  });

  it('reports 501 and 503 as warnings, and nothing below 500', () => {
    for (const status of [501, 503]) inRoute('/api/a', () => NextResponse.json({ error: 'x' }, { status }));
    expect(captureException.mock.calls.map((c) => c[1].level)).toEqual(['warning', 'warning']);
    captureException.mockReset();
    for (const status of [200, 404, 409]) inRoute('/api/a', () => NextResponse.json({}, { status }));
    expect(captureException).not.toHaveBeenCalled();
  });

  it('covers the helpers that are not NextResponse.json', () => {
    inRoute('/api/a', () => authError({ status: 503, error: 'Could not verify session, try again' }));
    const res = inRoute('/api/device/b', () => deviceJson({ error: 'x' }, 500));
    expect(captureException).toHaveBeenCalledTimes(2);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps concurrent requests apart', async () => {
    const handler = async (name: string, ms: number) => {
      console.error('failed', new Error(name));
      await new Promise((r) => setTimeout(r, ms));
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    };
    await Promise.all([inRoute('/api/one', () => handler('one', 10)), inRoute('/api/two', () => handler('two', 1))]);
    const seen = captureException.mock.calls.map((c) => [c[1].tags.route, (c[0] as Error).message]).sort();
    expect(seen).toEqual([['one', 'one'], ['two', 'two']]);
  });

  it('reports one failure once, also after an explicit reportRouteError', () => {
    inRoute('/api/a', () => {
      const err = new Error('x');
      reportRouteError('a', err, { count: 3 });
      console.error('a failed', err);
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    });
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(call().ctx.extra).toEqual({ count: 3 });
  });

  it('a failing Sentry never changes the answer', () => {
    captureException.mockImplementation(() => { throw new Error('sentry down'); });
    expect(inRoute('/api/a', () => NextResponse.json({ error: 'x' }, { status: 500 })).status).toBe(500);
  });

  it('holds the Vercel function open until the event is sent', () => {
    const waitUntil = vi.fn();
    const key = Symbol.for('@vercel/request-context');
    (globalThis as Record<symbol, unknown>)[key] = { get: () => ({ waitUntil }) };
    try {
      inRoute('/api/a', () => NextResponse.json({ error: 'x' }, { status: 500 }));
      expect(waitUntil).toHaveBeenCalledTimes(1);
    } finally {
      delete (globalThis as Record<symbol, unknown>)[key];
    }
  });
});

describe('what leaves', () => {
  it('sends no axios config, cause or stack, and templates ids, emails and Hebrew', () => {
    inRoute('/api/garmin/authenticate', () => {
      const err = Object.assign(new Error('Request failed for a@b.com'), { isAxiosError: true, config: { data: 'password=hunter2' } });
      console.error('garmin failed', err);
      return NextResponse.json({ error: 'דני כהן a@b.com 7d1f6a52-3a0e-4f0c-9f55-0a4c1c9b1a11' }, { status: 502 });
    });
    const { err, ctx } = call();
    expect(Object.keys(err)).not.toContain('config');
    expect(err.stack).toBeUndefined();
    const sent = `${err.message} ${JSON.stringify(ctx)}`;
    for (const secret of ['hunter2', 'a@b.com', 'דני', '7d1f6a52']) expect(sent).not.toContain(secret);
  });
});

describe('the answer itself', () => {
  it('no part of the body leaves, whether or not an error was logged', () => {
    const body = { error: 'WORDS-ERROR', details: 'WORDS-DETAILS', code: 'WORDS-CODE', items: [{ name: 'WORDS-NAME' }] };
    inRoute('/api/a', () => NextResponse.json(body, { status: 500 }));
    inRoute('/api/b', () => { console.error('b failed', new Error('db down')); return NextResponse.json(body, { status: 500 }); });
    expect(captureException).toHaveBeenCalledTimes(2);
    for (const i of [0, 1]) expect(`${call(i).err.message} ${JSON.stringify(call(i).ctx)}`).not.toContain('WORDS');
    // What tells two answers apart is a short one-way mark of the `error` text, and nothing else of the body.
    expect(answerMark(body)).toMatch(/^[0-9a-f]{10}$/);
    expect(answerMark({ error: body.error })).toBe(answerMark(body));
    expect(call(0).err.message).toBe(`500 from a #${answerMark(body)}`);
    expect(call(0).ctx.fingerprint).toEqual(['api-5xx', 'a', '500', '', answerMark(body)]);
    expect(Object.keys(call(0).ctx).sort()).toEqual(['fingerprint', 'level', 'tags']);
  });
});

describe('an error thrown out of a handler', () => {
  it('goes through onRequestError with the route tag', async () => {
    const { onRequestError } = await import('@/instrumentation');
    const err = new Error('thrown');
    const req = { path: '/api/plans/1', method: 'GET', headers: {} };
    onRequestError(err, req, { routerKind: 'App Router', routePath: '/api/plans/[id]', routeType: 'route' });
    expect(setTags).toHaveBeenCalledWith({ route: 'plans/[id]', status: '500' });
    expect(captureRequestError.mock.calls[0][0]).toBe(err);
  });

  it('the capture is installed at server start', () => {
    expect(readFileSync('src/instrumentation.ts', 'utf8')).toMatch(/installCapture5xx\(\)/);
  });
});

describe('ratchet: a 5xx the hook cannot see', () => {
  /** `new Response(...)` whose status is 5xx, or not a literal, outside Response.json. */
  const rawResponses = (src: string): string[] =>
    [...src.matchAll(/new (?:Next)?Response\(/g)].flatMap((m) => {
      let i = m.index + m[0].length;
      for (let depth = 1; depth && i < src.length; i++) {
        if ('({['.includes(src[i])) depth++;
        else if (')}]'.includes(src[i])) depth--;
      }
      const args = src.slice(m.index, i);
      return /\bstatus\b(?!: ?[234]\d\d\b)/.test(args) ? [args] : [];
    });

  // Streams Drive's answer; fetchDriveVideo returns null for anything but a 2xx.
  const SAFE = new Set(['src/app/api/photos/browse/video/route.ts']);

  it('finds one in a sample', () => {
    expect(rawResponses("return new Response('x', { status: 500 })")).toHaveLength(1);
    expect(rawResponses("return new Response(f(a), { status })")).toHaveLength(1);
    expect(rawResponses('return new Response(null, { status: 204 })')).toHaveLength(0);
  });

  it('every such route calls reportRouteError', () => {
    const files = ['src/app', 'src/lib'].flatMap((dir) =>
      (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => path.posix.join(dir, f)));
    const missed = files.filter((f) => {
      if (SAFE.has(f)) return false;
      const src = readFileSync(f, 'utf8');
      return rawResponses(src).length > 0 && !src.includes('reportRouteError(');
    });
    expect(missed).toEqual([]);
  });
});

describe('Q-164: deliberate 501/503 stay out of Sentry', () => {
  it('skips tableMissing / NOT_SET_UP / migration answers', () => {
    inRoute('/api/academy/library', () => {
      NextResponse.json({ entries: [], tableMissing: true }, { status: 503 });
      NextResponse.json({ error: 'x', code: 'migration-pending' }, { status: 503 });
      NextResponse.json({ columnsMissing: true }, { status: 503 });
    });
    expect(captureException).not.toHaveBeenCalled();
  });

  it('still reports prose-only 501/503 (no free-text matching), and a 500', () => {
    inRoute('/api/x', () => { NextResponse.json({ error: 'upstream unavailable, not configured' }, { status: 503 }); });
    inRoute('/api/w', () => { NextResponse.json({ error: 'notification_prefs not migrated (run migration 038)' }, { status: 501 }); });
    inRoute('/api/y', () => { NextResponse.json({ error: 'boom' }, { status: 500 }); });
    expect(captureException).toHaveBeenCalledTimes(3);
    expect(captureException.mock.calls[1][1].level).toBe('warning');
  });

  it('still reports a marked 503 when the request logged a real error', () => {
    inRoute('/api/z', () => {
      console.error('failed', new Error('db down'));
      NextResponse.json({ tableMissing: true }, { status: 503 });
    });
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  describe('no flush and no waitUntil for a deliberate answer', () => {
    const key = Symbol.for('@vercel/request-context');
    const waitUntil = vi.fn();
    beforeEach(() => {
      waitUntil.mockReset();
      (globalThis as Record<symbol, unknown>)[key] = { get: () => ({ waitUntil }) };
    });
    afterEach(() => {
      delete (globalThis as Record<symbol, unknown>)[key];
    });

    const markers: [string, Record<string, unknown>][] = [
      ['tableMissing', { entries: [], tableMissing: true }],
      ['columnsMissing', { columnsMissing: true }],
      ['notSetUp', { error: 'x', notSetUp: true }],
      ['NOT_SET_UP flag', { NOT_SET_UP: true }],
      ...['not-migrated', 'migration-pending', 'migration_pending', 'NOT_SET_UP', 'not-set-up'].map(
        (code): [string, Record<string, unknown>] => [`code ${code}`, { error: 'x', code }]),
    ];

    for (const status of [501, 503]) {
      it.each(markers)(`${status} with %s: no capture, no flush, no waitUntil`, (_name, body) => {
        inRoute('/api/academy/library', () => { NextResponse.json(body, { status }); });
        expect(captureException).not.toHaveBeenCalled();
        expect(flush).not.toHaveBeenCalled();
        expect(waitUntil).not.toHaveBeenCalled();
      });
    }

    it('a real 500 in the same setup does flush, through waitUntil', async () => {
      inRoute('/api/academy/library', () => { NextResponse.json({ error: 'boom', tableMissing: true }, { status: 500 }); });
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(waitUntil).toHaveBeenCalledTimes(1);
      expect(flush).toHaveBeenCalledTimes(1);
      expect(flush).toHaveBeenCalledWith(2000);
      await expect(waitUntil.mock.calls[0][0]).resolves.toBe(true);
    });

    it('a marked 503 after a logged error is not deliberate, so it flushes', () => {
      inRoute('/api/z', () => {
        console.error('failed', new Error('db down'));
        NextResponse.json({ tableMissing: true }, { status: 503 });
      });
      expect(flush).toHaveBeenCalledTimes(1);
      expect(waitUntil).toHaveBeenCalledTimes(1);
    });
  });
});
