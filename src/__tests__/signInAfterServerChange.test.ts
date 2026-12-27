// A new version of the server goes live while people are signed in: nobody is asked to sign in again.
// The real renewal and auth/me, loaded afresh (nothing kept in memory, as after a deploy), against the sessions made before it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const EMAIL = 'runner@example.test';
const COLUMNS = ['id', 'email', 'name', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'is_academy', 'created_at', 'first_seen_at', 'last_seen_at', 'is_story_editor', 'is_core_runner', 'is_super_user',
  'is_approver', 'is_youth', 'can_approve', 'strava_athlete_id', 'apple_sub', 'avatar_url', 'garmin_auth', 'setup_progress', 'academy_track'];
let db = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/local-jwt', async (orig) => ({ ...(await orig<object>()), verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));

/** Supabase Auth: it lives outside our server, so a deploy does not touch it. A renewal key works once. */
let live = 'rt-1';
let made = 1;
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const access = (n: number) => `${b64({ alg: 'ES256', kid: 'k1' })}.${b64({ email: EMAIL, n, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const supabaseAuth = async (_url: string, init: { body: string }) => {
  if (JSON.parse(init.body).refresh_token !== live) return new Response(JSON.stringify({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }), { status: 400 });
  live = `rt-${++made}`;
  return new Response(JSON.stringify({ access_token: access(made), refresh_token: live, expires_in: 3600, expires_at: 1, token_type: 'bearer', user: { id: 'u1', email: EMAIL } }), { status: 200 });
};

/** The two routes of the version that is live from now on. */
const deploy = async () => {
  vi.resetModules();
  const { POST } = await import('@/app/api/native/auth/refresh/route');
  const { GET } = await import('@/app/api/auth/me/route');
  return {
    renew: async (refresh_token: string) => {
      const res = await POST(new Request('http://x/api/native/auth/refresh', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.1' }, body: JSON.stringify({ refresh_token }) }));
      return { status: res.status, body: await res.json() };
    },
    me: async (token: string) => {
      const res = await GET(new Request('http://x/api/auth/me', { headers: { authorization: `Bearer ${token}`, 'x-session-gate': '1' } }));
      return { status: res.status, body: await res.json() };
    },
  };
};
const put = (over: object = {}) => {
  db.tables.athletes = [{ id: 'a1', email: EMAIL, name: 'Synthetic One', role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: true, is_academy: false, created_at: '2026-01-01', first_seen_at: '2026-12-01T00:00:00Z', ...over }];
};

beforeEach(() => {
  live = 'rt-1'; made = 1;
  db = createMemoryDb({ schema: { athletes: COLUMNS, coaches: ['id', 'email', 'name', 'role'], signup_requests: ['id', 'athlete_id', 'email', 'status', 'created_at'], academy_candidates: ['id', 'athlete_id', 'email', 'archived_at', 'accepted_at'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'] } });
  put();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://proj.supabase.co');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  vi.stubGlobal('fetch', vi.fn(supabaseAuth));
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('signed in before the server changed', () => {
  it('the session still opens the app, and is renewed over two more versions, each key once', async () => {
    const before = access(1);
    const first = await deploy();
    expect((await first.me(before)).body).toMatchObject({ role: 'runner', membership: 'active' });
    const one = await first.renew('rt-1');
    expect(one).toEqual({ status: 200, body: { access_token: expect.any(String), refresh_token: 'rt-2', expires_in: 3600, expires_at: 1, token_type: 'bearer', user: { id: 'u1', email: EMAIL } } });
    const second = await deploy();
    expect((await second.me(one.body.access_token)).body).toMatchObject({ role: 'runner', membership: 'active' });
    expect((await second.renew('rt-2')).status).toBe(200);
    // Only a key that Supabase refuses ends a sign-in.
    expect((await second.renew('rt-1')).status).toBe(400);
  });

  it.each<[string, object, number]>([
    ['a member', {}, 200],
    ['staff', { role: 'coach' }, 200],
    ['waiting for approval', { approved: false }, 200],
    ['"approved" never filled in', { approved: null }, 200],
    ['removed', { status: 'removed' }, 401],
  ])('%s: the renewal answers as it should', async (_n, over, status) => {
    put(over);
    const res = await (await deploy()).renew('rt-1');
    expect(res.status).toBe(status);
    if (status === 401) expect(res.body.error).toBe('account_inactive');
  });

  it('the new version cannot reach Supabase for a moment: an answer that keeps the person signed in, and the same key works after', async () => {
    const server = await deploy();
    vi.mocked(fetch).mockRejectedValueOnce(new Error('down'));
    expect((await server.renew('rt-1')).status).toBe(502);
    expect((await server.renew('rt-1')).status).toBe(200);
  });
});
