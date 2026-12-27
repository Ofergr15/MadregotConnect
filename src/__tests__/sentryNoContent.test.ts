import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as Sentry from '@sentry/node';
import { sentryBase } from '@/lib/sentry/options';

/**
 * The real SDK with our options, on a real request that fails: what a member typed must not be in
 * anything it sends, errors and traces alike. Guards the SDK's own defaults, which changed in v11.
 */
const TYPED = 'my-private-sentence', LOGGED = 'my-logged-run', QUERY = 'my-query-value', EMAIL = 'dana@example.com';
const sent: string[] = [];
let server: Server;

beforeAll(async () => {
  Sentry.init({
    dsn: 'https://public@sentry.invalid/1',
    ...(sentryBase as unknown as Sentry.NodeOptions),
    tracesSampleRate: 1,
    transport: () => ({ send: async (envelope: unknown) => { sent.push(JSON.stringify(envelope)); return {}; }, flush: async () => true }),
  } as Sentry.NodeOptions);
  // Awaits the body, as a route does: reporting from a raw 'end' listener loses the request's scope,
  // and the event would leave without its request, hiding what this test is for.
  server = createServer(async (req, res) => {
    const body = await new Promise<string>((resolve) => {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => resolve(b));
    });
    console.log('tool result', { run: LOGGED });
    Sentry.startSpan({ name: 'step', attributes: { note: EMAIL } }, () => {
      Sentry.captureException(new Error(`failed after ${body.length} bytes`));
    });
    res.statusCode = 502;
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await Sentry.close(500);
});

it('an error and a trace leave without the typed text, the query or plain logs', async () => {
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: `/api/ai-coach/chat?q=${QUERY}`, method: 'POST', headers: { 'content-type': 'application/json', cookie: 'session=my-cookie' } }, (res) => {
      res.resume();
      res.on('end', resolve);
    });
    req.on('error', reject);
    req.end(JSON.stringify({ text: TYPED }));
  });
  await new Promise((r) => setTimeout(r, 200));
  await Sentry.flush(2000);

  const all = sent.join('\n');
  // It did report: the error, and a trace.
  expect(all).toContain('failed after');
  expect(all).toContain('"type":"transaction"');
  const error = sent.find((e) => e.includes('"exception"')) ?? '';
  expect(error, 'the error carries its request').toContain('/api/ai-coach/chat"');
  for (const secret of [TYPED, LOGGED, QUERY, EMAIL, 'my-cookie']) expect(all, secret).not.toContain(secret);
});
