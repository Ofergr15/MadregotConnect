import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  denied: null as Response | null,
  error: null as unknown,
  upserts: [] as Array<{ row: unknown; opts: unknown }>,
  deletes: [] as string[],
}));

vi.mock('@/lib/birthday-year/access', () => ({
  requireBirthdayAdmin: async () => ({ denied: h.denied, caller: { athleteId: 'admin-1' } }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      upsert: async (row: unknown, opts: unknown) => { h.upserts.push({ row, opts }); return { error: h.error }; },
      delete: () => ({ eq: async (_c: string, v: string) => { h.deletes.push(v); return { error: h.error }; } }),
    }),
  }),
}));

import { POST, DELETE } from '@/app/api/admin/stories/testers/route';

const post = (body: unknown) =>
  POST(new Request('http://x.test/api/admin/stories/testers', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const del = (qs = '') => DELETE(new Request(`http://x.test/api/admin/stories/testers${qs}`, { method: 'DELETE' }));

beforeEach(() => { h.denied = null; h.error = null; h.upserts = []; h.deletes = []; });

describe('/api/admin/stories/testers', () => {
  it('returns the gate answer and touches nothing when denied', async () => {
    h.denied = new Response('{}', { status: 403 });
    expect((await post({ athleteId: 'a1' })).status).toBe(403);
    h.denied = new Response('{}', { status: 403 });
    expect((await del('?athleteId=a1')).status).toBe(403);
    expect(h.upserts).toEqual([]);
    expect(h.deletes).toEqual([]);
  });

  it('POST 400s a missing athleteId or an unparsable body', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect(h.upserts).toEqual([]);
  });

  it('POST adds the tester idempotently, recording who added them', async () => {
    expect(await (await post({ athleteId: 'a1' })).json()).toEqual({ ok: true });
    expect(h.upserts).toEqual([{
      row: { athlete_id: 'a1', added_by: 'admin-1' },
      opts: { onConflict: 'athlete_id', ignoreDuplicates: true },
    }]);
  });

  it('DELETE 400s without athleteId, removes the named tester otherwise', async () => {
    expect((await del()).status).toBe(400);
    expect((await del('?athleteId=a2')).status).toBe(200);
    expect(h.deletes).toEqual(['a2']);
  });

  it('answers 500 without leaking the DB error', async () => {
    h.error = { message: 'secret detail' };
    for (const res of [await post({ athleteId: 'a1' }), await del('?athleteId=a1')]) {
      expect(res.status).toBe(500);
      expect(JSON.stringify(await res.json())).not.toContain('secret');
    }
  });
});
