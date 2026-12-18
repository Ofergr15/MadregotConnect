import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/photos/likes/mine and GET /api/photos/tags/mine — a member's own likes / tags.
 * Both sit behind tagsGate; a missing table answers 503 "not ready" (migration unpasted),
 * any other DB error 500, and the rows are always read for the caller's own athlete id.
 */

const tagsGate = vi.fn();
vi.mock('@/lib/photos/tags-gate', () => ({ tagsGate: (req: Request) => tagsGate(req) }));

type Result = { data: unknown; error: { code?: string; message?: string } | null };
let result: Result = { data: [], error: null };
const eqCalls: Array<[string, unknown]> = [];
const tables: string[] = [];
const chain = {
  select: () => chain,
  eq: (c: string, v: unknown) => { eqCalls.push([c, v]); return chain; },
  order: () => chain,
  limit: () => Promise.resolve(result),
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => { tables.push(t); return chain; } }) }));

const missing = (e: { code?: string } | null) => e?.code === '42P01';
const namesFor = vi.fn();
vi.mock('@/lib/photos/tags', () => ({
  missingTable: (e: { code?: string } | null) => missing(e),
  namesFor: (...a: unknown[]) => namesFor(...a),
  project: (_actor: unknown, rows: Array<{ id: string; status: string }>) => rows.map((r) => ({ id: r.id, status: r.status })),
}));

const likes = await import('@/app/api/photos/likes/mine/route');
const tags = await import('@/app/api/photos/tags/mine/route');

const req = () => new Request('http://x/api/photos/mine');
const actor = { athleteId: 'me', isStaff: false };

beforeEach(() => {
  vi.clearAllMocks();
  eqCalls.length = 0;
  tables.length = 0;
  result = { data: [], error: null };
  tagsGate.mockResolvedValue({ actor });
  namesFor.mockResolvedValue(new Map());
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/photos/likes/mine', () => {
  it('passes the gate\'s refusal through untouched', async () => {
    tagsGate.mockResolvedValue({ denied: new Response('x', { status: 404 }) });
    expect((await likes.GET(req())).status).toBe(404);
    expect(tables).toEqual([]);
  });

  it('maps rows to camelCase items, for the caller only', async () => {
    result = { data: [{ media_id: 'm1', folder_id: 'f1', kind: 'photo', created_at: '2026-12-01T10:00:00Z' }], error: null };
    const res = await likes.GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [{ mediaId: 'm1', folderId: 'f1', kind: 'photo', likedAt: '2026-12-01T10:00:00Z' }] });
    expect(tables).toEqual(['photo_likes']);
    expect(eqCalls).toEqual([['athlete_id', 'me']]);
  });

  it('answers an empty list when there is no data', async () => {
    result = { data: null, error: null };
    expect(await (await likes.GET(req())).json()).toEqual({ items: [] });
  });

  it('503 while the table is missing, 500 on another error', async () => {
    result = { data: null, error: { code: '42P01' } };
    expect((await likes.GET(req())).status).toBe(503);
    result = { data: null, error: { code: 'XX000' } };
    expect((await likes.GET(req())).status).toBe(500);
  });
});

describe('GET /api/photos/tags/mine', () => {
  it('passes the gate\'s refusal through untouched', async () => {
    tagsGate.mockResolvedValue({ denied: new Response('x', { status: 403 }) });
    expect((await tags.GET(req())).status).toBe(403);
  });

  it('splits the caller\'s tags into approved and pending', async () => {
    result = { data: [{ id: 't1', status: 'approved' }, { id: 't2', status: 'pending' }, { id: 't3', status: 'approved' }], error: null };
    const body = await (await tags.GET(req())).json();
    expect(body.approved.map((t: { id: string }) => t.id)).toEqual(['t1', 't3']);
    expect(body.pending.map((t: { id: string }) => t.id)).toEqual(['t2']);
    expect(eqCalls).toEqual([['athlete_id', 'me']]);
    expect(namesFor).toHaveBeenCalledWith(expect.anything(), ['me']);
  });

  it('503 while the table is missing, 500 on another error', async () => {
    result = { data: null, error: { code: '42P01' } };
    expect((await tags.GET(req())).status).toBe(503);
    result = { data: null, error: { code: 'XX000' } };
    expect((await tags.GET(req())).status).toBe(500);
  });

  it('500 when a read throws', async () => {
    namesFor.mockRejectedValue(new Error('boom'));
    expect((await tags.GET(req())).status).toBe(500);
  });
});
