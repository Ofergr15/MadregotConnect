import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q-191: both MFA routes accept `{ resumeSessionId }` with no code and resume through
// garminResumeMfa; the used code is never passed to garminVerifyMfa again.

const h = vi.hoisted(() => ({
  verify: vi.fn(),
  resume: vi.fn(),
  login: vi.fn(),
  rows: [] as unknown[],
  down: false,
}));

vi.mock('@/lib/garmin/auth-mfa', () => ({
  GARMIN_RATE_LIMITED_ERROR: 'RATE',
  garminFinishLaterError: (until: number, zone?: string) => `until ${until} ${zone}`,
  garminLogin: h.login,
  garminVerifyMfa: h.verify,
  garminResumeMfa: h.resume,
}));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async (e: { step: string; athleteId: string; meta: unknown }) => { h.rows.push([e.step, e.athleteId, e.meta]); if (h.down) throw new Error('down'); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/garmin/store-auth', () => ({
  resolveGarminTarget: async () => ({ target: { athleteId: 'ath' } }),
  storeGarminAuth: async () => ({ ok: true, watchResent: 0 }),
}));
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: vi.fn(async () => ({ ok: true, user: { athleteId: 'ath' } })),
  authError: () => new Response('{}', { status: 401 }),
}));
vi.mock('@/lib/data-sources/server', () => ({
  storeGarminTokens: vi.fn(async () => {}),
  loadDataSourcesStatus: vi.fn(async () => ({})),
}));
vi.mock('@/lib/data-sources/after-connect', () => ({ afterGarminConnect: async () => ({ watchResent: 0 }) }));

import { POST as authenticatePOST } from '@/app/api/garmin/authenticate/route';
import { POST as passwordPOST } from '@/app/api/me/data-sources/garmin/password/route';
import { resetHeldTries } from '@/lib/garmin/connect-tries';
import { mfaTapBody, nextResumeSessionId, resumeNeedsRestart } from '@/lib/garmin/mfa-client';

const req = (body: unknown) => new Request('http://t/x', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer j' },
});

const routes = [
  ['/api/garmin/authenticate', (b: unknown) => authenticatePOST(req(b) as never)],
  ['/api/me/data-sources/garmin/password', (b: unknown) => passwordPOST(req(b))],
] as const;

beforeEach(() => {
  h.verify.mockReset().mockResolvedValue({ success: true, tokens: { oauth1: {}, oauth2: {} } });
  h.resume.mockReset().mockResolvedValue({ success: true, tokens: { oauth1: {}, oauth2: {} } });
  h.login.mockReset();
  h.rows.length = 0; h.down = false; resetHeldTries();
});

describe.each(routes)('%s resume tap', (_name, post) => {
  it('{ resumeSessionId } resumes and never re-verifies a code', async () => {
    const res = await post({ email: 'a@b.c', resumeSessionId: 'R1' });
    expect(res.status).toBe(200);
    expect(h.resume).toHaveBeenCalledWith('R1');
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.login).not.toHaveBeenCalled();
  });

  it('a resume id wins even if a stale code rides along', async () => {
    await post({ email: 'a@b.c', resumeSessionId: 'R1', mfaCode: '123456', sessionId: 'S0' });
    expect(h.resume).toHaveBeenCalledWith('R1');
    expect(h.verify).not.toHaveBeenCalled();
  });

  it('rate-limited resume: 429 and a new resume id for the next tap', async () => {
    h.resume.mockResolvedValue({ error: 'RATE', resumeSessionId: 'R2' });
    const res = await post({ email: 'a@b.c', resumeSessionId: 'R1' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'RATE', resumeSessionId: 'R2' });
  });

  it.each([[true, {}], [false, { retryAfterSec: 1 }]])('a limit says whether Garmin was asked (%s), and is one row', async (askedGarmin, extra) => {
    h.down = true;   // the row fails too: the answer is the same
    h.login.mockResolvedValue({ error: 'X', why: { code: 'rate_limited', askedGarmin } });
    const res = await post({ email: 'a@b.c', password: 'pw' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'X', code: 'garmin_busy', askedGarmin, ...extra });
    expect(h.rows).toEqual([['garmin_connect_failed', 'ath', { code: 'rate_limited', via: _name.includes('/me/') ? 'app' : 'website', askedGarmin }]]);
  });
  it('a wrong password answers as before, and is one row with no address in it', async () => {
    h.login.mockResolvedValue({ error: 'WRONG', why: { code: 'refused', askedGarmin: true } });
    const res = await post({ email: 'a@b.c', password: 'pw' });
    expect([res.status, await res.json()]).toEqual([401, { error: 'WRONG' }]);
    expect(h.rows).toHaveLength(1);
    expect(JSON.stringify(h.rows)).not.toMatch(/a@b|pw|WRONG/);
  });

  it('a kept sign-in: until when it can be finished, in the clock the device sent', async () => {
    const until = Date.parse('2026-12-28T10:15:00Z');
    h.verify.mockResolvedValue({ error: 'X', resumeSessionId: 'R2', resumeUntil: until, why: { code: 'rate_limited', askedGarmin: true } });
    const res = await post({ email: 'a@b.c', sessionId: 'S0', mfaCode: '123456', timeZone: 'Europe/Rome' });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: `until ${until} Europe/Rome`, code: 'garmin_busy', askedGarmin: true, resumeSessionId: 'R2', resumeUntil: '2026-12-28T10:15:00.000Z' });
  });

  it('dead resume id: 401 with the server error and no resume id', async () => {
    h.resume.mockResolvedValue({ error: 'EXPIRED' });
    const res = await post({ email: 'a@b.c', resumeSessionId: 'bad' });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'EXPIRED' });
  });

  it('a fresh code with no resume id still goes through garminVerifyMfa', async () => {
    const res = await post({ email: 'a@b.c', sessionId: 'S0', mfaCode: '123456' });
    expect(res.status).toBe(200);
    expect(h.verify).toHaveBeenCalledWith('S0', '123456');
    expect(h.resume).not.toHaveBeenCalled();
  });
});

describe('mfa-client helpers', () => {
  it('a resume id replaces the code and the login session in the tap body', () => {
    expect(mfaTapBody('123456', 'S0', 'R1')).toEqual({ resumeSessionId: 'R1' });
    expect(mfaTapBody('123456', 'S0', null)).toEqual({ mfaCode: '123456', sessionId: 'S0' });
  });

  it('keeps only a real resume id from an answer', () => {
    expect(nextResumeSessionId({ error: 'x', resumeSessionId: 'R2' })).toBe('R2');
    expect(nextResumeSessionId({ error: 'x' })).toBeNull();
    expect(nextResumeSessionId({ resumeSessionId: '' })).toBeNull();
    expect(nextResumeSessionId(null)).toBeNull();
  });

  it('a failed resume with no new id sends the member back for a new code', () => {
    expect(resumeNeedsRestart(true, false, { error: 'EXPIRED' })).toBe(true);
    expect(resumeNeedsRestart(true, false, { error: 'RATE', resumeSessionId: 'R2' })).toBe(false);
    expect(resumeNeedsRestart(false, false, { error: 'bad code' })).toBe(false);
    expect(resumeNeedsRestart(true, true, {})).toBe(false);
  });
});
