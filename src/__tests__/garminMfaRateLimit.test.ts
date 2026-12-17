import { beforeEach, describe, expect, it, vi } from 'vitest';

// P0 17.12: members entered a correct MFA code and got "אימות הזיהוי הדו-שלבי נכשל. נסו שוב."
// Prod log: "Garmin MFA verify error: AxiosError 429" — Garmin accepted the code (ticket issued)
// and then rate-limited the OAuth ticket exchange; the catch-all reported it as a failed code.

const calls: string[] = [];
let preauthStatuses: number[] = [];

function axiosErr(status: number, url: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    name: 'AxiosError', response: { status }, config: { url },
  });
}

vi.mock('axios', () => {
  const get = async (url: string) => {
    calls.push(url);
    if (url.includes('oauth_consumer')) return { data: { consumer_key: 'k', consumer_secret: 's' } };
    if (url.includes('/preauthorized')) {
      const st = preauthStatuses.shift() ?? 200;
      if (st !== 200) throw axiosErr(st, url);
      return { data: 'oauth_token=t&oauth_token_secret=ts' };
    }
    return { status: 200, headers: {}, data: '' };
  };
  return {
    default: {
      get,
      post: async (url: string) => { calls.push(url); return { data: { access_token: 'a' } }; },
      create: () => ({
        post: async () => ({ status: 302, headers: { location: 'https://sso.garmin.com/sso/embed?ticket=ST-1-abc' }, data: '' }),
        get,
      }),
    },
  };
});

vi.useFakeTimers({ toFake: ['setTimeout'] });
const { encryptSession, garminVerifyMfa, GARMIN_RATE_LIMITED_ERROR } = await import('@/lib/garmin/auth-mfa');

const session = () => encryptSession({ cookies: ['SESSION=a'], csrf: 'c', signinParams: 'id=gauth-widget' });

async function run(code: string) {
  const p = garminVerifyMfa(session(), code);
  await vi.runAllTimersAsync();
  return p;
}

beforeEach(() => { calls.length = 0; preauthStatuses = []; });

describe('MFA verify when Garmin rate-limits the ticket exchange', () => {
  it('a one-off 429 is retried and the member is connected', async () => {
    preauthStatuses = [429, 200];
    const r = await run('123456');
    expect('success' in r && r.success).toBe(true);
    expect(calls.filter(u => u.includes('/preauthorized'))).toHaveLength(2);
  });

  it('a persistent 429 says Garmin is limiting, not that the code failed', async () => {
    preauthStatuses = [429, 429];
    const r = await run('123456');
    expect(r).toEqual({ error: GARMIN_RATE_LIMITED_ERROR });
  });

  it('a non-429 failure keeps the generic message and is not retried', async () => {
    preauthStatuses = [401];
    const r = await run('123456');
    expect(r).toEqual({ error: 'אימות הזיהוי הדו-שלבי נכשל. נסו שוב.' });
    expect(calls.filter(u => u.includes('/preauthorized'))).toHaveLength(1);
  });
});
