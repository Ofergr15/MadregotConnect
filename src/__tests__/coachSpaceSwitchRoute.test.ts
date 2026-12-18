import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  auth: { ok: true, user: { isSuperUser: false, role: 'coach', roles: [] as string[] } } as Record<string, unknown>,
  row: { data: { value: 'on' } as { value?: string } | null, error: null as unknown },
  upsertError: null as unknown,
  upserts: [] as unknown[],
}));

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => h.auth,
  authError: () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => h.row }) }),
      upsert: async (v: unknown) => { h.upserts.push(v); return { error: h.upsertError }; },
    }),
  }),
}));

import { GET, PUT } from '@/app/api/coach-space/switch/route';

const put = (body: unknown) =>
  PUT(new Request('http://x.test/api/coach-space/switch', { method: 'PUT', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const get = () => GET(new Request('http://x.test/api/coach-space/switch'));
const asAdmin = () => { h.auth = { ok: true, user: { isSuperUser: false, role: 'admin', roles: [] } }; };

beforeEach(() => {
  h.auth = { ok: true, user: { isSuperUser: false, role: 'coach', roles: [] } };
  h.row = { data: { value: 'on' }, error: null };
  h.upsertError = null;
  h.upserts = [];
});

describe('/api/coach-space/switch', () => {
  it('401s without a session on both verbs', async () => {
    h.auth = { ok: false, status: 401, error: 'no' };
    expect((await get()).status).toBe(401);
    expect((await put({ on: true })).status).toBe(401);
    expect(h.upserts).toEqual([]);
  });

  it('GET tells a coach the state but that they cannot toggle', async () => {
    expect(await (await get()).json()).toEqual({ on: true, canToggle: false });
  });

  it('GET reads off for a missing row, a typo, and a failed read', async () => {
    h.row = { data: null, error: null };
    expect((await (await get()).json()).on).toBe(false);
    h.row = { data: { value: 'ON' }, error: null };
    expect((await (await get()).json()).on).toBe(false);
    h.row = { data: { value: 'on' }, error: { message: 'boom' } };
    expect((await (await get()).json()).on).toBe(false);
  });

  it('GET tells an admin and the super user they can toggle', async () => {
    asAdmin();
    expect((await (await get()).json()).canToggle).toBe(true);
    h.auth = { ok: true, user: { isSuperUser: true, role: 'runner', roles: [] } };
    expect((await (await get()).json()).canToggle).toBe(true);
    h.auth = { ok: true, user: { isSuperUser: false, role: 'coach', roles: ['admin'] } };
    expect((await (await get()).json()).canToggle).toBe(true);
  });

  it('PUT refuses a coach with 403 and writes nothing', async () => {
    const res = await put({ on: true });
    expect(res.status).toBe(403);
    expect(h.upserts).toEqual([]);
  });

  it.each([{ on: 'true' }, { on: 1 }, {}, 'not json'])('PUT 400s the body %j', async (body) => {
    asAdmin();
    expect((await put(body)).status).toBe(400);
    expect(h.upserts).toEqual([]);
  });

  it('PUT stores on/off as the strings the reader expects', async () => {
    asAdmin();
    expect(await (await put({ on: true })).json()).toEqual({ on: true, canToggle: true });
    expect(await (await put({ on: false })).json()).toEqual({ on: false, canToggle: true });
    expect(h.upserts).toEqual([
      { key: 'coach_space_enabled', value: 'on' },
      { key: 'coach_space_enabled', value: 'off' },
    ]);
  });

  it('PUT answers 500 without leaking the DB error', async () => {
    asAdmin();
    h.upsertError = { message: 'secret detail' };
    const res = await put({ on: true });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});
