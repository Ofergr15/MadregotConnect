import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  GLOBAL_FAIL_LIMIT,
  IP_FAIL_LIMIT,
  REVIEWER_FAIL_PREFIX,
  fixedCostCheck,
  ipKey,
  reviewerLoginConfig,
  reviewerTiming,
  reviewerSignIn,
  rowRefusal,
  sameAddress,
  type ReviewerDeps,
  type ReviewerRow,
} from '@/lib/auth/reviewer-login';

// The App Review sign-in (POST /api/auth/reviewer). The lib carries every rule; the route is
// wiring. Both are exercised: the lib with fake deps, the route with a fake Supabase.

const ADDRESS = 'reviewer@review.example';
const SECRET = 'correct horse battery staple 42';
const ROW: ReviewerRow = {
  id: 'a99e0000-0000-4000-8000-000000000001', email: ADDRESS, name: 'Apple Reviewer', group_id: 'g-demo',
  status: 'active', approved: true, role: 'runner', extra_roles: [], is_super_user: false, is_test_account: true, is_academy: false,
};

interface Fail { email: string; ip: string; at: number }

function fakeDeps(over: Partial<ReviewerDeps> = {}, state: { fails: Fail[]; row: ReviewerRow | null; clock: number } = { fails: [], row: { ...ROW }, clock: Date.parse('2026-12-02T10:00:00Z') }) {
  const audits: Record<string, unknown>[] = [];
  const minted: ReviewerRow[] = [];
  const checked: string[] = [];
  const dummies: string[] = [];
  const slept: number[] = [];
  const deps: ReviewerDeps = {
    async countFailures(email, sinceIso, ip) {
      const since = Date.parse(sinceIso);
      return state.fails.filter((f) => f.email === email && f.at >= since && (!ip || f.ip === ip)).length;
    },
    async recordFailure(email, ip) { state.fails.push({ email, ip, at: state.clock }); },
    async clearFailures(email) { state.fails = state.fails.filter((f) => f.email !== email); },
    async checkPassword(_email, password) { checked.push(password); return password === SECRET ? 'ok' : 'wrong'; },
    async dummyCheck(password) { dummies.push(password); return 'wrong'; },
    async sleep(ms) { slept.push(ms); },
    async loadRow() { return state.row; },
    async mint(row) { minted.push(row); return { ok: true, body: { ok: true, athleteId: row.id, session: { access_token: 'at' } } }; },
    audit(line) { audits.push(line); },
    now: () => state.clock,
    ...over,
  };
  return { deps, audits, minted, checked, dummies, slept, state };
}

const CONFIG = { email: ADDRESS };
const attempt = (deps: ReviewerDeps, email: string, password: string, ip = '203.0.113.7') =>
  reviewerSignIn(CONFIG, { email, password, ip }, deps);

