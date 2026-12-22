import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The exported surface of lib/auth-session.ts. Row picking, the Strava identity, the local
// JWT check and view-as each have their own file (sessionDuplicateEmail, sessionStravaIdentity,
// requireSessionLocalJwt, sessionViewAs); this one covers what those leave open: the missing-
// column fallbacks, privilege flags, cache behaviour, requireAthlete, mayViewAs and the error
// bodies. All data is synthetic.

type Row = Record<string, unknown>;

let athletesByEmail: Record<string, Row[]>;
let coachRows: Row[];
/** Columns this database does not have: selecting one answers 42703, as Postgres does. */
let missingColumns: string[];
let verifiedEmail: string | null;
let getUserCalls: number;
/** What getUser answers instead of the verified address: an upstream error, or a throw. */
let getUserError: { status?: number; message: string } | null;
let getUserThrows: boolean;
/** A non-42703 failure on every athletes read (e.g. a timeout). */
let athletesFailure: { code: string; message: string } | null;
let reads: Array<{ table: string; columns: string; filters: Record<string, unknown> }>;

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getUser: async () => {
        getUserCalls += 1;
        if (getUserThrows) throw new Error('network down');
        if (getUserError) return { data: { user: null }, error: getUserError };
        return { data: { user: { email: verifiedEmail } }, error: null };
      },
    },
  }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const read = { table, columns: '', filters: {} as Record<string, unknown> };
      reads.push(read);
      const answer = () => {
        if (table === 'coaches') return { data: coachRows, error: null };
        if (athletesFailure) return { data: null, error: athletesFailure };
        if (missingColumns.some((c) => read.columns.includes(c))) {
          return { data: null, error: { code: '42703', message: 'column does not exist' } };
        }
        return { data: athletesByEmail[String(read.filters.email)] ?? [], error: null };
      };
      const chain = {
        select: (columns: string) => { read.columns = columns; return chain; },
        eq: (column: string, value: unknown) => { read.filters[column] = value; return chain; },
        order: () => chain,
        limit: () => chain,
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve),
      };
      return chain;
    },
  }),
}));

const {
  authError,
  authErrorCode,
  clearSessionCache,
  invalidateToken,
  mayViewAs,
  requireAthlete,
  requireSession,
} = await import('@/lib/auth-session');

const EMAIL = 'runner@example.com';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** An HS256 token, so the local check defers to the mocked getUser. `claims` go in unverified. */
function token(claims: Row = {}): string {
  return `${b64({ alg: 'HS256' })}.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}.sig`;
}

function request(authorization = `Bearer ${token()}`, path = '/api/feed'): Request {
  return new Request(`https://app.example.com${path}`, { headers: { authorization } });
}

function athlete(over: Row = {}): Row {
  return { id: 'a1', name: 'Test Runner', email: EMAIL, role: 'runner', group_id: 'g1', status: 'active', approved: true, ...over };
}

async function userOf(req = request()) {
  const result = await requireSession(req);
  if (!result.ok) throw new Error(`expected a session, got ${result.status} ${result.error}`);
  return result.user;
}

beforeEach(() => {
  clearSessionCache();
  athletesByEmail = { [EMAIL]: [athlete()] };
  coachRows = [];
  missingColumns = [];
  verifiedEmail = EMAIL;
  getUserCalls = 0;
  getUserError = null;
  getUserThrows = false;
  athletesFailure = null;
  reads = [];
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.example.com');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('requireSession — the authorization header', () => {
  it('accepts any casing of the scheme and extra spaces', async () => {
    expect((await userOf(request(`bEaReR   ${token()}`))).athleteId).toBe('a1');
  });

  it.each(['Basic abc', 'Bearer', 'abc'])('"%s" is a missing token, and nothing is asked', async (header) => {
    expect(await requireSession(request(header))).toEqual({ ok: false, status: 401, error: 'Missing bearer token' });
    expect(getUserCalls).toBe(0);
    expect(reads).toEqual([]);
  });
});

describe('requireSession — who the token belongs to', () => {
  it('normalises the verified address before looking it up', async () => {
    verifiedEmail = '  Runner@Example.com ';
    expect((await userOf()).email).toBe(EMAIL);
  });

  it('401s a verified token that carries no email', async () => {
    verifiedEmail = null;
    expect(await requireSession(request())).toEqual({ ok: false, status: 401, error: 'Session has no email' });
  });

  it('reuses the early lookup when the claimed address is the verified one', async () => {
    await userOf(request(`Bearer ${token({ email: EMAIL })}`));
    expect(reads.map((r) => r.filters.email)).toEqual([EMAIL]);
  });

  it('never trusts the unverified email claim: the verified address decides', async () => {
    athletesByEmail['boss@example.com'] = [athlete({ id: 'boss', email: 'boss@example.com', role: 'admin' })];
    const user = await userOf(request(`Bearer ${token({ email: 'boss@example.com' })}`));
    expect(user).toMatchObject({ athleteId: 'a1', role: 'runner', isStaff: false });
  });
});

