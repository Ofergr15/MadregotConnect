import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 22.12 (computer 2): GET /api/auth/me answers 401 `{ code: 'account_inactive' }` to the native
 * session gate (`X-Session-Gate: 1`) ONLY on proof that the session's account is gone: the athletes
 * AND coaches reads both succeeded and found nothing, or the row is removed / anonymised. The app
 * signs out on that answer and trusts it completely, so a failed read (57014, a PostgREST 5xx, a
 * thrown fetch, a failed coaches read) must be a retryable 503 — never account_inactive and never
 * the 200 `membership: 'none'`. Without the header (the web) the proven answers are today's.
 * The real requireSession + route run; only the JWT check and the DB are faked.
 */

const ATHLETE = '00000000-0000-4000-8000-0000000000d1';
const VIEWED = '00000000-0000-4000-8000-0000000000d2';
const EMAIL = 'gone@example.com';
let athleteRows: Record<string, unknown>[];
let viewedRows: Record<string, unknown>[];
let coachRows: Record<string, unknown>[];
type Fail = { code: string; message: string } | 'throw' | null;
let athletesFail: Fail;
let coachesFail: Fail;

vi.mock('@/lib/auth/local-jwt', async (orig) => ({
  ...(await orig<object>()),
  verifyAccessTokenLocally: async () => ({ kind: 'valid', email: EMAIL }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      let byViewed = false;
      const rows = () => (table === 'coaches' ? coachRows : byViewed ? viewedRows : athleteRows);
      const fail = () => (table === 'coaches' ? coachesFail : table === 'athletes' ? athletesFail : null);
      const answer = () => {
        const f = fail();
        if (f === 'throw') return Promise.reject(new TypeError('fetch failed'));
        if (f) return Promise.resolve({ data: null, error: f });
        return Promise.resolve({ data: rows(), error: null });
      };
      const chain: Record<string, unknown> = {};
      for (const m of ['order', 'limit', 'in', 'is', 'or', 'ilike', 'neq', 'update', 'select']) chain[m] = () => chain;
      chain.eq = (col: string, v: unknown) => { if (col === 'id' && v === VIEWED) byViewed = true; return chain; };
      chain.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      chain.single = async () => ({ data: rows()[0] ?? null, error: null });
      chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => answer().then(ok, bad);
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
const me = async (gate: boolean, extra: Record<string, string> = {}) => {
  clearSessionCache();
  const headers: Record<string, string> = { authorization: `Bearer ${token()}`, ...extra };
  if (gate) headers['x-session-gate'] = '1';
  const res = await GET(new Request('http://x/api/auth/me?setup=1', { headers }));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
};

const row = (over: Record<string, unknown> = {}) => ({
  id: ATHLETE, name: 'Gone Runner', email: EMAIL, role: 'runner', extra_roles: [], group_id: 'g1', status: 'active',
  approved: true, is_youth: false, is_academy: false, first_seen_at: '2026-12-01T00:00:00Z', is_story_editor: false, ...over,
});

beforeEach(() => {
  athleteRows = [row()];
  viewedRows = [];
  coachRows = [];
  athletesFail = null;
  coachesFail = null;
});

/** Neither the sign-out code nor the "no membership" answer: the failure is the server's, not the account's. */
const expectRetryable = (r: { status: number; body: Record<string, unknown> }) => {
  expect(r.status).toBe(503);
  expect(r.body.code).not.toBe('account_inactive');
  expect(r.body.membership).toBeUndefined();
};

describe('GET /api/auth/me account_inactive: only on proof', () => {
  it('real deletion (no athletes row, no coaches row) → 401 account_inactive with the header, no PII', async () => {
    athleteRows = [];
    const r = await me(true);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'Account is not active', code: 'account_inactive' });
    expect(r.text).not.toContain(EMAIL);
    expect(r.text).not.toContain(ATHLETE);
  });

  it('the same deletion without the header (the web) keeps today\'s 200 viewer / none', async () => {
    athleteRows = [];
    const r = await me(false);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ role: 'viewer', membership: 'none', appleLinked: false });
  });

  it('a removed row → 401 account_inactive', async () => {
    athleteRows = [row({ status: 'removed' })];
    const r = await me(true);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('account_inactive');
    expect(r.text).not.toContain('Gone Runner');
  });

  for (const gate of [true, false]) {
    describe(`a failed read is a 503 (${gate ? 'gate' : 'web'})`, () => {
      it('statement timeout (57014)', async () => {
        athleteRows = [];
        athletesFail = { code: '57014', message: 'canceling statement due to statement timeout' };
        expectRetryable(await me(gate));
      });
      it('a PostgREST 5xx', async () => {
        athleteRows = [];
        athletesFail = { code: 'PGRST000', message: 'Could not connect to the database' };
        expectRetryable(await me(gate));
      });
      it('a thrown fetch', async () => {
        athleteRows = [];
        athletesFail = 'throw';
        expectRetryable(await me(gate));
      });
      it('a failed coaches read', async () => {
        athleteRows = [];
        coachesFail = { code: '57014', message: 'statement timeout' };
        expectRetryable(await me(gate));
      });
      it('a thrown coaches read', async () => {
        athleteRows = [];
        coachesFail = 'throw';
        expectRetryable(await me(gate));
      });
    });
  }

  describe('never for an account that exists', () => {
    const notGone = async (rows: Record<string, unknown>[], membership: string) => {
      athleteRows = rows;
      const r = await me(true);
      expect(r.status).toBe(200);
      expect(r.body.code).toBeUndefined();
      expect(r.body.membership).toBe(membership);
    };
    it('active', () => notGone([row()], 'active'));
    it('pending (never approved)', () => notGone([row({ approved: false })], 'pending'));
    it('declined', () => notGone([row({ status: 'declined', approved: false })], 'pending'));
    it('paused (status inactive)', () => notGone([row({ status: 'inactive' })], 'inactive'));
    it('youth', () => notGone([row({ is_youth: true })], 'active'));
    it('staff only in coaches', async () => {
      athleteRows = [];
      coachRows = [{ id: 'c1', name: 'Coach', role: 'coach' }];
      const r = await me(true);
      expect(r.status).toBe(200);
      expect(r.body.membership).toBe('active');
    });
    it('view-as a removed athlete: the real admin answers, never account_inactive', async () => {
      athleteRows = [row({ role: 'admin' })];
      viewedRows = [row({ id: VIEWED, email: 'viewed@example.com', status: 'removed' })];
      const r = await me(true, { 'x-view-as': VIEWED });
      expect(r.body.code).not.toBe('account_inactive');
      expect(r.status).not.toBe(401);
    });
  });

  it('isAccountGone: removed or an anonymised address; nothing else', () => {
    expect(isAccountGone({ status: 'removed' })).toBe(true);
    expect(isAccountGone({ status: 'active', email: 'deleted+0f3a2b1c-0000-4000-8000-000000000001@invalid' })).toBe(true);
    expect(isAccountGone({ status: 'active', athleteEmail: 'deleted+abc@invalid' })).toBe(true);
    for (const status of ['active', 'inactive', 'declined', 'pending', null]) {
      expect(isAccountGone({ status, email: EMAIL })).toBe(false);
    }
  });
});
