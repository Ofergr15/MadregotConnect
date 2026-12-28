import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q-191: the retry tap after a rate-limited exchange re-sent the spent MFA code, and Garmin's
// SSO answered without a ticket ("MFA verify - no ticket", auth-mfa.ts). The retry now sends
// only `resumeSessionId`; garminResumeMfa exchanges the sealed ticket and never posts a code.
// Mocks only — no Garmin call leaves the test.

let preauthStatuses: number[] = [];
let ssoPosts = 0;
const ssoBodies: string[] = [];

vi.mock('@sentry/nextjs', () => ({ captureMessage: () => {} }));

function axiosErr(status: number, url: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    name: 'AxiosError', response: { status }, config: { url },
  });
}

vi.mock('axios', () => {
  const get = async (url: string) => {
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
      post: async () => ({ data: { access_token: 'a' } }),
      create: () => ({
        interceptors: { response: { use: () => {} } },
        post: async (url: string, body: string) => {
          ssoPosts++;
          ssoBodies.push(body);
          return { status: 302, headers: { location: 'https://sso.garmin.com/sso/embed?ticket=ST-1-SECRETTICKET' }, data: '', config: { url } };
        },
        get,
      }),
    },
  };
});

vi.useFakeTimers({ toFake: ['setTimeout'] });
const mod = await import('@/lib/garmin/auth-mfa');
const { encryptSession, garminVerifyMfa, garminResumeMfa, GARMIN_BRAKE_ERROR, garminFinishLaterError, MFA_RESUME_EXPIRED_ERROR } = mod;
const { resetGarminBrake, tripGarminBrake } = await import('@/lib/garmin/auth-guard');

const session = () => encryptSession({ cookies: ['SESSION=a'], csrf: 'c', signinParams: 'id=gauth-widget' });

async function settle<T>(p: Promise<T>) {
  await vi.runAllTimersAsync();
  return p;
}

/** Garmin limited the exchange and the sign-in is kept: the sentence says until when it can be finished. */
function expectFinishLater(r: unknown) {
  const until = (r as { resumeUntil?: number }).resumeUntil!;
  expect(until).toBeGreaterThan(Date.now());
  expect(r).toMatchObject({ error: garminFinishLaterError(until), why: { code: 'rate_limited', askedGarmin: true } });
}

/** First tap: Garmin accepts the code, the exchange is 429. */
async function firstTapRateLimited() {
  preauthStatuses = [429];
  const r = await settle(garminVerifyMfa(session(), '123456'));
  expectFinishLater(r);
  const resume = (r as { resumeSessionId?: string }).resumeSessionId;
  expect(resume).toBeTruthy();
  return resume!;
}

beforeEach(() => {
  preauthStatuses = []; ssoPosts = 0; ssoBodies.length = 0;
  resetGarminBrake();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('garminResumeMfa (Q-191)', () => {
  it('first tap consumes the code; the resume tap exchanges the sealed ticket without re-posting a code', async () => {
    const resume = await firstTapRateLimited();
    expect(ssoPosts).toBe(1);
    expect(resume).not.toContain('SECRETTICKET');

    resetGarminBrake(); // the 60 s brake has passed
    preauthStatuses = [200];
    const r = await settle(garminResumeMfa(resume));
    expect('success' in r && r.success).toBe(true);
    expect(ssoPosts).toBe(1); // the spent code never went back to the SSO
  });

  it('still braked: the resume id is handed back untouched and Garmin is not called', async () => {
    const resume = await firstTapRateLimited();
    tripGarminBrake();
    const before = preauthStatuses.length;
    const r = await settle(garminResumeMfa(resume));
    expect(r).toEqual({ error: GARMIN_BRAKE_ERROR, resumeSessionId: resume, why: { code: 'rate_limited', askedGarmin: false } });
    expect(preauthStatuses.length).toBe(before);
  });

  it('resume rate-limited again: a fresh resume id comes back (asked once)', async () => {
    const resume = await firstTapRateLimited();
    resetGarminBrake();
    preauthStatuses = [429];
    const r = await settle(garminResumeMfa(resume));
    expectFinishLater(r);
    expect((r as { resumeSessionId?: string }).resumeSessionId).toBeTruthy();
    expect(preauthStatuses).toHaveLength(0);
    expect(ssoPosts).toBe(1);
  });

  it.each([
    ['garbage', 'not-a-sealed-session'],
    ['tampered', () => { const s = Buffer.from(session(), 'base64'); s[s.length - 1] ^= 1; return s.toString('base64'); }],
    ['expired', () => encryptSession({ cookies: [], csrf: 'c', signinParams: 'p', ticket: 'ST-1-X' }, Date.now() - 1)],
    ['a login session with no ticket', () => session()],
  ])('%s resume id: a clear "new code" error, no SSO post, no "no ticket"', async (_n, make) => {
    const id = typeof make === 'function' ? make() : make;
    const r = await settle(garminResumeMfa(id));
    expect(r).toEqual({ error: MFA_RESUME_EXPIRED_ERROR });
    expect(ssoPosts).toBe(0);
    expect(MFA_RESUME_EXPIRED_ERROR).toMatch(/קוד אימות חדש/);
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('no ticket'), expect.anything());
  });

  it('a fresh code with no resume id still verifies normally', async () => {
    preauthStatuses = [200];
    const r = await settle(garminVerifyMfa(session(), '654321'));
    expect('success' in r && r.success).toBe(true);
    expect(ssoPosts).toBe(1);
    expect(ssoBodies[0]).toContain('mfa-code=654321');
  });
});
