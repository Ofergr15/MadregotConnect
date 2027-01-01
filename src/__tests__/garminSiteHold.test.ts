// After Garmin limits one website sign-in, the next members are told when to come back before a password or a code is spent. Synthetic data only.
import { beforeEach, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ login: vi.fn(), verify: vi.fn(), resume: vi.fn(), rows: [] as unknown[], db: null as unknown }));
vi.mock('@/lib/garmin/auth-mfa', async (real) => ({ ...(await real<object>()), garminLogin: h.login, garminVerifyMfa: h.verify, garminResumeMfa: h.resume }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async (e: { meta: unknown }) => { h.rows.push(e.meta); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/garmin/store-auth', () => ({
  resolveGarminTarget: async (_r: unknown, _d: unknown, b: { who?: string }) => ({ target: { athleteId: b.who ?? 'a' } }),
  storeGarminAuth: async () => ({ ok: true, watchResent: 0 }),
}));

import { POST } from '@/app/api/garmin/authenticate/route';
import { garminHeldError } from '@/lib/garmin/auth-mfa';
import { resetHeldTries } from '@/lib/garmin/connect-tries';
import { HOLD_MAX_MS, nextHold, parseHold, SITE_HOLD_KEY } from '@/lib/garmin/site-hold';

const MIN = 60_000;
const NOW = Date.parse('2027-01-01T18:00:00Z');
const LIMITED = { error: 'x', why: { code: 'rate_limited', askedGarmin: true } };
const OK = { success: true, tokens: { oauth1: {}, oauth2: {} } };
const post = async (body: object) => {
  const r = await POST(new Request('http://t/x', { method: 'POST', body: JSON.stringify(body) }) as never);
  return { status: r.status, body: await r.json() };
};
const signIn = (who: string) => post({ who, email: `${who}@example.test`, password: 'pw', timeZone: 'Asia/Jerusalem' });
let mem: ReturnType<typeof createMemoryDb>;
const stored = () => mem.tables.app_settings.filter((r) => r.key === SITE_HOLD_KEY);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  const columns = (expected as { tables: Record<string, { columns: object }> }).tables.app_settings.columns;
  mem = createMemoryDb({ schema: { app_settings: Object.keys(columns) } });
  h.db = mem.client; h.rows.length = 0; resetHeldTries();
  h.login.mockReset().mockResolvedValue(OK); h.verify.mockReset().mockResolvedValue(OK); h.resume.mockReset().mockResolvedValue(OK);
});

it('one refusal: the next sign-in is told the time, and Garmin is not asked', async () => {
  h.login.mockResolvedValueOnce(LIMITED);
  expect((await signIn('a')).status).toBe(429);
  const next = await signIn('b');
  expect(next).toMatchObject({ status: 429, body: { code: 'garmin_busy', askedGarmin: false, retryAt: '2027-01-01T18:05:00.000Z' } });
  expect(next.body.error).toContain('20:05');
  expect(h.login).toHaveBeenCalledTimes(1);
  expect(h.rows).toEqual([{ code: 'rate_limited', via: 'website', askedGarmin: true }, { code: 'rate_limited', via: 'website', askedGarmin: false }]);
});
it('at the time it named, a sign-in goes through, and the pause is gone', async () => {
  h.login.mockResolvedValueOnce(LIMITED);
  await signIn('a');
  vi.setSystemTime(NOW + 5 * MIN);
  expect((await signIn('b')).body).toMatchObject({ connected: true });
  expect(stored()).toEqual([]);
});
it('whoever already has a code finishes during the pause', async () => {
  h.login.mockResolvedValueOnce(LIMITED);
  await signIn('a');
  expect((await post({ sessionId: 's', mfaCode: '123456' })).status).toBe(200);
  await signIn('b'); h.verify.mockResolvedValueOnce(LIMITED);
  expect((await post({ sessionId: 's', mfaCode: '123456' })).status).toBe(429);
  expect((await post({ resumeSessionId: 'r' })).status).toBe(200);
});
it('a wrong password, a locked account or our own brake pauses nobody', async () => {
  for (const why of [{ code: 'refused', askedGarmin: true }, { code: 'account_locked', askedGarmin: true }, { code: 'rate_limited', askedGarmin: false }]) {
    h.login.mockResolvedValueOnce({ error: 'x', why });
    await signIn('a');
  }
  expect(stored()).toEqual([]);
});
it('a database that does not answer never stops a sign-in', async () => {
  h.db = {};
  h.login.mockResolvedValueOnce(LIMITED);
  expect((await signIn('a')).status).toBe(429);
  expect((await signIn('b')).status).toBe(200);
});
it('the pause grows to 15 minutes while Garmin goes on refusing, and starts over after a quiet half hour', () => {
  const one = nextHold(null, NOW);
  expect(one.until).toBe(NOW + 5 * MIN);
  expect(nextHold(one, NOW + MIN)).toBe(one);
  const two = nextHold(one, one.until); const three = nextHold(two, two.until); const four = nextHold(three, three.until);
  expect([two.ms, three.ms, four.ms]).toEqual([10 * MIN, HOLD_MAX_MS, HOLD_MAX_MS]);
  expect(nextHold(four, four.until + 31 * MIN).ms).toBe(5 * MIN);
  expect(nextHold(null, NOW + 1).until % MIN).toBe(0);
});
it('a stored value that is not a pause, or one that never ends, is none', () => {
  for (const v of [null, '', '{', '{}', '[]', 'null', '{"until":"x","ms":1}', JSON.stringify({ until: NOW + 60 * MIN, ms: 1 })]) expect(parseHold(v, NOW)).toBeNull();
});
it('the server and the website say the same words', () => {
  expect(garminHeldError(Date.parse('2026-12-28T10:15:00Z'))).toBe(he.garminBusy.held.replace('{time}', '12:15'));
});