describe('requireSession — failures before any row is read', () => {
  it('500s when Supabase is not configured, without asking anybody', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    expect(await requireSession(request())).toEqual({ ok: false, status: 500, error: 'Supabase not configured' });
    expect(getUserCalls).toBe(0);
  });

  it('401s a token whose own exp has passed, without a verification round trip', async () => {
    const expired = `Bearer ${token({ exp: Math.floor(Date.now() / 1000) - 60 })}`;
    expect(await requireSession(request(expired))).toEqual({ ok: false, status: 401, error: 'Invalid or expired session' });
    expect(getUserCalls).toBe(0);
  });

  it('an upstream 4xx is about the token: 401', async () => {
    getUserError = { status: 403, message: 'bad jwt' };
    expect(await requireSession(request())).toEqual({ ok: false, status: 401, error: 'Invalid or expired session' });
  });

  it.each([429, 500, 503])('an upstream %i is about the auth service: 503, not 401', async (status) => {
    getUserError = { status, message: 'upstream' };
    expect(await requireSession(request())).toEqual({ ok: false, status: 503, error: 'Could not verify session, try again' });
  });

  it("an upstream error with no status is treated as the token's fault", async () => {
    getUserError = { message: 'no status' };
    expect(await requireSession(request())).toMatchObject({ ok: false, status: 401 });
  });

  it('a network throw from the auth service is 503', async () => {
    getUserThrows = true;
    expect(await requireSession(request())).toEqual({ ok: false, status: 503, error: 'Could not verify session, try again' });
  });

  it('a 503 is not cached: the next request verifies again and gets in', async () => {
    const t = token();
    getUserError = { status: 503, message: 'down' };
    expect((await requireSession(request(`Bearer ${t}`))).ok).toBe(false);
    getUserError = null;
    expect((await userOf(request(`Bearer ${t}`))).athleteId).toBe('a1');
    expect(getUserCalls).toBe(2);
  });
});

describe('requireSession — what the row grants', () => {
  it('403s a verified address with neither an athlete nor a coach row', async () => {
    athletesByEmail = {};
    expect(await requireSession(request())).toEqual({ ok: false, status: 403, error: 'No membership found for this account' });
  });

  it('a non-missing-column failure is not retried with fewer columns', async () => {
    athletesFailure = { code: '57014', message: 'statement timeout' };
    const r = await requireSession(request());
    expect(r.ok).toBe(false);
    // A failed read proves nothing: a retryable 503, never the 403 "No membership found"
    // (auth/me's account_inactive, which signs the native app out, is built on that 403).
    expect(r).toMatchObject({ status: 503, error: 'Could not verify session, try again' });
    expect(reads.filter((r) => r.table === 'athletes')).toHaveLength(1);
  });

  it("athleteEmail is the row's address only when it differs from the session's", async () => {
    expect((await userOf()).athleteEmail).toBeNull();
    clearSessionCache();
    athletesByEmail[EMAIL] = [athlete({ email: 'real@example.com' })];
    expect((await userOf()).athleteEmail).toBe('real@example.com');
  });

  it('prefers an active row over a newer inactive duplicate', async () => {
    athletesByEmail[EMAIL] = [athlete({ id: 'newer', status: 'inactive' }), athlete({ id: 'older' })];
    expect((await userOf()).athleteId).toBe('older');
  });

  it('fills blanks with safe defaults', async () => {
    athletesByEmail[EMAIL] = [athlete({ name: null, role: null, group_id: null })];
    expect(await userOf()).toMatchObject({
      name: '', role: 'runner', roles: ['runner'], groupId: null,
      isStaff: false, isSuperUser: false, canApprove: false, isCoreRunner: false,
    });
  });

  it('reads the privilege flags off the row', async () => {
    athletesByEmail[EMAIL] = [athlete({ is_super_user: true, is_approver: true, is_core_runner: true })];
    expect(await userOf()).toMatchObject({ isSuperUser: true, canApprove: true, isCoreRunner: true });
  });

  it('an extra role makes a runner staff', async () => {
    athletesByEmail[EMAIL] = [athlete({ extra_roles: ['academy_manager'] })];
    expect(await userOf()).toMatchObject({ role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true });
  });

  it('a coaches-only account is staff, with no athlete row and no flags', async () => {
    athletesByEmail = {};
    coachRows = [{ id: 'c1', name: null, role: null }];
    expect(await userOf()).toMatchObject({
      athleteId: null, name: '', role: 'coach', roles: ['coach'], membership: 'active',
      isStaff: true, isSuperUser: false, canApprove: false, isCoreRunner: false,
    });
  });
});

describe('requireSession — migrations not applied', () => {
  it('without extra_roles, the privilege flags survive', async () => {
    missingColumns = ['extra_roles'];
    athletesByEmail[EMAIL] = [athlete({ is_super_user: true })];
    expect((await userOf()).isSuperUser).toBe(true);
    expect(reads).toHaveLength(2);
  });

  it('without the flag columns, the approval gate still holds', async () => {
    missingColumns = ['extra_roles', 'is_super_user'];
    athletesByEmail[EMAIL] = [athlete({ approved: false })];
    expect(await requireSession(request())).toEqual({ ok: false, status: 403, error: 'pending_approval' });
  });

  it('without `approved`, nobody is locked out', async () => {
    missingColumns = ['extra_roles', 'is_super_user', 'approved'];
    athletesByEmail[EMAIL] = [athlete({ approved: undefined, status: 'invited' })];
    expect((await userOf()).membership).toBe('active');
    expect(reads).toHaveLength(4);
  });
});

