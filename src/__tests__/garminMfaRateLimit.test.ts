import { beforeEach, describe, expect, it, vi } from 'vitest';

// P0 17.12: members entered a correct MFA code and got "אימות הזיהוי הדו-שלבי נכשל. נסו שוב."
// Prod log: "Garmin MFA verify error: AxiosError 429" — Garmin accepted the code (ticket issued)
// and then rate-limited the OAuth ticket exchange; the catch-all reported it as a failed code.

const calls: string[] = [];
let preauthStatuses: number[] = [];
let exchangeStatuses: number[] = [];
let ssoPosts = 0;
let ssoStatus = 302;

const captured: Array<{ msg: string; ctx: { tags: Record<string, string> } }> = [];
vi.mock('@sentry/nextjs', () => ({
  captureMessage: (msg: string, ctx: { tags: Record<string, string> }) => { captured.push({ msg, ctx }); },
}));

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
      post: async (url: string) => {
        calls.push(url);
        const st = exchangeStatuses.shift() ?? 200;
        if (st !== 200) throw axiosErr(st, url);
        return { data: { access_token: 'a' } };
      },
      create: () => {
        let onRes: ((r: unknown) => unknown) | null = null;
        return {
          interceptors: { response: { use: (ok: (r: unknown) => unknown) => { onRes = ok; } } },
          post: async (url: string) => {
            ssoPosts++;
            const res = ssoStatus === 302
              ? { status: 302, headers: { location: 'https://sso.garmin.com/sso/embed?ticket=ST-1-SECRETTICKET' }, data: '', config: { url } }
              : { status: ssoStatus, headers: {}, data: '', config: { url } };
            return onRes ? onRes(res) : res;
          },
          get,
        };
      },
    },
  };
});

vi.useFakeTimers({ toFake: ['setTimeout'] });
const { encryptSession, garminFinishLaterError, garminResumeMfa, garminVerifyMfa, garminLogin, GARMIN_BRAKE_ERROR, GARMIN_RATE_LIMITED_ERROR } = await import('@/lib/garmin/auth-mfa');
const { resetGarminBrake, garminBrakeRemaining, tripGarminBrake, BRAKE_MS } = await import('@/lib/garmin/auth-guard');

const session = () => encryptSession({ cookies: ['SESSION=a'], csrf: 'c', signinParams: 'id=gauth-widget' });
const preauthCalls = () => calls.filter(u => u.includes('/preauthorized')).length;

async function run(id: string, code = '123456') {
  const p = garminVerifyMfa(id, code);
  await vi.runAllTimersAsync();
  return p;
}

beforeEach(() => {
  calls.length = 0; captured.length = 0; preauthStatuses = []; exchangeStatuses = []; ssoPosts = 0; ssoStatus = 302;
  resetGarminBrake();
});

describe('MFA verify when Garmin rate-limits the ticket exchange', () => {
  it('a 429 is not sent again 2 s later: Garmin is asked once, and the ticket is kept for the next tap', async () => {
    preauthStatuses = [429, 200];
    const r = await run(session());
    expect(r).toMatchObject({ error: garminFinishLaterError((r as { resumeUntil: number }).resumeUntil), resumeSessionId: expect.any(String) });
    expect(preauthCalls()).toBe(1);
  });

  it('the second step, after the ticket is spent, still gets its one repeat', async () => {
    exchangeStatuses = [429, 200];
    const r = await run(session());
    expect('success' in r && r.success).toBe(true);
    expect(preauthCalls()).toBe(1);
    expect(calls.filter(u => u.includes('/exchange/'))).toHaveLength(2);
  });

  it('a persistent 429 says it does not work now, not that the code failed', async () => {
    preauthStatuses = [429];
    const r = await run(session());
    expect(r).toMatchObject({ error: expect.stringMatching(/^החיבור ל-Garmin לא מצליח כרגע\./), why: { code: 'rate_limited', askedGarmin: true } });
    expect(GARMIN_RATE_LIMITED_ERROR).not.toContain('דקות');
  });

  it('a non-429 failure keeps the generic message and is not retried', async () => {
    preauthStatuses = [401];
    const r = await run(session());
    expect(r).toEqual({ error: 'אימות הזיהוי הדו-שלבי נכשל. נסו שוב.', why: { code: 'refused', askedGarmin: true } });
    expect(preauthCalls()).toBe(1);
  });
});

