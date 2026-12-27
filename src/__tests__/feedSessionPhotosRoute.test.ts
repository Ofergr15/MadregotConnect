import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/feed/session-photos — the id of the newest quality-session photos card inside
 * the "top of the feed" window, or null. Any signed-in member; a read error degrades to null.
 * Synthetic data only.
 */

const requireSession = vi.fn();
vi.mock('@/lib/auth-session', () => ({
  requireSession: (r: Request) => requireSession(r),
  authError: (a: { status: number; error: string }) => Response.json({ error: a.error }, { status: a.status }),
}));

let result: { data: { id: string } | null; error: unknown };
const calls: Array<[string, unknown[]]> = [];
const chain: Record<string, unknown> = {};
for (const m of ['from', 'select', 'eq', 'is', 'gte', 'order', 'limit', 'maybeSingle']) {
  chain[m] = (...a: unknown[]) => {
    calls.push([m, a]);
    return m === 'maybeSingle' ? Promise.resolve(result) : chain;
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => chain }));
// R22: the test/youth gate is pinned in r22PhotosYouthGuard.test.ts; here every caller is a member.
vi.mock('@/lib/athletes/test-caller-scope', () => ({ isTestCaller: async () => false }));

const { GET } = await import('@/app/api/feed/session-photos/route');
const { SESSION_PHOTOS_KIND, SESSION_PHOTOS_TOP_HOURS } = await import('@/lib/quality-session/photos');
const get = () => GET(new Request('http://x/api/feed/session-photos'));

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  requireSession.mockResolvedValue({ ok: true });
  result = { data: { id: 'card-1' }, error: null };
});

describe('GET /api/feed/session-photos', () => {
  it('refuses an unauthenticated caller without reading', async () => {
    requireSession.mockResolvedValue({ ok: false, status: 401, error: 'Unauthorized' });
    expect((await get()).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('returns the newest card id, reading only live session-photos announcements in the window', async () => {
    const before = Date.now();
    const res = await get();
    expect(await res.json()).toEqual({ id: 'card-1' });
    const arg = (m: string) => calls.find(([n]) => n === m)![1];
    expect(arg('eq')).toEqual(['type', 'announcement']);
    expect(calls.filter(([m]) => m === 'eq')[1][1]).toEqual(['payload->>kind', SESSION_PHOTOS_KIND]);
    expect(arg('is')).toEqual(['deleted_at', null]);
    expect(arg('order')).toEqual(['occurred_at', { ascending: false }]);
    expect(arg('limit')).toEqual([1]);
    const since = Date.parse(arg('gte')[1] as string);
    expect(since).toBeGreaterThanOrEqual(before - SESSION_PHOTOS_TOP_HOURS * 3_600_000 - 1000);
    expect(since).toBeLessThanOrEqual(Date.now() - SESSION_PHOTOS_TOP_HOURS * 3_600_000 + 1000);
  });

  it('answers null when there is no card or the read fails', async () => {
    result = { data: null, error: null };
    expect(await (await get()).json()).toEqual({ id: null });
    result = { data: null, error: { message: 'boom' } };
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: null });
  });
});