describe('the session cache, through requireSession', () => {
  it('keeps answering from memory until invalidateToken drops that token', async () => {
    const t = token();
    expect((await userOf(request(`Bearer ${t}`))).role).toBe('runner');
    athletesByEmail[EMAIL] = [athlete({ role: 'coach' })];
    expect((await userOf(request(`Bearer ${t}`))).role).toBe('runner');
    expect(getUserCalls).toBe(1);

    invalidateToken(t);
    expect((await userOf(request(`Bearer ${t}`))).role).toBe('coach');
    expect(getUserCalls).toBe(2);
  });

  it('never caches a refusal, so a member added a moment later gets in', async () => {
    const t = token();
    athletesByEmail = {};
    expect(await requireSession(request(`Bearer ${t}`))).toMatchObject({ ok: false, status: 403 });
    athletesByEmail = { [EMAIL]: [athlete()] };
    expect((await userOf(request(`Bearer ${t}`))).athleteId).toBe('a1');
  });

  it('does not outlive the token', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    const t = token({ exp: Math.floor(Date.now() / 1000) + 10 });
    await userOf(request(`Bearer ${t}`));
    vi.setSystemTime(new Date('2026-01-01T00:00:11Z'));
    expect(await requireSession(request(`Bearer ${t}`))).toEqual({ ok: false, status: 401, error: 'Invalid or expired session' });
  });
});

describe('requireAthlete', () => {
  it('passes an active member through with their athlete id', async () => {
    expect(await requireAthlete(request())).toMatchObject({ ok: true, user: { athleteId: 'a1', email: EMAIL } });
  });

  it('hands back the session failure unchanged', async () => {
    expect(await requireAthlete(request('Basic abc'))).toEqual({ ok: false, status: 401, error: 'Missing bearer token' });
  });

  it('refuses a staff account with no athlete row', async () => {
    athletesByEmail = {};
    coachRows = [{ id: 'c1', name: 'Test Coach', role: 'coach' }];
    expect(await requireAthlete(request())).toEqual({ ok: false, status: 403, error: 'This account has no athlete profile' });
  });

  it.each(['invited', null])('refuses a row with status %s, which requireSession lets read', async (status) => {
    athletesByEmail[EMAIL] = [athlete({ status })];
    expect((await requireSession(request())).ok).toBe(true);
    expect(await requireAthlete(request())).toEqual({ ok: false, status: 403, error: 'Account is not active' });
  });
});

describe('mayViewAs', () => {
  it.each([
    ['the super user', { isSuperUser: true, role: 'runner' }, true],
    ['a primary admin', { isSuperUser: false, role: 'admin' }, true],
    ['an extra-role admin', { isSuperUser: false, role: 'coach', roles: ['coach', 'admin'] }, true],
    ['a coach', { isSuperUser: false, role: 'coach', roles: ['coach'] }, false],
    ['an academy manager', { isSuperUser: false, role: 'runner', roles: ['runner', 'academy_manager'] }, false],
    ['a runner', { isSuperUser: false, role: 'runner' }, false],
  ])('%s → %s', (_who, user, expected) => {
    expect(mayViewAs(user)).toBe(expected);
  });
});

describe('authErrorCode / authError', () => {
  it.each([
    [401, 'Missing bearer token', 'unauthenticated'],
    [401, 'Invalid or expired session', 'session_invalid'],
    [401, 'Session has no email', 'session_invalid'],
    [503, 'Could not verify session, try again', 'auth_unavailable'],
    [400, 'Bad view-as id', 'bad_request'],
    [403, 'view_as_read_only', 'view_as_read_only'],
    [404, 'Viewed athlete not found', 'not_found'],
    [403, 'pending_approval', 'pending'],
    [403, 'Staff access required', 'staff_required'],
  ])('%i "%s" → %s', (status, error, code) => {
    expect(authErrorCode({ status, error })).toBe(code);
  });

  it.each([[403, 'forbidden'], [500, 'internal'], [418, 'bad_request']])('an unlisted error falls back to its status: %i → %s', (status, code) => {
    expect(authErrorCode({ status, error: 'something new' })).toBe(code);
  });

  // docs/api-errors.md: `inactive` is what sends a client to the "access removed" screen.
  it('a revoked member is told `inactive`, not a generic `forbidden`', async () => {
    athletesByEmail[EMAIL] = [athlete({ status: 'inactive' })];
    const result = await requireSession(request());
    if (result.ok) throw new Error('a revoked account must not get in');
    const response = authError(result);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'account-inactive', code: 'inactive' });
  });

  it('sends only the message and the code', async () => {
    const response = authError({ ok: false, status: 401, error: 'Missing bearer token', secret: 'x' } as { status: number; error: string });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Missing bearer token', code: 'unauthenticated' });
  });
});
