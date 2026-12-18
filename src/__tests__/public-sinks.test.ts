import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  allowClientLog, allowReceipt, clientIp, ENDPOINT_MAX_CHARS, isPlausiblePushEndpoint, readCappedJson, redactSecrets,
} from '@/lib/public-sinks';

// Edge cases for lib/public-sinks; the basic cases and the two routes are in publicSinksLimits.test.ts.

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('https://example.test/sink', { method: 'POST', body, headers });

describe('readCappedJson', () => {
  it('accepts a body of exactly the cap and refuses one byte more', async () => {
    const body = JSON.stringify({ a: 'xyz' });
    expect(await readCappedJson(post(body), body.length)).toEqual({ ok: true, body: { a: 'xyz' } });
    expect(await readCappedJson(post(body), body.length - 1)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('refuses on a declared length over the cap without reading the body', async () => {
    const request = post('{}', { 'content-length': '101' });
    expect(await readCappedJson(request, 100)).toEqual({ ok: false, reason: 'too_large' });
    expect(request.bodyUsed).toBe(false);
  });

  it.each(['1', '-5', 'abc'])('a content-length of %s does not let a big body past', async (length) => {
    const request = post(JSON.stringify('x'.repeat(50)), { 'content-length': length });
    expect(await readCappedJson(request, 20)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('a garbage content-length does not refuse a small body', async () => {
    expect(await readCappedJson(post('{"a":1}', { 'content-length': 'abc' }), 20)).toEqual({ ok: true, body: { a: 1 } });
  });

  it.each([['an empty body', ''], ['no body', null]])('%s is bad_json', async (_label, body) => {
    expect(await readCappedJson(post(body), 100)).toEqual({ ok: false, reason: 'bad_json' });
  });

  it('a body that cannot be read is bad_json, not a throw', async () => {
    const request = post('{}');
    await request.text();
    expect(await readCappedJson(request, 100)).toEqual({ ok: false, reason: 'bad_json' });
  });

  it.each([['null', null], ['[1,2]', [1, 2]], ['"s"', 's'], ['0', 0]])('passes valid non-object JSON %s through', async (raw, body) => {
    expect(await readCappedJson(post(raw), 100)).toEqual({ ok: true, body });
  });
});

describe('isPlausiblePushEndpoint', () => {
  const base = 'https://push.example.test/';

  it('accepts the maximum length and refuses one character more', () => {
    const longest = base + 'x'.repeat(ENDPOINT_MAX_CHARS - base.length);
    expect(isPlausiblePushEndpoint(longest)).toBe(true);
    expect(isPlausiblePushEndpoint(`${longest}x`)).toBe(false);
  });

  it('accepts an upper-case scheme', () => {
    expect(isPlausiblePushEndpoint('HTTPS://push.example.test/a')).toBe(true);
  });

  it.each<[unknown]>([
    [''], [null], [undefined], [{}], [[`${base}a`]], ['https://'], ['//push.example.test/a'],
    ['javascript:alert(1)'], ['data:text/plain,https://a'],
  ])('refuses %j', (value) => {
    expect(isPlausiblePushEndpoint(value)).toBe(false);
  });
});

describe('redactSecrets', () => {
  it.each(['token', 'refreshToken', 'PASSWORD', 'client_secret', 'Authorization', 'set-cookie', 'access_key', 'apikey', 'api_key', 'apiKey'])(
    'redacts the key %s', (key) => {
      expect(redactSecrets({ [key]: 'v' })).toEqual({ [key]: '[redacted]' });
    });

  it('redacts a whole object, array or null under a credential key', () => {
    expect(redactSecrets({ token: { a: 1 }, cookies: ['a'], secret: null }))
      .toEqual({ token: '[redacted]', cookies: '[redacted]', secret: '[redacted]' });
  });

  it('redacts inside arrays and keeps their order', () => {
    expect(redactSecrets([{ token: 't' }, 2, null, [{ password: 'p', ok: true }]]))
      .toEqual([{ token: '[redacted]' }, 2, null, [{ password: '[redacted]', ok: true }]]);
  });

  it.each<[unknown]>([['text'], [0], [false], [null], [undefined]])('returns the primitive %s unchanged', (value) => {
    expect(redactSecrets(value)).toBe(value);
  });

  it('does not mutate its input', () => {
    const input = { data: { token: 't' } };
    redactSecrets(input);
    expect(input).toEqual({ data: { token: 't' } });
  });

  const nest = (levels: number, leaf: unknown) => {
    let value = leaf;
    for (let i = 0; i < levels; i++) value = { n: value };
    return value;
  };

  it('still redacts key by key at the deepest level it walks', () => {
    expect(redactSecrets(nest(6, { token: 't', ok: 1 }))).toEqual(nest(6, { token: '[redacted]', ok: 1 }));
  });

  it.each([7, 8, 50])('never lets a credential through when nested %i levels deep', (levels) => {
    expect(redactSecrets(nest(levels, { token: 'synthetic-leak' }))).toEqual(nest(7, '[truncated]'));
  });

  it('keeps a primitive that sits just past the bound', () => {
    expect(redactSecrets(nest(7, 'plain'))).toEqual(nest(7, 'plain'));
  });
});

describe('rate limiters', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([['allowReceipt', allowReceipt, 60], ['allowClientLog', allowClientLog, 30]] as const)(
    '%s allows its limit per key per minute, then recovers', (name, allow, limit) => {
      const key = `${name}-a`;
      for (let i = 0; i < limit; i++) expect(allow(key)).toBe(true);
      expect(allow(key)).toBe(false);
      expect(allow(`${name}-b`)).toBe(true);
      vi.advanceTimersByTime(59_999);
      expect(allow(key)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(allow(key)).toBe(true);
    });

  it('the two limiters do not share a budget', () => {
    for (let i = 0; i < 30; i++) allowClientLog('shared');
    expect(allowClientLog('shared')).toBe(false);
    expect(allowReceipt('shared')).toBe(true);
  });
});

describe('clientIp', () => {
  it.each<[string, Record<string, string>, string]>([
    ['the first forwarded hop, trimmed', { 'x-forwarded-for': ' 192.0.2.1 , 192.0.2.2', 'x-real-ip': '192.0.2.3' }, '192.0.2.1'],
    ['x-real-ip when nothing was forwarded', { 'x-real-ip': '192.0.2.3' }, '192.0.2.3'],
    ['unknown without either header', {}, 'unknown'],
  ])('is %s', (_label, headers, ip) => {
    expect(clientIp(new Headers(headers))).toBe(ip);
  });
});
