import { beforeEach, describe, expect, it, vi } from 'vitest';

/** /api/me/story-prefs — the caller's own story opt-outs. Synthetic data only. */

const s = {
  denied: null as Response | null,
  caller: { athleteId: 'me-1' as string | null, viewingAsBy: undefined as string | undefined },
  readResult: { data: null as unknown, error: null as { code?: string; message?: string } | null },
  updateError: null as unknown,
  updates: [] as unknown[],
};

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: vi.fn(async () => ({ denied: s.denied, caller: s.caller })),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let updating = false;
      const b: any = {
        select: () => b,
        update: (p: unknown) => { updating = true; s.updates.push(p); return b; },
        eq: () => (updating ? Promise.resolve({ error: s.updateError }) : b),
        maybeSingle: () => Promise.resolve(s.readResult),
      };
      return b;
    },
  }),
}));

import { GET, PUT } from '@/app/api/me/story-prefs/route';

const put = (body: unknown) =>
  PUT(new Request('http://x/', { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) }));

beforeEach(() => {
  s.denied = null;
  s.caller = { athleteId: 'me-1', viewingAsBy: undefined };
  s.readResult = { data: { story_prefs: {} }, error: null };
  s.updateError = null;
  s.updates = [];
});

describe('story-prefs route', () => {
  it('returns the gate response when denied', async () => {
    s.denied = new Response('{}', { status: 401 });
    expect((await GET(new Request('http://x/'))).status).toBe(401);
    expect((await put({ key: 'weekly', enabled: false })).status).toBe(401);
  });

  it('GET reads only known boolean keys', async () => {
    s.readResult = { data: { story_prefs: { weekly: false, junk: false, annual: 'no' } }, error: null };
    expect(await (await GET(new Request('http://x/'))).json()).toEqual({ ready: true, prefs: { weekly: false } });
  });

  it('GET reports not ready when the column is missing, 500 otherwise', async () => {
    s.readResult = { data: null, error: { code: '42703', message: 'x' } };
    expect(await (await GET(new Request('http://x/'))).json()).toEqual({ ready: false, prefs: {} });
    s.readResult = { data: null, error: { message: 'down' } };
    expect((await GET(new Request('http://x/'))).status).toBe(500);
  });

  it('GET without an athlete row is not ready', async () => {
    s.caller = { athleteId: null, viewingAsBy: undefined };
    expect(await (await GET(new Request('http://x/'))).json()).toEqual({ ready: false, prefs: {} });
  });

  it('PUT refuses view-as and a caller with no athlete row', async () => {
    s.caller = { athleteId: 'me-1', viewingAsBy: 'owner' };
    expect((await put({ key: 'weekly', enabled: false })).status).toBe(403);
    s.caller = { athleteId: null, viewingAsBy: undefined };
    expect((await put({ key: 'weekly', enabled: false })).status).toBe(400);
  });

  it('PUT rejects bad keys, non-boolean values and bad JSON', async () => {
    expect((await put({ key: 'nope', enabled: false })).status).toBe(400);
    expect((await put({ key: 'weekly', enabled: 'false' })).status).toBe(400);
    expect((await put('{bad')).status).toBe(400);
    expect(s.updates).toHaveLength(0);
  });

  it('PUT off stores an explicit false, on removes the key', async () => {
    s.readResult = { data: { story_prefs: { birthday: false } }, error: null };
    expect(await (await put({ key: 'weekly', enabled: false })).json()).toEqual({ ready: true, prefs: { birthday: false, weekly: false } });
    expect(s.updates[0]).toEqual({ story_prefs: { birthday: false, weekly: false } });
    expect(await (await put({ key: 'birthday', enabled: true })).json()).toEqual({ ready: true, prefs: {} });
  });

  it('PUT maps a missing column to 501 and a failed save to 500', async () => {
    s.readResult = { data: null, error: { code: '42703' } };
    expect((await put({ key: 'weekly', enabled: false })).status).toBe(501);
    s.readResult = { data: { story_prefs: {} }, error: null };
    s.updateError = { message: 'x' };
    expect((await put({ key: 'weekly', enabled: false })).status).toBe(500);
  });
});
