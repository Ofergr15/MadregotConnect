// POST/DELETE /api/activities/[id]/kudos (the in-app button and the 👍 on a push) and
// POST /api/push/unsubscribe read their body with a bare request.json(): a body that is
// not JSON threw inside the try, `null` threw on the destructure, and both came back as a
// 500 rather than the 400 a missing athleteId/endpoint already gets.
import { describe, expect, it, vi } from 'vitest';

const from = vi.fn(() => { throw new Error('the DB must not be reached'); });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a1', isStaff: false, isSuperUser: false } }),
  mayActFor: () => true,
}));

const BAD = [['not JSON', '{oops'], ['null', 'null'], ['a number', '5'], ['a non-string id', JSON.stringify({ athleteId: 7, endpoint: 7 })]];
const req = (body: string, method = 'POST') => new Request('http://x', { method, body, headers: { 'content-type': 'application/json' } });
const ctx = { params: Promise.resolve({ id: 'act1' }) };

describe('kudos and push unsubscribe — a bad body is a 400', () => {
  it.each(BAD)('kudos POST with %s', async (_n, body) => {
    const { POST } = await import('@/app/api/activities/[id]/kudos/route');
    expect((await POST(req(body), ctx)).status).toBe(400);
  });
  it.each(BAD)('kudos DELETE with %s', async (_n, body) => {
    const { DELETE } = await import('@/app/api/activities/[id]/kudos/route');
    expect((await DELETE(req(body, 'DELETE'), ctx)).status).toBe(400);
  });
  it.each(BAD)('push unsubscribe with %s', async (_n, body) => {
    const { POST } = await import('@/app/api/push/unsubscribe/route');
    expect((await POST(req(body))).status).toBe(400);
  });
  it('never reached the DB', () => expect(from).not.toHaveBeenCalled());
});
