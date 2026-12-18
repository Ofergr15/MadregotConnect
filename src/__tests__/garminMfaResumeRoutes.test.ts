import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q-191: both MFA routes accept `{ resumeSessionId }` with no code and resume through
// garminResumeMfa; the used code is never passed to garminVerifyMfa again.

const h = vi.hoisted(() => ({
  verify: vi.fn(),
  resume: vi.fn(),
  login: vi.fn(),
}));

vi.mock('@/lib/garmin/auth-mfa', () => ({
  GARMIN_RATE_LIMITED_ERROR: 'RATE',
  garminLogin: h.login,
  garminVerifyMfa: h.verify,
  garminResumeMfa: h.resume,
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/garmin/store-auth', () => ({
  resolveGarminTarget: async () => ({ target: { id: 'me' } }),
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
