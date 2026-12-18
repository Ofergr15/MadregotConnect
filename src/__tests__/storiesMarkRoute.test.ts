import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  caller: { athleteId: 'a1' as string | null, viewingAsBy: null as string | null },
  denied: null as Response | null,
  markSeen: vi.fn(async (..._a: unknown[]) => true),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => (h.denied ? { denied: h.denied } : { denied: null, caller: h.caller }),
}));
vi.mock('@/lib/stories/instances', () => ({ markSeen: h.markSeen }));

const { POST } = await import('@/app/api/stories/mark/route');

const post = (body: unknown) =>
  POST(new Request('http://x/api/stories/mark', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const good = { feature: 'weekly', period: '2026-12-13', mark: 'viewed' };

beforeEach(() => {
  h.caller = { athleteId: 'a1', viewingAsBy: null };
  h.denied = null;
  h.markSeen.mockClear();
});

describe('POST /api/stories/mark', () => {
  it('returns the auth refusal untouched', async () => {
    h.denied = new Response(null, { status: 401 });
    expect((await post(good)).status).toBe(401);
    expect(h.markSeen).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown feature', { ...good, feature: 'nope' }],
    ['missing feature', { period: good.period, mark: 'viewed' }],
    ['impossible calendar date', { ...good, period: '2026-02-31' }],
    ['non-date period', { ...good, period: 'last week' }],
    ['unknown mark', { ...good, mark: 'liked' }],
    ['missing mark', { feature: 'weekly', period: good.period }],
  ])('400 on %s, and writes nothing', async (_n, body) => {
    expect((await post(body)).status).toBe(400);
    expect(h.markSeen).not.toHaveBeenCalled();
  });

  it('400 when the caller has no athlete row', async () => {
    h.caller = { athleteId: null, viewingAsBy: null };
    expect((await post(good)).status).toBe(400);
    expect(h.markSeen).not.toHaveBeenCalled();
  });

  it('marks viewed on viewed_at for the caller only', async () => {
    const res = await post(good);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.markSeen).toHaveBeenCalledWith({}, 'a1', 'weekly', '2026-12-13', 'viewed_at', { preview: false, viewingAs: false });
  });

  it('marks shared on shared_at', async () => {
    await post({ ...good, feature: 'birthday', mark: 'shared' });
    expect(h.markSeen.mock.calls[0].slice(2)).toEqual(['birthday', '2026-12-13', 'shared_at', { preview: false, viewingAs: false }]);
  });

  it('tells markSeen when the caller is viewing as someone', async () => {
    h.caller = { athleteId: 'a1', viewingAsBy: 'owner' };
    await post(good);
    expect(h.markSeen.mock.calls[0][5]).toEqual({ preview: false, viewingAs: true });
  });
});
