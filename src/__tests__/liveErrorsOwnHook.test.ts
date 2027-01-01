import { createHmac } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Sentry alert hook failing must not raise the next alert, and a Garmin outage is one event, not two.
 * The real Sentry SDK runs here, with our real options and a transport that keeps what would have left.
 */
vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= require('node:async_hooks').AsyncLocalStorage;
});

const db = vi.hoisted(() => ({
  read: (async () => ({ data: null, error: null })) as () => Promise<unknown>,
  writes: 0,
}));
const push = vi.hoisted(() => ({ run: (async () => true) as () => Promise<boolean>, calls: 0 }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      const q = {
        select: () => q, eq: () => q,
        maybeSingle: () => db.read(),
        upsert: async () => { db.writes++; return { error: null }; },
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/patrick/watchdog', () => ({ pushToOwner: () => { push.calls++; return push.run(); } }));

import * as Sentry from '@sentry/nextjs';
import { NextResponse } from 'next/server';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { sentryBase } from '@/lib/sentry/options';
import { isOwnHookEvent } from '@/lib/sentry/own-hook';
import { installCapture5xx } from '@/lib/sentry/capture-5xx';
import { failureAccountedFor } from '@/lib/sentry/report-route-error';
import { observedFetch, resetObservations } from '@/lib/supabase/observe';
import { verifySentrySignature } from '@/lib/sentry-alert/hook';
import { POST } from '@/app/api/sentry/alert-hook/route';

const left: string[] = [];
Sentry.init({
  dsn: 'https://k@o1.ingest.de.sentry.io/1',
  ...sentryBase,
  tracesSampleRate: 0,
  defaultIntegrations: false,
  transport: () => ({
    send: async (envelope: unknown) => { left.push(JSON.stringify(envelope)); return {}; },
    flush: async () => true,
  }),
});
const events = async () => { await Sentry.flush(500); return left.filter((e) => e.includes('"event_id"') && e.includes('"type":"event"')); };

const SECRET = 'shh';
const call = (payload: unknown, sig?: string) => {
  const body = JSON.stringify(payload);
  return POST(new Request('http://x/api/sentry/alert-hook', {
    method: 'POST', body, headers: { 'sentry-hook-signature': sig ?? createHmac('sha256', SECRET).update(body).digest('hex') },
  }));
};
const ALERT = { data: { issue: { id: '5', shortId: 'MADREGOT-1', title: 'WORDS-OF-THE-ISSUE' } } };
const inRoute = <T,>(route: string, fn: () => T): T =>
  (workAsyncStorage as unknown as AsyncLocalStorage<unknown>).run({ route }, fn);
/** A database call that fails, watched as every real one is. */
const failingDb = observedFetch((async () => new Response('{"code":"57014"}', { status: 500 })) as typeof fetch, { timeoutMs: 0 });

let undo: () => void;
let warned: string[];
beforeEach(() => {
  left.length = 0; db.writes = 0; push.calls = 0; warned = [];
  db.read = async () => ({ data: null, error: null });
  push.run = async () => true;
  vi.stubEnv('SENTRY_WEBHOOK_SECRET', SECRET);
  resetObservations();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation((...a) => { warned.push(a.join(' ')); });
  undo = installCapture5xx();
});
afterEach(() => { undo(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('the alert hook cannot feed itself', () => {
  it('the same database failure is an event from any other route, and none from the hook', async () => {
    await failingDb('http://db/rest/v1/app_settings');
    expect(await events()).toHaveLength(1);
    left.length = 0; resetObservations();

    db.read = async () => { await failingDb('http://db/rest/v1/app_settings'); return { data: null, error: { code: '57014' } }; };
    const res = await call(ALERT);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: 'state-unreadable', mailed: false });
    expect(await events()).toEqual([]);
    // ... and it did not use up the next route's report.
    await failingDb('http://db/rest/v1/app_settings');
    expect(await events()).toHaveLength(1);
  });

  it('a throw anywhere inside is a 200 with one log line, no event, no words of the alert', async () => {
    for (const where of ['read', 'push'] as const) {
      const boom = async () => { Sentry.captureException(new Error('inside')); throw new Error('db down'); };
      db.read = where === 'read' ? boom : async () => ({ data: null, error: null });
      push.run = where === 'push' ? boom : async () => true;
      const res = await inRoute('/api/sentry/alert-hook', () => call(ALERT));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, skipped: 'failed' });
    }
    expect(await events()).toEqual([]);
    expect(warned.filter((l) => l.startsWith('[sentry-hook]'))).toHaveLength(2);
    expect(warned.join()).not.toContain('WORDS');
  });

  it('knows its own event by the address too, and nobody else\'s', () => {
    expect(isOwnHookEvent({ transaction: 'POST /api/sentry/alert-hook' })).toBe(true);
    expect(isOwnHookEvent({ tags: { route: 'sentry/alert-hook' } })).toBe(true);
    expect(isOwnHookEvent({ tags: { route: 'feed' }, transaction: 'GET /api/feed' })).toBe(false);
    expect(isOwnHookEvent({})).toBe(false);
  });
});

describe('the check is as strict as it was', () => {
  it('no secret, a blank one, a wrong or missing signature: 401, nothing read, nothing pushed', async () => {
    const refused = async (sig?: string) => {
      let read = false;
      db.read = async () => { read = true; return { data: null, error: null }; };
      expect((await call(ALERT, sig)).status).toBe(401);
      expect([read, db.writes, push.calls]).toEqual([false, 0, 0]);
    };
    await refused('a'.repeat(64));
    await refused('');
    vi.stubEnv('SENTRY_WEBHOOK_SECRET', ' \n');
    await refused(createHmac('sha256', '').update(JSON.stringify(ALERT)).digest('hex'));
    vi.stubEnv('SENTRY_WEBHOOK_SECRET', '');
    await refused();
    expect(await events()).toEqual([]);
    expect(warned.join()).not.toContain('WORDS');
  });

  it('a secret pasted with a line end still matches the real signature, and only it', () => {
    const sign = (s: string) => createHmac('sha256', s).update('{}').digest('hex');
    expect(verifySentrySignature('{}', sign(SECRET), `${SECRET}\n`)).toBe(true);
    expect(verifySentrySignature('{}', sign('other'), `${SECRET}\n`)).toBe(false);
  });

  it('any signed body is answered, whatever its shape', async () => {
    for (const body of [null, [], 'x', 7, {}, { data: null }, { action: 'created', installation: {} }]) {
      expect((await call(body)).status).toBe(200);
    }
    expect(push.calls).toBe(0);
  });
});

describe('an unlogged 5xx', () => {
  it('GET and POST of one route are two issues, and none of the answer\'s words leave', async () => {
    const fail = (method: 'GET' | 'POST') => inRoute('/api/a', () =>
      Sentry.wrapRouteHandlerWithSentry(
        async () => NextResponse.json({ error: 'WORDS-OF-THE-ANSWER' }, { status: 500 }),
        { method, parameterizedRoute: '/api/a' },
      )());
    await fail('GET'); await fail('POST'); await fail('GET');
    const sent = await events();
    expect(sent).toHaveLength(3);
    expect(sent.join()).not.toContain('WORDS');
    const groups = sent.map((e) => /"fingerprint":(\[[^\]]*\])/.exec(e)?.[1]);
    expect(groups[0]).toContain('"GET"');
    expect(groups[1]).toContain('"POST"');
    expect(groups[2]).toBe(groups[0]);
  });
});

describe('failureAccountedFor', () => {
  it('the 5xx it stands before is not a second event; an error logged after it is', async () => {
    inRoute('/api/a', () => {
      console.error('garmin failed', 502);
      failureAccountedFor(null);
      NextResponse.json({ code: 'garmin_unreachable' }, { status: 502 });
    });
    expect(await events()).toHaveLength(0);
    inRoute('/api/a', () => {
      failureAccountedFor(null);
      console.error('and then', new Error('ours'));
      NextResponse.json({}, { status: 500 });
    });
    expect(await events()).toHaveLength(1);
  });
});