describe('reviewer sign-in: config', () => {
  it('is off unless exactly one address is set', () => {
    expect(reviewerLoginConfig({})).toBeNull();
    expect(reviewerLoginConfig({ REVIEWER_LOGIN_EMAIL: '' })).toBeNull();
    expect(reviewerLoginConfig({ REVIEWER_LOGIN_EMAIL: `${ADDRESS},other@x.example` })).toBeNull();
    expect(reviewerLoginConfig({ REVIEWER_LOGIN_EMAIL: 'not-an-address' })).toBeNull();
    expect(reviewerLoginConfig({ REVIEWER_LOGIN_EMAIL: ` ${ADDRESS.toUpperCase()} ` })).toEqual({ email: ADDRESS });
  });

  it('closes itself at REVIEWER_LOGIN_UNTIL, and an unparsable time box reads as closed', () => {
    const env = { REVIEWER_LOGIN_EMAIL: ADDRESS, REVIEWER_LOGIN_UNTIL: '2026-12-20T00:00:00Z' };
    expect(reviewerLoginConfig(env, Date.parse('2026-12-19T23:59:59Z'))).toEqual({ email: ADDRESS });
    expect(reviewerLoginConfig(env, Date.parse('2026-12-20T00:00:00Z'))).toBeNull();
    expect(reviewerLoginConfig({ ...env, REVIEWER_LOGIN_UNTIL: 'next week' })).toBeNull();
  });

  it('never accepts a privileged address from lib/constants, whatever the env says', () => {
    for (const a of ['grosfeldofer@gmail.com', 'madregot.club@gmail.com', 'yairgb@gmail.com']) {
      expect(reviewerLoginConfig({ REVIEWER_LOGIN_EMAIL: a })).toBeNull();
    }
  });

  it('compares the address case-insensitively, in constant time on digests', () => {
    expect(sameAddress(' Reviewer@Review.Example ', ADDRESS)).toBe(true);
    expect(sameAddress('reviewer@review.exampl', ADDRESS)).toBe(false);
    const src = readFileSync(join(__dirname, '..', 'lib/auth/reviewer-login.ts'), 'utf8');
    expect(src).toMatch(/timingSafeEqual\(digest\(normaliseEmail\(a\)\), digest\(normaliseEmail\(b\)\)\)/);
  });

  it('only an approved, non-staff test runner may use the door', () => {
    expect(rowRefusal({ ...ROW })).toBeNull();
    expect(rowRefusal(null)).toBe('no-row');
    expect(rowRefusal({ ...ROW, is_test_account: false })).toBe('not-test-account');
    expect(rowRefusal({ ...ROW, is_test_account: null })).toBe('not-test-account');
    expect(rowRefusal({ ...ROW, approved: false })).toBe('not-approved');
    expect(rowRefusal({ ...ROW, status: 'removed' })).toBe('closed');
    expect(rowRefusal({ ...ROW, role: 'coach' })).toBe('not-runner');
    expect(rowRefusal({ ...ROW, role: 'admin' })).toBe('not-runner');
    expect(rowRefusal({ ...ROW, extra_roles: ['coach'] })).toBe('extra-roles');
    expect(rowRefusal({ ...ROW, is_super_user: true })).toBe('super-user');
  });
});