describe('resume: the accepted code is not burned', () => {
  it('a persistent 429 hands back a resume session; resuming retries only the exchange', async () => {
    preauthStatuses = [429];
    const r = await run(session());
    const resume = 'resumeSessionId' in r ? r.resumeSessionId : undefined;
    expect(resume).toBeTruthy();
    expect(resume).not.toContain('SECRETTICKET'); // sealed, not readable
    expect(ssoPosts).toBe(1);

    resetGarminBrake(); // the 60 s have passed
    preauthStatuses = [200];
    const again = await run(resume!, '');  // even an emptied code field is fine on resume
    expect('success' in again && again.success).toBe(true);
    expect(ssoPosts).toBe(1); // the code was NOT re-submitted to Garmin's SSO
  });

  it('a resume whose ticket Garmin no longer honours says start over', async () => {
    preauthStatuses = [429];
    const r = await run(session());
    resetGarminBrake();
    preauthStatuses = [401];
    const again = await run((r as { resumeSessionId: string }).resumeSessionId);
    expect(again).toEqual({ error: 'אימות הזיהוי הדו-שלבי נכשל. יש להתחיל את ההתחברות מחדש.', why: { code: 'refused', askedGarmin: true } });
  });
});

describe('until when a kept sign-in can be finished', () => {
  const kept = (ms: number) => encryptSession({ cookies: ['SESSION=a'], csrf: 'c', signinParams: 'id=gauth-widget' }, Date.now() + ms);
  it('the time it really ends, also on the next tap, and not "no need to try today"', async () => {
    preauthStatuses = [429];
    const at = Date.now();
    const r = await run(session()) as { error: string; resumeSessionId: string; resumeUntil: number };
    expect(r.resumeUntil - at).toBeGreaterThanOrEqual(15 * 60_000 - 1000);
    expect(r.resumeUntil - at).toBeLessThan(15 * 60_000 + 5000);
    expect(r.error).toContain('בלי להיכנס שוב עד ');
    expect(r.error).toContain('ייתכן שגם זה לא יצליח.');
    expect(r.error).not.toContain('אין צורך לנסות שוב היום');
    resetGarminBrake();
    preauthStatuses = [429];
    const again = await garminResumeMfa(r.resumeSessionId);
    expect(again).toMatchObject({ error: r.error, resumeUntil: r.resumeUntil });   // the end does not move
  });
  it('one that ends before our own minute is over promises nothing', async () => {
    preauthStatuses = [429];
    const r = await run(kept(45_000));
    expect(r).toMatchObject({ error: GARMIN_RATE_LIMITED_ERROR, resumeSessionId: expect.any(String) });
    expect(r).not.toHaveProperty('resumeUntil');
  });
  it("is said in the device's clock, else in Israel's", () => {
    const at = Date.parse('2026-12-28T10:15:59Z');
    for (const [zone, time] of [[undefined, '12:15'], ['Europe/Rome', '11:15'], ['nowhere', '12:15'], [5, '12:15']] as const) expect(garminFinishLaterError(at, zone)).toContain(`עד ${time}.`);
  });
});

describe('server-wide 429 brake', () => {
  it('a 429 holds Garmin for 60 s, then releases', async () => {
    preauthStatuses = [429];
    await run(session());
    expect(garminBrakeRemaining()).toBeGreaterThan(BRAKE_MS - 1000);
    expect(garminBrakeRemaining(Date.now() + BRAKE_MS + 1)).toBe(0);
  });

  it('while braked, a new login never reaches Garmin', async () => {
    tripGarminBrake();
    const r = await garminLogin('x@example.com', 'pw');
    expect(r).toEqual({ error: GARMIN_BRAKE_ERROR, why: { code: 'rate_limited', askedGarmin: false } });
    expect(calls).toHaveLength(0);
  });

  it('while braked, an MFA verify keeps the member\'s session instead of burning the code', async () => {
    tripGarminBrake();
    const id = session();
    const r = await run(id);
    expect(r).toEqual({ error: GARMIN_BRAKE_ERROR, resumeSessionId: id, why: { code: 'rate_limited', askedGarmin: false } });
    expect(ssoPosts).toBe(0);
  });
});

describe('Sentry: every Garmin auth failure, tagged, nothing secret', () => {
  it('a 429 on the exchange is captured with step, status and path only', async () => {
    preauthStatuses = [429];
    await run(session());
    expect(captured).toHaveLength(1);
    expect(captured[0].ctx.tags).toEqual({
      garmin_step: 'oauth_preauthorized', garmin_status: '429', garmin_path: '/oauth-service/oauth/preauthorized',
    });
    expect(JSON.stringify(captured)).not.toMatch(/SECRETTICKET|ticket=|SESSION=|@/);
  });

  it('a 4xx from the SSO (which never throws) is captured too', async () => {
    ssoStatus = 403;
    await run(session());
    const steps = captured.map(c => `${c.ctx.tags.garmin_step}:${c.ctx.tags.garmin_status}`);
    expect(steps).toContain('mfa_verify:403');
    expect(JSON.stringify(captured)).not.toMatch(/SESSION=|@/);
  });

  it('a non-429 exchange failure is captured and does not brake', async () => {
    preauthStatuses = [401];
    await run(session());
    expect(captured.map(c => c.ctx.tags.garmin_status)).toEqual(['401']);
    expect(garminBrakeRemaining()).toBe(0);
  });
});
