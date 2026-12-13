import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * X5 (13.12): GET /api/auth/me answers `role: "u21"` for an athlete whose row has role u21 (and
 * is_youth). The native youth shell (C11, flag youth_u21) switches on exactly this field, so the
 * whole path runs for real: the real requireSession (only the JWT check and the DB are faked) feeds
 * the real route — a role normalised or dropped anywhere in between would break the youth app.
 */

const YOUTH = '00000000-0000-4000-8000-0000000000a1';
const EMAIL = 'yael@example.com';
let athleteRow: Record<string, unknown>;

vi.mock('@/lib/auth/local-jwt', async (orig) => ({
  ...(await orig<object>()),
  verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from() {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'in', 'is', 'or', 'ilike', 'neq', 'update']) chain[m] = () => chain;
      chain.maybeSingle = async () => ({ data: athleteRow, error: null });
      chain.single = async () => ({ data: athleteRow, error: null });
      chain.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [athleteRow], error: null }).then(r);
      return chain;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const { clearSessionCache } = await import('@/lib/auth-session');
const { GET } = await import('@/app/api/auth/me/route');

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const token = () => `${b64(JSON.stringify({ alg: 'ES256', kid: 'k1' }))}.${b64(JSON.stringify({ email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
const me = async () => {
  const res = await GET(new Request('http://x/api/auth/me', { headers: { authorization: `Bearer ${token()}` } }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  clearSessionCache();
  athleteRow = {
    id: YOUTH, name: 'Yael', email: EMAIL, role: 'u21', extra_roles: [], group_id: null, status: 'active',
    approved: true, is_youth: true, is_academy: false, first_seen_at: '2026-12-01T00:00:00Z', is_story_editor: false,
  };
});

describe('GET /api/auth/me for a u21 athlete', () => {
  it('answers role "u21" (and roles ["u21"]), active, not staff', async () => {
    const r = await me();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ role: 'u21', roles: ['u21'], membership: 'active', isSuper: false, canApprove: false });
  });

  it('a runner row still answers "runner" (the control)', async () => {
    athleteRow = { ...athleteRow, role: 'runner', is_youth: false };
    expect((await me()).body).toMatchObject({ role: 'runner', roles: ['runner'] });
  });
});
