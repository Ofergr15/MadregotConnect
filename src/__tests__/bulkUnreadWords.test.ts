// The web's coach sheets, when the server could not read a trainee's coaches (503): their own words, not the server's English.
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/bearer-headers', async (orig) => ({ ...(await orig<object>()), bearerHeaders: async () => ({}) }));
const { postBulk } = await import('@/components/academy/ManageMembersSheets');
afterEach(() => { vi.unstubAllGlobals(); });

it('says that the save failed', async () => {
  const answer = (status: number, body: object) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
  const t = ((key: string) => key) as never;
  const ask = () => postBulk(t, { athleteIds: ['a', 'b'], action: 'addCoach', coachIds: ['c'] });
  answer(503, { error: 'Could not read whose trainee this is. Nothing was changed.', code: 'unavailable' });
  expect(await ask()).toEqual({ ok: false, failed: 2, error: 'saveFailed' });
  answer(400, { error: 'as before' });
  expect(await ask()).toEqual({ ok: false, failed: 2, error: 'as before' });
});