describe('reviewer sign-in: the flow', () => {
  it('a wrong address gets the wrong-password 401, and the password is never tried', async () => {
    const { deps, checked, state } = fakeDeps();
    const r = await attempt(deps, 'someone@else.example', SECRET);
    expect(r).toEqual({ status: 401, body: { error: 'invalid-credentials' } });
    expect(checked).toEqual([]);
    // A stranger's guesses don't count toward the lockout: nobody can lock the reviewer out blind.
    expect(state.fails).toEqual([]);
  });

  it('a wrong password is 401 and counts one failure for that IP', async () => {
    const { deps, state } = fakeDeps();
    const r = await attempt(deps, ADDRESS, 'nope');
    expect(r).toEqual({ status: 401, body: { error: 'invalid-credentials' } });
    expect(state.fails).toEqual([{ email: ADDRESS, ip: ipKey('203.0.113.7'), at: state.clock }]);
  });

  it(`locks an IP after ${IP_FAIL_LIMIT} failures — even the right password is not tried — and lifts after the window`, async () => {
    const { deps, checked, state } = fakeDeps();
    for (let i = 0; i < IP_FAIL_LIMIT; i++) expect((await attempt(deps, ADDRESS, `bad-${i}`)).status).toBe(401);
    const locked = await attempt(deps, ADDRESS, SECRET);
    expect(locked).toEqual({ status: 429, body: { error: 'locked' } });
    expect(checked).not.toContain(SECRET);
    // Another IP is not locked by this one.
    expect((await attempt(deps, ADDRESS, SECRET, '198.51.100.9')).status).toBe(200);
    // (that success cleared the counters) — lock again, then wait out 15 minutes.
    for (let i = 0; i < IP_FAIL_LIMIT; i++) await attempt(deps, ADDRESS, `bad-${i}`);
    expect((await attempt(deps, ADDRESS, SECRET)).status).toBe(429);
    state.clock += 15 * 60_000 + 1;
    expect((await attempt(deps, ADDRESS, SECRET)).status).toBe(200);
  });

  it(`locks for everyone after ${GLOBAL_FAIL_LIMIT} failures in an hour from many IPs`, async () => {
    const { deps } = fakeDeps();
    for (let i = 0; i < GLOBAL_FAIL_LIMIT; i++) await attempt(deps, ADDRESS, 'bad', `10.0.0.${i}`);
    expect(await attempt(deps, ADDRESS, SECRET, '10.9.9.9')).toEqual({ status: 429, body: { error: 'locked' } });
  });

  it('fails closed when the lockout store cannot be read', async () => {
    const { deps, checked } = fakeDeps({ countFailures: async () => null });
    expect(await attempt(deps, ADDRESS, SECRET)).toEqual({ status: 503, body: { error: 'not-ready' } });
    expect(checked).toEqual([]);
  });

  it('the right password on a row that is not a test account is refused, and nothing is minted', async () => {
    const { deps, minted, audits } = fakeDeps(undefined, { fails: [], row: { ...ROW, is_test_account: false }, clock: Date.now() });
    expect(await attempt(deps, ADDRESS, SECRET)).toEqual({ status: 403, body: { error: 'not-allowed' } });
    expect(minted).toEqual([]);
    expect(audits.at(-1)).toMatchObject({ outcome: 'refused', reason: 'not-test-account' });
  });

  it('the right password on a staff row is refused', async () => {
    const { deps, minted } = fakeDeps(undefined, { fails: [], row: { ...ROW, role: 'coach' }, clock: Date.now() });
    expect((await attempt(deps, ADDRESS, SECRET)).status).toBe(403);
    expect(minted).toEqual([]);
  });

  it('never creates an account: no row, no session', async () => {
    const { deps, minted } = fakeDeps(undefined, { fails: [], row: null, clock: Date.now() });
    expect((await attempt(deps, ADDRESS, SECRET)).status).toBe(403);
    expect(minted).toEqual([]);
  });

  it('success mints the member session for that row and clears the failures', async () => {
    const { deps, minted, state } = fakeDeps();
    await attempt(deps, ADDRESS, 'bad');
    const r = await attempt(deps, ` ${ADDRESS.toUpperCase()}`, SECRET);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, athleteId: ROW.id, session: { access_token: 'at' } });
    expect(minted).toEqual([{ ...ROW, email: ADDRESS }]);
    expect(state.fails).toEqual([]);
  });

  it('audit lines never carry the password or the address', async () => {
    const { deps, audits } = fakeDeps();
    await attempt(deps, ADDRESS, 'bad-guess-xyz');
    await attempt(deps, 'other@x.example', 'p');
    await attempt(deps, ADDRESS, SECRET);
    const text = JSON.stringify(audits);
    expect(audits.map((a) => a.outcome)).toEqual(['wrong-password', 'wrong-address', 'ok']);
    expect(text).not.toMatch(/bad-guess-xyz|battery|reviewer@|other@/);
    expect(audits.every((a) => typeof a.ip === 'string' && !String(a.ip).includes('203.0.113'))).toBe(true);
  });

  it('timing: both paths run the same lockout reads and the same fixed-cost scrypt; only the right address asks the Supabase grant', async () => {
    const reads: string[] = [];
    const { deps, checked, dummies } = fakeDeps();
    const counting: ReviewerDeps = { ...deps, async countFailures(e, since, ip) { reads.push(ip ? 'ip' : 'all'); return deps.countFailures(e, since, ip); } };
    await attempt(counting, 'someone@else.example', 'guess-1');
    expect(reads.sort()).toEqual(['all', 'ip']);
    expect(dummies).toEqual(['guess-1']);
    expect(checked).toEqual([]);
    reads.length = 0;
    await attempt(counting, ADDRESS, 'guess-2');
    expect(reads.sort()).toEqual(['all', 'ip']);
    expect(checked).toEqual(['guess-2']);
    // The wrong-password path pays the dummy scrypt too, so its CPU matches the wrong-address path.
    expect(dummies).toEqual(['guess-1', 'guess-2']);
  });

  it('no local password compare: the verdict is the grant\'s alone, the dummy step never decides', async () => {
    // A dummy that (wrongly) said 'ok' must not open the door, and a grant 'ok' is not vetoed by it.
    const yes = fakeDeps({ async dummyCheck() { return 'ok'; } });
    expect((await attempt(yes.deps, 'someone@else.example', SECRET)).status).toBe(401);
    expect((await attempt(yes.deps, ADDRESS, 'nope')).status).toBe(401);
    expect((await attempt(yes.deps, ADDRESS, SECRET)).status).toBe(200);
    // And the lib holds no string compare of a password at all.
    for (const file of ['src/lib/auth/reviewer-login.ts', 'src/app/api/auth/reviewer/route.ts']) {
      const code = readFileSync(join(process.cwd(), file), 'utf8').split('\n').filter((l) => !/typeof /.test(l)).join('\n');
      expect(code, file).not.toMatch(/password\s*[!=]==?|[!=]==?\s*password\b|password\.(localeCompare|startsWith|includes)\(/i);
    }
  });

  it('timing: every answer is held to the same floor — wrong address, wrong password, success', async () => {
    for (const [email, pw] of [['someone@else.example', 'x'], [ADDRESS, 'nope'], [ADDRESS, SECRET]] as const) {
      const { deps, slept, state } = fakeDeps();
      // The clock moves 300 ms while the attempt runs; the sleep makes up the rest.
      const slow: ReviewerDeps = { ...deps, async countFailures(e, since, ip) { state.clock += 150; return deps.countFailures(e, since, ip); } };
      await attempt(slow, email, pw);
      expect(slept, email + pw).toEqual([reviewerTiming.minResponseMs - 300]);
    }
    // Already slower than the floor: no extra wait.
    const { deps, slept, state } = fakeDeps();
    await attempt({ ...deps, async checkPassword() { state.clock += reviewerTiming.minResponseMs + 1; return 'wrong'; } }, ADDRESS, 'nope');
    expect(slept).toEqual([]);
  });

  it('a wrong address stays a plain 401 even when the door is locked or the store is down', async () => {
    const down = fakeDeps({ async countFailures() { return null; } });
    expect((await attempt(down.deps, 'someone@else.example', 'x')).status).toBe(401);
    const locked = fakeDeps({ async countFailures() { return GLOBAL_FAIL_LIMIT; } });
    expect((await attempt(locked.deps, 'someone@else.example', 'x')).status).toBe(401);
    expect((await attempt(locked.deps, ADDRESS, 'x')).status).toBe(429);
  });

  it('the fixed-cost check never accepts a password', async () => {
    expect(await fixedCostCheck(SECRET)).toBe('wrong');
    expect(await fixedCostCheck('')).toBe('wrong');
  });

  it('rejects a missing or oversized password without trying it', async () => {
    const { deps, checked } = fakeDeps();
    expect((await attempt(deps, ADDRESS, '')).status).toBe(400);
    expect((await attempt(deps, ADDRESS, 'x'.repeat(300))).status).toBe(400);
    expect(checked).toEqual([]);
  });
});

