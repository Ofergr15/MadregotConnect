import { describe, expect, it } from 'vitest';
import type { ErrorEvent } from '@sentry/nextjs';
import { scrubEvent, scrubString } from '@/lib/sentry/options';

// Synthetic data only. This is the PII gate in front of Sentry EU (CLAUDE.md "2026-12-10").
const ev = (e: Record<string, unknown>) => e as unknown as ErrorEvent;

describe('scrubString', () => {
  it('replaces every email address, any case', () => {
    expect(scrubString('a@x.org and B.C+d@Mail.Example.COM')).toBe('[email] and [email]');
  });
  it('leaves text without an address alone', () => {
    expect(scrubString('no at-sign here, 12@34')).toBe('no at-sign here, 12@34');
  });
});

describe('scrubEvent', () => {
  it('masks sensitive headers, drops cookies, keeps harmless headers', () => {
    const out = scrubEvent(ev({
      request: {
        url: 'https://app.test/api/feed',
        headers: { Authorization: 'Bearer abc', Cookie: 'a=b', 'X-Forwarded-For': '1.2.3.4', 'x-device-token': 't', 'Accept': 'json' },
        cookies: { a: 'b' },
      },
    }));
    expect(out.request?.headers).toEqual({
      Authorization: '[scrubbed]', Cookie: '[scrubbed]', 'X-Forwarded-For': '[scrubbed]', 'x-device-token': '[scrubbed]', Accept: 'json',
    });
    expect(out.request?.cookies).toBeUndefined();
  });

  it('drops the whole body of an auth route', () => {
    for (const path of ['/api/auth/login', '/api/admin/login', '/api/garmin/authenticate', '/api/garmin/ticket-auth', '/api/athletes/connect', '/api/join/groups', '/api/account/delete']) {
      const out = scrubEvent(ev({ request: { url: `https://app.test${path}`, data: { note: 'hello' } } }));
      expect(out.request?.data, path).toBeUndefined();
    }
  });

  it('does not treat lookalike paths as auth routes, but still scrubs their body', () => {
    const out = scrubEvent(ev({ request: { url: 'https://app.test/api/accounting', data: { note: 'hi', email: 'a@x.org', nested: { token: 't', ok: 1 } } } }));
    expect(out.request?.data).toEqual({ note: 'hi', email: '[scrubbed]', nested: { token: '[scrubbed]', ok: 1 } });
  });

  it('scrubs emails in the url and query string', () => {
    const out = scrubEvent(ev({ request: { url: 'https://app.test/api/x?e=a@x.org', query_string: 'e=a@x.org&n=1' } }));
    expect(out.request?.url).toBe('https://app.test/api/x?e=[email]');
    expect(out.request?.query_string).toBe('e=[email]&n=1');
  });

  it('keeps only the user id', () => {
    expect(scrubEvent(ev({ user: { id: 'u1', email: 'a@x.org', ip_address: '1.1.1.1', username: 'n' } })).user).toEqual({ id: 'u1' });
    expect(scrubEvent(ev({ user: { email: 'a@x.org' } })).user).toBeUndefined();
  });

  it('scrubs the message, exception values, breadcrumbs, extra and contexts', () => {
    const out = scrubEvent(ev({
      message: 'failed for a@x.org',
      exception: { values: [{ value: 'bad b@y.org' }, { type: 'Error' }] },
      breadcrumbs: [{ message: 'sent to c@z.org', data: { full_name: 'Dana', url: '/x?e=d@z.org' } }, { category: 'ui' }],
      extra: { first_name: 'A', list: [{ password: 'p', k: 'e@z.org' }] },
      contexts: { app: { code: '123456', build: 5 } },
    }));
    expect(out.message).toBe('failed for [email]');
    expect(out.exception?.values?.[0].value).toBe('bad [email]');
    expect(out.breadcrumbs?.[0].message).toBe('sent to [email]');
    expect(out.breadcrumbs?.[0].data).toEqual({ full_name: '[scrubbed]', url: '/x?e=[email]' });
    expect(out.breadcrumbs?.[1]).toEqual({ category: 'ui', message: undefined, data: undefined });
    expect(out.extra).toEqual({ first_name: '[scrubbed]', list: [{ password: '[scrubbed]', k: '[email]' }] });
    expect(out.contexts).toEqual({ app: { code: '[scrubbed]', build: 5 } });
  });

  it('never sends a Sign in with Apple code, token or nonce, nor any body of the public join form', () => {
    const secret = { appleAuthorizationCode: 's1', appleIdentityToken: 's2', appleNonce: 's3', authorizationCode: 's4', identityToken: 's5', nonce: 's6', client_secret: 's7', apple_sub: 's8', groupId: 'g' };
    const out = scrubEvent(ev({ extra: { body: secret }, request: { url: 'https://x.org/api/other', data: { ...secret } } }));
    expect(JSON.stringify(out)).not.toMatch(/s[1-8]"/);
    expect(JSON.stringify(out)).toContain('"groupId":"g"');
    expect(scrubEvent(ev({ request: { url: 'https://x.org/api/public/signup', data: { phone: '1' } } })).request?.data).toBeUndefined();
  });

  it('tolerates an event with nothing to scrub', () => {
    expect(scrubEvent(ev({}))).toEqual({});
  });
});
