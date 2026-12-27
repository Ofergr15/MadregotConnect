// The new way in: the right code, but what it opens is not made. The code still works on the next try, once, with its
// own end time and tries. The real route on an in-memory database. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';

const EMAIL = 'runner@example.test';
const SCHEMA = {
  athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy'],
  signup_requests: ['id', 'email', 'status', 'full_name', 'phone', 'created_at', 'athlete_id', 'intake', 'status_secret_hash'],
  login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
type Query = Parameters<NonNullable<MemoryDbOptions['fail']>>[0];
let fail: (q: Query) => { code?: string; message: string } | null = () => null;
let wait: (q: Query) => Promise<unknown> | null = () => null;
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const record = vi.fn();
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: () => record(), deviceFromUa: () => 'test' }));
vi.mock('@/lib/email', () => ({ notifyLoginCode: vi.fn(), notifyAdminJoinCodeLoad: vi.fn() }));
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: vi.fn() }));
const mint = vi.fn();
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: () => mint() }));
const proof = vi.fn();
vi.mock('@/lib/join-flow/tokens', async (orig) => ({ ...(await orig<object>()), signProof: () => proof() }));

const { POST } = await import('@/app/api/public/join/verify/route');
const { hashCode, MAX_ATTEMPTS } = await import('@/lib/auth/email-code');

const verify = async (code: string) => (await POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ email: EMAIL, code }) }))).status;
const made = async () => ({ ok: true, body: { ok: true, athleteId: 'a1' } });
const notMade = async () => ({ ok: false, error: 'down' });
const thrown = async () => { throw new Error('down'); };
const codes = () => db.tables.login_codes;
const add = (id: string, code: string, age: number, attempts = 0) => {
  const created = Date.now() - age;
  codes().push({ id, email: EMAIL, code_hash: hashCode(EMAIL, code)!, attempts, created_at: new Date(created).toISOString(), expires_at: new Date(created + 600_000).toISOString() });
  return { ...codes()[codes().length - 1] };
};

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  fail = () => null; wait = () => null;
  db = createMemoryDb({ schema: SCHEMA, unique: { login_codes: [['id']] }, fail: (q) => fail(q), wait: (q) => wait(q) });
  db.tables.athletes.push({ id: 'a1', email: EMAIL, name: 'Synthetic One', status: 'active', approved: true, role: 'runner' });
  for (const feature of ['native_join_flow', 'signup_rejection_mail']) db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
  mint.mockReset().mockImplementation(made);
  record.mockReset().mockResolvedValue(true);
  proof.mockReset().mockReturnValue('p1.x');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('join/verify: the code is spent only by what it opens', () => {
  it.each([['answers no', notMade], ['throws', thrown]])('the session %s: the same code works on the next try, and only once', async (_n, broken) => {
    const was = add('c1', '111111', 60_000);
    mint.mockImplementationOnce(broken);
    expect(await verify('111111')).toBe(500);
    expect(codes()).toEqual([{ ...was, attempts: 1 }]);
    expect(await verify('111111')).toBe(200);
    expect(codes()).toEqual([]);
    expect(await verify('111111')).toBe(401);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('somebody new whose proof was not made keeps the code too', async () => {
    db.tables.athletes.length = 0;
    add('c1', '111111', 60_000);
    proof.mockImplementationOnce(() => { throw new Error('no key'); });
    expect(await verify('111111')).toBe(500);
    expect(await verify('111111')).toBe(200);
    expect(await verify('111111')).toBe(401);
  });

  it('a failure after the session was made does not give the code back', async () => {
    add('c1', '111111', 60_000);
    record.mockRejectedValueOnce(new Error('down'));
    expect(await verify('111111')).toBe(500);
    expect(codes()).toEqual([]);
    expect(await verify('111111')).toBe(401);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('the last try stays the last one', async () => {
    add('c1', '111111', 60_000, MAX_ATTEMPTS - 1);
    mint.mockImplementationOnce(notMade);
    expect(await verify('111111')).toBe(500);
    expect(codes()).toMatchObject([{ attempts: MAX_ATTEMPTS }]);
    expect(await verify('111111')).toBe(401);
  });

  it('a code that ended meanwhile is not revived', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    add('c1', '111111', 599_000);
    mint.mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 5_000); return notMade(); });
    expect(await verify('111111')).toBe(500);
    expect(codes()).toEqual([]);
  });

  it('two requests that both found the code right: one goes on', async () => {
    add('c1', '111111', 60_000);
    let release!: () => void;
    const both = new Promise<void>((r) => { release = r; });
    let deletes = 0;
    let second: Promise<number> | undefined;
    wait = (q) => {
      if (q.op !== 'delete') return null;
      deletes += 1;
      if (deletes === 1) second = verify('111111'); else release();
      return both;
    };
    const first = await verify('111111');
    expect([first, await second].sort()).toEqual([200, 401]);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('could not be deleted: nothing is opened; could not be put back: a log line without the address or the code', async () => {
    add('c1', '111111', 60_000);
    fail = (q) => (q.op === 'delete' ? { code: '57014', message: 'timeout' } : null);
    expect(await verify('111111')).toBe(500);
    expect(mint).not.toHaveBeenCalled();
    mint.mockImplementationOnce(notMade);
    fail = (q) => (q.op === 'insert' && q.table === 'login_codes' ? { code: '57014', message: `timeout ${EMAIL} 111111` } : null);
    expect(await verify('111111')).toBe(500);
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain('not put back');
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain('111111');
  });
});
