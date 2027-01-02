// Garmin says the account is locked: a reason of its own, not "refused". No request leaves: axios is a stand-in.
import { beforeEach, expect, it, vi } from 'vitest';
import { garminErrorKey } from '@/lib/garmin/error-words';
import he from '../../messages/he.json';

const h = vi.hoisted(() => ({ page: '', status: 200 }));
vi.mock('@sentry/nextjs', () => ({ captureMessage: () => {} }));
vi.mock('axios', () => ({
  default: {
    create: () => ({
      interceptors: { response: { use: () => {} } },
      get: async () => ({ status: 200, headers: {}, data: '<input name="_csrf" value="c">' }),
      post: async () => ({ status: h.status, headers: {}, data: h.page }),
    }),
  },
}));
const { garminLogin } = await import('@/lib/garmin/auth-mfa');
const { isLimit, tryAnswer } = await import('@/lib/garmin/connect-tries');
beforeEach(() => { h.status = 200; vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('a locked account has its own code, is not our limit, and says the same words', async () => {
  h.page = 'Your account is locked';
  const r = await garminLogin('x@example.test', 'pw') as { error: string; why: Parameters<typeof tryAnswer>[0] };
  expect(r).toEqual({ error: 'החשבון נחסם זמנית. נסו שוב בעוד כמה דקות.', why: { code: 'account_locked', askedGarmin: true } });
  expect([isLimit(r.why), tryAnswer(r.why)]).toEqual([false, {}]);
});
it('a wrong password is still a refusal', async () => {
  h.page = 'Invalid sign in';
  expect(await garminLogin('x@example.test', 'pw')).toMatchObject({ why: { code: 'refused', askedGarmin: true } });
});
it.each([['its page says so', 200, 'Invalid sign in'], ['a bare 401', 401, '']])('refused details (%s): says to try on the Garmin site', async (_, status, page) => {
  Object.assign(h, { status, page });
  const r = await garminLogin('x@example.test', 'pw') as { error: string; why: unknown };
  expect(r.error).toBe(he.profile.garminBadDetails);
  expect(garminErrorKey(401, r)).toBe('garminBadDetails');
  expect(r.why).toEqual({ code: 'refused', askedGarmin: true });
});