// ── The route, with a fake Supabase ──

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  athletes: [] as Row[],
  loginCodes: [] as Row[],
  signIns: [] as { email: string; password: string }[],
  signOuts: 0,
  minted: [] as Row[],
}));

function table(name: string) {
  const rows = () => (name === 'athletes' ? h.athletes : h.loginCodes);
  const filters: Array<(r: Row) => boolean> = [];
  let mode: 'select' | 'delete' = 'select';
  let head = false;
  let lim = Infinity;
  const b: Record<string, unknown> = {};
  b.select = (_c: string, opts?: { head?: boolean }) => { head = !!opts?.head; return b; };
  b.eq = (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b; };
  b.gte = (k: string, v: string) => { filters.push((r) => String(r[k]) >= v); return b; };
  b.like = (k: string, v: string) => { const p = v.replace(/%$/, ''); filters.push((r) => String(r[k]).startsWith(p)); return b; };
  b.limit = (n: number) => { lim = n; return b; };
  b.delete = () => { mode = 'delete'; return b; };
  b.insert = async (row: Row) => { rows().push({ ...row, created_at: new Date().toISOString() }); return { error: null }; };
  b.then = (res: (v: unknown) => unknown) => {
    const hit = rows().filter((r) => filters.every((f) => f(r)));
    if (mode === 'delete') {
      const keep = rows().filter((r) => !hit.includes(r));
      if (name === 'athletes') h.athletes = keep; else h.loginCodes = keep;
      return Promise.resolve({ error: null }).then(res);
    }
    return Promise.resolve(head ? { count: hit.length, error: null } : { data: hit.slice(0, lim), error: null }).then(res);
  };
  return b;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (n: string) => table(n) }) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: async (c: { email: string; password: string }) => {
        h.signIns.push(c);
        return c.password === SECRET
          ? { data: { session: { access_token: 'pw-session' } }, error: null }
          : { data: { session: null }, error: { status: 400, message: 'Invalid login credentials' } };
      },
      admin: { signOut: async (jwt: string, scope: string) => { if (jwt === 'pw-session' && scope === 'local') h.signOuts += 1; return { error: null }; } },
    },
  }),
}));
vi.mock('@/lib/auth/member-session', () => ({
  mintMemberSession: async (_db: unknown, member: Row) => {
    h.minted.push(member);
    return { ok: true, body: { ok: true, athleteId: member.id, session: { access_token: 'member-session' } } };
  },
}));

