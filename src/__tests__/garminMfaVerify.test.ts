import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q-099: PWA Garmin connect failed at "אמת קוד" with "אימות הזיהוי הדו-שלבי נכשל".

const posts: Array<{ url: string; body: string; cookie: string }> = [];
vi.mock('axios', () => ({
  default: {
    create: () => ({
      post: async (url: string, body: string, opts: { headers: Record<string, string> }) => {
        posts.push({ url, body, cookie: opts.headers.Cookie });
        // Garmin answers a good code with a redirect carrying the ticket.
        return { status: 302, headers: { location: 'https://sso.garmin.com/sso/embed?ticket=ST-1-abc' }, data: '' };
      },
      get: async () => ({ status: 200, headers: {}, data: '' }),
    }),
  },
}));

const mod = await import('@/lib/garmin/auth-mfa');
const exchange = vi.spyOn(mod, 'exchangeTicketForTokens');
const { cookieHeader, normalizeMfaCode, ssoUrl, encryptSession, garminVerifyMfa, MFA_SESSION_TTL_MS } = mod;

beforeEach(() => { posts.length = 0; exchange.mockReset(); });

describe('cookieHeader — a browser\'s jar, not a log of every Set-Cookie', () => {
  it('sends the LATEST value of a renewed cookie, once', () => {
    const h = cookieHeader(['SESSION=old; Path=/', 'GARMIN-SSO=1; Path=/', 'SESSION=new; Path=/; HttpOnly']);
    expect(h).toBe('GARMIN-SSO=1; SESSION=new');
    expect(h).not.toContain('old');
  });
  it('ignores empty and malformed entries', () => {
    expect(cookieHeader(['', 'novalue', 'A=1'])).toBe('A=1');
  });
});

describe('the code as typed or pasted', () => {
  it('keeps the digits only', () => {
    expect(normalizeMfaCode(' 123 456\n')).toBe('123456');
    expect(normalizeMfaCode('123-456')).toBe('123456');
    expect(normalizeMfaCode(undefined)).toBe('');
  });
});

describe('ssoUrl', () => {
  it('resolves a relative Location against the SSO host', () => {
    expect(ssoUrl('/sso/verifyMFA/loginEnterMfaCode?x=1')).toBe('https://sso.garmin.com/sso/verifyMFA/loginEnterMfaCode?x=1');
    expect(ssoUrl('https://sso.garmin.com/a')).toBe('https://sso.garmin.com/a');
  });
});

describe('garminVerifyMfa', () => {
  const session = () => encryptSession({
    cookies: ['SESSION=old; Path=/', 'SESSION=new; Path=/'], csrf: 'c1', signinParams: 'id=gauth-widget',
  });

  it('posts the digits with the current session cookie only', async () => {
    exchange.mockResolvedValue({ oauth1: {}, oauth2: {} } as never);
    await garminVerifyMfa(session(), ' 123 456 ');
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toContain('mfa-code=123456');
    expect(posts[0].cookie).toBe('SESSION=new');
  });

  it('a code with no digits is "wrong code", and Garmin is not asked', async () => {
    const r = await garminVerifyMfa(session(), 'abc');
    expect(r).toMatchObject({ error: 'קוד אימות שגוי. נסו שוב.' });
    expect(posts).toHaveLength(0);
  });

  it('the session lasts 15 minutes (an emailed code arrives late)', () => {
    expect(MFA_SESSION_TTL_MS).toBe(15 * 60 * 1000);
  });
});
