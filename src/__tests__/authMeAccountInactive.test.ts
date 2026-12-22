import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 22.12 (computer 2): GET /api/auth/me answers 401 `{ code: 'account_inactive' }` to the native
 * session gate (`X-Session-Gate: 1`) when the verified session's account is gone — no athletes
 * row (anonymised: the row's email no longer matches the JWT), `status: 'removed'`, or an
 * anonymised address. No PII in the body. Without the header (the web) every answer is
 * unchanged. The real requireSession + route run; only the JWT check and the DB are faked.
 */

const ATHLETE = '00000000-0000-4000-8000-0000000000d1';
const EMAIL = 'gone@example.com';
let athleteRows: Record<string, unknown>[];
let coachRows: Record<string, unknown>[];

vi.mock('@/lib/auth/local-jwt', async (orig) => ({
  ...(await orig<object>()),
  verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const rows = () => (table === 'coaches' ? coachRows : athleteRows);
      const chain: Record<string, unknown> = {};
      for (const m of ['eq', 'order', 'limit', 'in', 'is', 'or', 'ilike', 'neq', 'update', 'select']) chain[m] = () => chain;
      chain.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      chain.single = async () => ({ data: rows()[0] ?? null, error: null });
      chain.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(r);
      return chain;
    },
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';

const { clearSessionCache } = await import('@/lib/auth-session');
const { GET } = await import('@/app/api/auth/me/route');
const { isAccountGone } = await import('@/lib/auth/account-inactive');

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const token = () => `${b64(JSON.stringify({ alg: 'ES256', kid: 'k1' }))}.${b64(JSON.stringify({ email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
const me = async (gate: boolean, query = '') => {
  const headers: Record<string, string> = { authorization: `Bearer ${token()}` };
  if (gate) headers['x-session-gate'] = '1';
  const res = await GET(new Request(`http://x/api/auth/me${query}`, { headers }));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
};

const activeRow = () => ({
  id: ATHLETE, name: 'Gone Runner', email: EMAIL, role: 'runner', extra_roles: [], group_id: 'g1', status: 'active',
  approved: true, is_youth: false, is_academy: false, first_seen_at: '2026-12-01T00:00:00Z', is_story_editor: false,
});

beforeEach(() => {
  clearSessionCache();
  athleteRows = [activeRow()];
  coachRows = [];
});

describe('GET /api/auth/me account_inactive (X-Session-Gate)', () => {
  it('no athletes row (anonymised) → 401 account_inactive for the gate, no PII', async () => {
    athleteRows = [];
    const r = await me(true);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'Account is not active', code: 'account_inactive' });
    expect(r.text).not.toContain(EMAIL);
    expect(r.text).not.toContain(ATHLETE);
  });

  it('the same session without the header (the web) keeps today\'s 200 viewer / none', async () => {
    athleteRows = [];
    const r = await me(false);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ role: 'viewer', membership: 'none', appleLinked: false });
  });

  it('a removed row → 401 account_inactive for the gate', async () => {
    athleteRows = [{ ...activeRow(), status: 'removed' }];
    const r = await me(true);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('account_inactive');
    expect(r.text).not.toContain('Gone Runner');
  });

  it('an active member is unchanged with or without the header', async () => {
    for (const gate of [true, false]) {
      clearSessionCache();
      const r = await me(gate, '?setup=1');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ role: 'runner', membership: 'active' });
    }
  });

  it('a paused member (status inactive) is not "gone": 200 membership inactive', async () => {
    athleteRows = [{ ...activeRow(), status: 'inactive' }];
    const r = await me(true);
    expect(r.status).toBe(200);
    expect(r.body.membership).toBe('inactive');
  });

  it('a legacy coaches-only account is not "gone"', async () => {
    athleteRows = [];
    coachRows = [{ id: 'c1', name: 'Coach', role: 'coach' }];
    const r = await me(true);
    expect(r.status).toBe(200);
    expect(r.body.membership).toBe('active');
  });

  it('isAccountGone: removed or an anonymised address; nothing else', () => {
    expect(isAccountGone({ status: 'removed' })).toBe(true);
    expect(isAccountGone({ status: 'active', email: 'deleted+0f3a2b1c-0000-4000-8000-000000000001@invalid' })).toBe(true);
    expect(isAccountGone({ status: 'active', athleteEmail: 'deleted+abc@invalid' })).toBe(true);
    expect(isAccountGone({ status: 'active', email: EMAIL })).toBe(false);
    expect(isAccountGone({ status: 'inactive', email: EMAIL })).toBe(false);
    expect(isAccountGone({ status: null })).toBe(false);
  });
});