const post = (body: unknown, ip = '192.0.2.1') =>
  new Request('https://www.madregot.app/api/auth/reviewer', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body),
  });

describe('POST /api/auth/reviewer', () => {
  beforeEach(() => {
    h.athletes = [{ ...ROW }];
    h.loginCodes = [];
    h.signIns = [];
    h.signOuts = 0;
    h.minted = [];
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(reviewerTiming, 'sleep').mockResolvedValue(undefined);
  });
  afterEach(() => {
    delete process.env.REVIEWER_LOGIN_EMAIL;
    delete process.env.REVIEWER_LOGIN_UNTIL;
    vi.restoreAllMocks();
  });

  it('is 404 on GET and POST while REVIEWER_LOGIN_EMAIL is unset — nothing is read', async () => {
    const { GET, POST } = await import('@/app/api/auth/reviewer/route');
    expect(GET().status).toBe(404);
    const r = await POST(post({ email: ADDRESS, password: SECRET }));
    expect(r.status).toBe(404);
    expect(h.signIns).toEqual([]);
    expect(h.minted).toEqual([]);
  });

  it('is 404 once the time box has passed', async () => {
    process.env.REVIEWER_LOGIN_EMAIL = ADDRESS;
    process.env.REVIEWER_LOGIN_UNTIL = '2020-01-01T00:00:00Z';
    const { GET, POST } = await import('@/app/api/auth/reviewer/route');
    expect(GET().status).toBe(404);
    expect((await POST(post({ email: ADDRESS, password: SECRET }))).status).toBe(404);
  });

  it('GET says available when on', async () => {
    process.env.REVIEWER_LOGIN_EMAIL = ADDRESS;
    const { GET } = await import('@/app/api/auth/reviewer/route');
    const r = GET();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ available: true });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('wrong address 401, wrong password 401 with a lockout row, right password mints and drops the password session', async () => {
    process.env.REVIEWER_LOGIN_EMAIL = ADDRESS;
    const { POST } = await import('@/app/api/auth/reviewer/route');
    const sleep = vi.mocked(reviewerTiming.sleep);
    expect((await POST(post({ email: 'x@y.example', password: SECRET }, '192.0.2.10'))).status).toBe(401);
    expect(h.signIns).toEqual([]);
    expect(sleep).toHaveBeenCalledTimes(1);

    expect((await POST(post({ email: ADDRESS, password: 'wrong' }, '192.0.2.10'))).status).toBe(401);
    expect(h.loginCodes).toHaveLength(1);
    expect(h.loginCodes[0]).toMatchObject({ email: ADDRESS, code_hash: `${REVIEWER_FAIL_PREFIX}${ipKey('192.0.2.10')}`, attempts: 5 });
    // Both 401s went through the same floor (the route has no faster exit for a wrong address).
    expect(sleep).toHaveBeenCalledTimes(2);

    const ok = await POST(post({ email: ADDRESS, password: SECRET }, '192.0.2.10'));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ athleteId: ROW.id, session: { access_token: 'member-session' } });
    expect(h.signOuts).toBe(1);
    expect(h.minted).toHaveLength(1);
    expect(h.loginCodes).toEqual([]);
    // No device cookie: a password change must end this account's access.
    expect(ok.headers.get('set-cookie')).toBeNull();
  });

  it('locks after five failures from one IP', async () => {
    process.env.REVIEWER_LOGIN_EMAIL = ADDRESS;
    const { POST } = await import('@/app/api/auth/reviewer/route');
    for (let i = 0; i < 5; i++) expect((await POST(post({ email: ADDRESS, password: `w${i}` }, '192.0.2.20'))).status).toBe(401);
    const r = await POST(post({ email: ADDRESS, password: SECRET }, '192.0.2.20'));
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: 'locked' });
    expect(h.minted).toEqual([]);
  });

  it('refuses a row that is not a test account even with the right password', async () => {
    process.env.REVIEWER_LOGIN_EMAIL = ADDRESS;
    h.athletes = [{ ...ROW, is_test_account: false }];
    const { POST } = await import('@/app/api/auth/reviewer/route');
    const r = await POST(post({ email: ADDRESS, password: SECRET }, '192.0.2.30'));
    expect(r.status).toBe(403);
    expect(h.minted).toEqual([]);
  });
});

