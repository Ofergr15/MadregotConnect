import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/photos/tags/approve — the tagged person approves a pending tag of THEMSELVES.
 * The update is scoped to the verified caller's own athlete id and only touches pending rows.
 * Synthetic data only.
 */

const tagsGate = vi.fn();
vi.mock('@/lib/photos/tags-gate', () => ({ tagsGate: (r: Request) => tagsGate(r) }));

type Result = { data: Array<{ id: string }> | null; error: { code?: string } | null };
let result: Result;
const calls: Array<[string, unknown[]]> = [];
const chain: Record<string, unknown> = {};
for (const m of ['from', 'update', 'eq', 'select']) {
  chain[m] = (...a: unknown[]) => {
    calls.push([m, a]);
    return m === 'select' ? Promise.resolve(result) : chain;
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => chain }));

const { POST } = await import('@/app/api/photos/tags/approve/route');
const post = (body: unknown) =>
  POST(new Request('http://x/api/photos/tags/approve', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));

const PHOTO = 'A'.repeat(33);

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  tagsGate.mockResolvedValue({ actor: { athleteId: 'me-1', isStaff: false } });
  result = { data: [{ id: 't1' }], error: null };
});

describe('POST /api/photos/tags/approve', () => {
  it('returns the gate answer untouched when denied', async () => {
    tagsGate.mockResolvedValue({ denied: new Response('no', { status: 401 }) });
    expect((await post({ photoId: PHOTO })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('400s on a missing, malformed or non-JSON photoId before touching the db', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ photoId: 'short id!' })).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('approves only the caller\'s own pending tag', async () => {
    const res = await post({ photoId: PHOTO });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const eqs = calls.filter(([m]) => m === 'eq').map(([, a]) => a);
    expect(eqs).toContainEqual(['photo_id', PHOTO]);
    expect(eqs).toContainEqual(['athlete_id', 'me-1']);
    expect(eqs).toContainEqual(['status', 'pending']);
  });

  it('404s when nothing pending matched (someone else\'s tag, or already approved)', async () => {
    result = { data: [], error: null };
    expect((await post({ photoId: PHOTO })).status).toBe(404);
  });

  it('503s while the tags table is missing, 500s on another db error', async () => {
    result = { data: null, error: { code: '42P01' } };
    expect((await post({ photoId: PHOTO })).status).toBe(503);
    result = { data: null, error: { code: 'XX000' } };
    expect((await post({ photoId: PHOTO })).status).toBe(500);
  });
});
