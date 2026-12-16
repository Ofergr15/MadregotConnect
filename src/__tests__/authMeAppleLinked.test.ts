import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M-1 (15.12): GET /api/auth/me answers `appleLinked: boolean` — does the CALLER's own athletes row
 * hold an Apple ID (athletes.apple_sub, migration 398). Only the boolean leaves the server: never the
 * sub, never an Apple email. The real requireSession + route run; only the JWT check and the DB are faked.
 */

const ATHLETE = '00000000-0000-4000-8000-0000000000b1';
const EMAIL = 'noa@example.com';
const SUB = '001234.abcdef0123456789.0042';
const APPLE_EMAIL = 'x9y8z7@privaterelay.appleid.com';
let athleteRow: Record<string, unknown>;
let appleColumnMissing = false;

vi.mock('@/lib/auth/local-jwt', async (orig) => ({
  ...(await orig<object>()),
  verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from() {
      let cols = '';
      const chain: Record<string, unknown> = {};
      for (const m of ['eq', 'order', 'limit', 'in', 'is', 'or', 'ilike', 'neq', 'update']) chain[m] = () => chain;
      chain.select = (c?: string) => { cols = c || ''; return chain; };
      const answer = () => (appleColumnMissing && /\bapple_sub\b/.test(cols)
        ? { data: null, error: { code: '42703', message: 'column athletes.apple_sub does not exist' } }
        : { data: athleteRow, error: null });
      chain.maybeSingle = async () => answer();
      chain.single = async () => answer();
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
const me = async (query = '') => {
  const res = await GET(new Request(`http://x/api/auth/me${query}`, { headers: { authorization: `Bearer ${token()}` } }));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
};

beforeEach(() => {
  clearSessionCache();
  appleColumnMissing = false;
  athleteRow = {
    id: ATHLETE, name: 'Noa', email: EMAIL, role: 'runner', extra_roles: [], group_id: 'g1', status: 'active',
    approved: true, is_youth: false, is_academy: false, first_seen_at: '2026-12-01T00:00:00Z', is_story_editor: false,
    apple_sub: null, apple_email: null,
  };
});

describe('GET /api/auth/me appleLinked', () => {
  it('true when the caller\'s row holds an Apple ID — and neither the sub nor an Apple email ships', async () => {
    athleteRow = { ...athleteRow, apple_sub: SUB, apple_email: APPLE_EMAIL };
    for (const q of ['', '?setup=1']) {
      const r = await me(q);
      expect(r.status).toBe(200);
      expect(r.body.appleLinked).toBe(true);
      expect(r.text).not.toContain(SUB);
      expect(r.text).not.toContain(APPLE_EMAIL);
      expect(r.text).not.toMatch(/apple_?sub|appleSub|appleEmail|apple_email/i);
    }
  });

  it('false when the caller\'s row has no Apple ID (always a boolean, never missing)', async () => {
    const r = await me();
    expect(r.status).toBe(200);
    expect(r.body.appleLinked).toBe(false);
    athleteRow = { ...athleteRow, apple_sub: '' };
    clearSessionCache();
    expect((await me()).body.appleLinked).toBe(false);
  });

  it('migration 398 not pasted (column missing) → false, and the rest of the answer is unharmed', async () => {
    appleColumnMissing = true;
    const r = await me();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ role: 'runner', membership: 'active', appleLinked: false });
  });
});