describe('the off switch and the remove script (security review of #477)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('every doc names deleting the Supabase auth user as the real off switch; UNTIL closes only the route', () => {
    for (const f of ['CLAUDE.md', 'docs/app-review.md', 'supabase/ops/reviewer-account.sql', 'supabase/ops/reviewer-account-remove.sql']) {
      const t = read(f).replace(/\s+/g, ' ');
      expect(t, f).toMatch(/(real )?off switch( is|:)? (is )?delet(e|ing) the (Supabase )?auth user|delete the reviewer address\. THIS is the real off switch/i);
      expect(t, f).toMatch(/closes? (\*\*)?only (this|the) route|closes only \/api\/auth\/reviewer/i);
    }
  });

  it('the remove script: the address typed once at the top, the create script\'s guards, one transaction, idempotent', () => {
    const sql = read('supabase/ops/reviewer-account-remove.sql');
    const body = sql.slice(sql.indexOf('BEGIN;'));
    expect(body.match(/VALUES \(lower\(trim\('[^']*'\)\)\)/g)).toHaveLength(1);
    expect(body.indexOf('INSERT INTO _reviewer')).toBeLessThan(body.indexOf('DO $$'));
    // Guards (same as reviewer-account.sql), all before the first DELETE.
    const guards = body.slice(0, body.indexOf('DELETE FROM'));
    for (const g of [/LIKE '%@replace\.invalid'/, /!~ '\^\[\^@\\s\]\+@/, /grosfeldofer@gmail\.com/, /column_name = 'is_test_account'/,
      /lower\(email\) = addr AND id <> 'a99e0000-0000-4000-8000-000000000001'/, /lower\(email\) <> addr/, /is_test_account IS DISTINCT FROM true\)/]) {
      expect(guards).toMatch(g);
    }
    // Lockout rows go by the typed address, never by the (possibly anonymised) row.
    expect(body).toMatch(/DELETE FROM login_codes WHERE email IN \(SELECT email FROM _reviewer\);/);
    // Transaction; every delete by fixed id, so a second run deletes nothing.
    expect(body.trim().endsWith('COMMIT;')).toBe(true);
    for (const d of body.match(/DELETE FROM [^;]+;/g) || []) expect(d).toMatch(/a99e0000-|_reviewer/);
  });
});
