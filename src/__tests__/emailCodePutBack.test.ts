// The right code, but the sign-in is not made: the code still works on the next try, once, until its own end time.
// The real route on an in-memory database, with the new sign-up flow off and on. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';

const EMAIL = 'runner@example.test';
const SCHEMA = {
  athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy'],
  login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
type Query = Parameters<NonNullable<MemoryDbOptions['fail']>>[0];
let fail: (q: Query) => { code?: string; message: string } | null = () => null;
let wait: (q: Query) => Promise<unknown> | null = () => null;
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => true, deviceFromUa: () => 'test' }));
vi.mock('@/lib/email', () => ({ notifyLoginCode: vi.fn(), notifyAccountClosed: vi.fn() }));
const mint = vi.fn();
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: () => mint() }));

const { POST } = await import('@/app/api/auth/email-code/route');
const { hashCode, MAX_ATTEMPTS } = await import('@/lib/auth/email-code');

const verify = async (code: string) => (await POST(new Request('http://x/api/auth/email-code', {
  method: 'POST', body: JSON.stringify({ action: 'verify', email: EMAIL, code }),
}))).status;
const made = async () => ({ ok: true, body: { ok: true, athleteId: 'a1' } });
const notMade = async () => ({ ok: false, error: 'generate_link:down' });
const thrown = async () => { throw new Error('down'); };
const codes = () => db.tables.login_codes;
const add = (id: string, code: string, age: number, attempts = 0) => {
  const created = Date.now() - age;
  codes().push({ id, email: EMAIL, code_hash: hashCode(EMAIL, code)!, attempts, created_at: new Date(created).toISOString(), expires_at: new Date(created + 600_000).toISOString() });
  return { ...codes()[codes().length - 1] };
};

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fail = () => null; wait = () => null;
  db = createMemoryDb({ schema: SCHEMA, unique: { login_codes: [['id']] }, fail: (q) => fail(q), wait: (q) => wait(q) });
  db.tables.athletes.push({ id: 'a1', email: EMAIL, name: 'Synthetic One', status: 'active', approved: true, role: 'runner' });
  mint.mockReset().mockImplementation(made);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe.each([['off', false], ['on', true]] as const)('the new sign-up flow %s', (_name, joinFlow) => {
  beforeEach(() => {
    if (joinFlow) for (const feature of ['native_join_flow', 'signup_rejection_mail']) db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
  });

  it.each([['answers no', notMade], ['throws', thrown]])('the sign-in %s: the same code works on the next try, and only once', async (_n, broken) => {
    const was = add('c1', '111111', 60_000);
    mint.mockImplementationOnce(broken);
    expect(await verify('111111')).toBe(500);
    // The try was spent; the end time and the time it was made are the old ones.
    expect(codes()).toEqual([{ ...was, attempts: 1 }]);
    expect(await verify('111111')).toBe(200);
    expect(codes()).toEqual([]);
    expect(await verify('111111')).toBe(401);
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('the code from the earlier mail is the one that goes back, with its own tries', async () => {
    const older = add('older', '111111', 60_000, 2);
    add('newest', '222222', 10_000);
    mint.mockImplementationOnce(notMade);
    expect(await verify('111111')).toBe(500);
    expect(codes()).toEqual([{ ...older, attempts: joinFlow ? 3 : 2 }]);
    expect(await verify('222222')).toBe(401);
    expect(await verify('111111')).toBe(200);
  });

  it('the last try stays the last one', async () => {
    add('c1', '111111', 60_000, MAX_ATTEMPTS - 1);
    mint.mockImplementationOnce(notMade);
    expect(await verify('111111')).toBe(500);
    expect(codes()).toMatchObject([{ attempts: MAX_ATTEMPTS }]);
    expect(await verify('111111')).toBe(401);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('a code that ended while the sign-in was being made is not revived', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    add('c1', '111111', 599_000);
    mint.mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 5_000); return notMade(); });
    expect(await verify('111111')).toBe(500);
    expect(codes()).toEqual([]);
    expect(await verify('111111')).toBe(401);
  });

  it('two requests that both found the code right: one signs in', async () => {
    add('c1', '111111', 60_000);
    let release!: () => void;
    const both = new Promise<void>((r) => { release = r; });
    let deletes = 0;
    let second: Promise<number> | undefined;
    wait = (q) => {
      if (q.op !== 'delete') return null;
      deletes += 1;
      // The first one is about to take the code: the second comes in now, and they go on together.
      if (deletes === 1) second = verify('111111');
      else release();
      return both;
    };
    const first = await verify('111111');
    expect([first, await second].sort()).toEqual([200, 401]);
    expect(deletes).toBe(2);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('two at once and the first sign-in fails: never more than one session', async () => {
    add('c1', '111111', 60_000);
    mint.mockImplementationOnce(notMade);
    const got = [...await Promise.all([verify('111111'), verify('111111')]), await verify('111111'), await verify('111111')];
    expect(got.filter((s) => s === 200)).toHaveLength(1);
  });

  it('the code could not be deleted: no sign-in, so nothing is used twice', async () => {
    add('c1', '111111', 60_000);
    fail = (q) => (q.op === 'delete' ? { code: '57014', message: 'timeout' } : null);
    expect(await verify('111111')).toBe(500);
    expect(mint).not.toHaveBeenCalled();
    fail = () => null;
    expect(await verify('111111')).toBe(200);
    expect(await verify('111111')).toBe(401);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('it could not be put back: the same answer, and a log line without the address or the code', async () => {
    add('c1', '111111', 60_000);
    mint.mockImplementationOnce(notMade);
    fail = (q) => (q.op === 'insert' ? { code: '57014', message: `timeout ${EMAIL} 111111` } : null);
    expect(await verify('111111')).toBe(500);
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain('not put back');
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain('111111');
  });
});
