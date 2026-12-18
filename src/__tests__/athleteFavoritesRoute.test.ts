import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /api/athletes/favorites — the caller's own private list. The owner always comes
 * from the verified session, never from the request. Synthetic ids only.
 */

const state = {
  authOk: true,
  rows: [] as { favorite_athlete_id: string }[],
  count: 0,
  dbError: null as { message: string } | null,
  upserts: [] as unknown[][],
  deletes: [] as [string, unknown][],
  selectedOwner: null as unknown,
};

vi.mock('@/lib/auth-session', () => ({
  requireAthlete: vi.fn(async () =>
    state.authOk
      ? { ok: true, user: { athleteId: 'me-1' } }
      : { ok: false, status: 401, error: 'unauthorized' },
  ),
  authError: (r: { status: number; error: string }) =>
    new Response(JSON.stringify({ error: r.error }), { status: r.status }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let mode = 'select';
      let head = false;
      const b: any = {
        select: (_c: string, opts?: { head?: boolean }) => { head = !!opts?.head; return b; },
        eq: (col: string, v: unknown) => {
          if (mode === 'select' && col === 'athlete_id') state.selectedOwner = v;
          if (mode === 'delete') state.deletes.push([col, v]);
          return b;
        },
        order: () => Promise.resolve({ data: state.rows, error: state.dbError }),
        delete: () => { mode = 'delete'; return b; },
        upsert: (...a: unknown[]) => { state.upserts.push(a); return Promise.resolve({ error: state.dbError }); },
        then: (res: (v: unknown) => unknown) =>
          res(head ? { count: state.count, error: state.dbError } : { error: state.dbError }),
      };
      return b;
    },
  }),
}));

import { GET, POST, DELETE } from '@/app/api/athletes/favorites/route';

const post = (body: unknown) =>
  POST(new Request('http://x/api/athletes/favorites', { method: 'POST', body: JSON.stringify(body) }));
const del = (qs: string) =>
  DELETE(new Request(`http://x/api/athletes/favorites${qs}`, { method: 'DELETE' }));

beforeEach(() => {
  Object.assign(state, { authOk: true, rows: [], count: 0, dbError: null, upserts: [], deletes: [], selectedOwner: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('favorites route', () => {
  it('refuses every verb without a session', async () => {
    state.authOk = false;
    expect((await GET(new Request('http://x/'))).status).toBe(401);
    expect((await post({ athleteId: 'a' })).status).toBe(401);
    expect((await del('?athleteId=a')).status).toBe(401);
  });

  it('GET lists ids of the session owner only', async () => {
    state.rows = [{ favorite_athlete_id: 'a' }, { favorite_athlete_id: 'b' }];
    const res = await GET(new Request('http://x/?athleteId=someone-else'));
    expect(await res.json()).toEqual({ athleteIds: ['a', 'b'] });
    expect(state.selectedOwner).toBe('me-1');
  });

  it('GET answers 500 on a db error', async () => {
    state.dbError = { message: 'boom' };
    expect((await GET(new Request('http://x/'))).status).toBe(500);
  });

  it('POST validates the target', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ athleteId: '   ' })).status).toBe(400);
    expect((await post({ athleteId: 7 })).status).toBe(400);
    expect((await post({ athleteId: 'me-1' })).status).toBe(400);
    expect(state.upserts).toHaveLength(0);
  });

  it('POST survives a malformed body', async () => {
    const res = await POST(new Request('http://x/', { method: 'POST', body: '{nope' }));
    expect(res.status).toBe(400);
  });

  it('POST stops at the 30-favourite cap', async () => {
    state.count = 30;
    expect((await post({ athleteId: 'a' })).status).toBe(409);
    expect(state.upserts).toHaveLength(0);
  });

  it('POST upserts idempotently with the session owner', async () => {
    state.count = 29;
    const res = await post({ athleteId: ' a ' });
    expect(await res.json()).toEqual({ favorited: true });
    expect(state.upserts[0][0]).toEqual({ athlete_id: 'me-1', favorite_athlete_id: 'a' });
    expect(state.upserts[0][1]).toMatchObject({ ignoreDuplicates: true });
  });

  it('DELETE requires a target and scopes to the session owner', async () => {
    expect((await del('')).status).toBe(400);
    const res = await del('?athleteId=a');
    expect(await res.json()).toEqual({ favorited: false });
    expect(state.deletes).toEqual([['athlete_id', 'me-1'], ['favorite_athlete_id', 'a']]);
  });
});
