import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/public/signup/status — the two promises the public route rests on:
 *   1. a wrong id and a wrong secret are the SAME 404, whatever state the request is in,
 *      and neither one changes anything;
 *   2. the one-time session grant is minted once, also when two polls overlap.
 * The plain happy paths live in onboardingNative.test.ts. Synthetic data only.
 */
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let updates: Array<{ table: string; patch: Row }>;
/** When > 0, reads of signup_requests wait until this many have arrived (overlapping polls). */
let holdReads = 0;
let held: Array<() => void> = [];
/** Which reads fail, by table and columns. */
let broken: (table: string, columns: string) => boolean = () => false;
let brokenCode = '57014';
/** Runs right after the grant was claimed: what somebody else does in that moment. */
let onClaim: () => void = () => {};
/** Giving the grant back fails in the database. */
let giveBackFails = false;

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let columns = '';
  const run = (): { data: Row[] | null; error: { code: string; message: string } | null } => {
    if (!patch && broken(table, columns)) return { data: null, error: { code: brokenCode, message: 'timeout' } };
    const hit = (tables[table] || []).filter((r) => filters.every((f) => f(r)));
    if (patch && giveBackFails && patch.status_grant_used_at === null) {
      return { data: null, error: { code: '57014', message: 'timeout on runner@example.test' } };
    }
    if (patch) {
      updates.push({ table, patch });
      for (const r of hit) Object.assign(r, patch);
      if (patch.status_grant_used_at) onClaim();
    }
    // Copies, as the real client returns: a later write must not reach an earlier read.
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const chain: Record<string, unknown> = {
    select: (c?: string) => { columns = c ?? ''; return chain; },
    update: (p: Row) => { patch = p; return chain; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return chain; },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return chain; },
    limit: () => chain,
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return chain; },
    maybeSingle: async () => {
      const got = run();
      const data = got.data?.[0] ?? null;
      if (table === 'signup_requests' && holdReads > 0) {
        await new Promise<void>((release) => {
          held.push(release);
          if (held.length === holdReads) { holdReads = 0; held.forEach((r) => r()); }
        });
      }
      return { data, error: got.error };
    },
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
  };
  return chain;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: query }) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
const switches = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, failed: false }));
vi.mock('@/lib/features/server', () => ({ readEnablementRows: async () => ({ rows: [], failed: false }), readClubEnablementRows: async () => ({ rows: switches.rows, failed: switches.failed }) }));
const mint = vi.fn();
const reported = vi.fn();
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: (...a: unknown[]) => reported(...a) }));
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: (...a: unknown[]) => mint(...a) }));

const { POST } = await import('@/app/api/public/signup/status/route');
const { __resetRateLimit, hashStatusSecret, newStatusSecret } = await import('@/lib/onboarding/signup-status');

const { hashOfEmail } = await import('@/lib/join-flow/tokens');

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER_ID = '99999999-2222-3333-4444-555555555555';
const SECRET = newStatusSecret();
const MINTED = { ok: true, body: { ok: true, athleteId: 'a1', session: { access_token: 't' } } };

const ask = (body: unknown) => POST(new Request('https://x.test/api/public/signup/status', {
  method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': '10.0.0.1' },
}));
const request = () => tables.signup_requests[0];
/** Everything a caller can see of an answer. */
const seen = async (res: Response) => ({ status: res.status, headers: [...res.headers], body: await res.text() });

beforeEach(() => {
  // Minutes after the approval: the grant ends GRANT_DAYS later (joinLinkFollowUp.test.ts).
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-21T08:05:00Z') });
  __resetRateLimit();
  switches.rows = []; switches.failed = false;
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  updates = [];
  holdReads = 0;
  held = [];
  broken = () => false;
  brokenCode = '57014';
  onClaim = () => {};
  giveBackFails = false;
  reported.mockClear();
  mint.mockReset().mockResolvedValue(MINTED);
  tables = {
    signup_requests: [{
      id: ID, status: 'approved', created_at: '2026-11-21T07:41:00Z', status_secret_hash: hashStatusSecret(SECRET),
      status_grant_used_at: null, notify_opt_in_at: null, athlete_id: 'a1', group_id: null, approved_by: null, approved_at: '2026-11-21T08:00:00Z',
      intake: { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('runner@example.test') } },
    }],
    athletes: [{ id: 'a1', email: 'runner@example.test', name: 'Noa Barak', group_id: null, status: 'invited', approved: true, created_at: '2026-11-21T08:00:01Z' }],
    groups: [],
  };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('wrong id and wrong secret are the same 404', () => {
  it.each(['pending', 'approved', 'rejected'])('on a request that is %s', async (status) => {
    request().status = status;
    const wrongSecret = await seen(await ask({ id: ID, secret: newStatusSecret() }));
    const wrongId = await seen(await ask({ id: OTHER_ID, secret: SECRET }));
    expect(wrongSecret.status).toBe(404);
    expect(JSON.parse(wrongSecret.body)).toEqual({ error: 'not-found' });
    expect(wrongId).toEqual(wrongSecret);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a string', 12345],
    ['cut short', SECRET.slice(0, -1)],
    ['the stored hash itself', hashStatusSecret(SECRET)],
  ])('a secret that is %s answers like an unknown id', async (_name, secret) => {
    const wrongId = await seen(await ask({ id: OTHER_ID, secret: SECRET }));
    expect(wrongId.status).toBe(404);
    expect(await seen(await ask({ id: ID, secret }))).toEqual(wrongId);
  });

  it('a request that never got a secret answers the same 404', async () => {
    request().status_secret_hash = null;
    const wrongId = await seen(await ask({ id: OTHER_ID, secret: SECRET }));
    expect(wrongId.status).toBe(404);
    expect(await seen(await ask({ id: ID, secret: SECRET }))).toEqual(wrongId);
  });

  it('neither writes, mints, nor uses up the grant of the real applicant', async () => {
    await ask({ id: ID, secret: newStatusSecret(), notify: true });
    await ask({ id: OTHER_ID, secret: SECRET, notify: true });
    expect(updates).toEqual([]);
    expect(mint).not.toHaveBeenCalled();
    const real = await (await ask({ id: ID, secret: SECRET })).json();
    expect(real.session).toEqual(MINTED.body);
  });
});

describe('the session grant is minted once', () => {
  it('two overlapping polls that both read it as unused: one session between them', async () => {
    holdReads = 2;
    const answers = await Promise.all([ask({ id: ID, secret: SECRET }), ask({ id: ID, secret: SECRET })]);
    const bodies = await Promise.all(answers.map((r) => r.json()));
    expect(held).toHaveLength(2);
    expect(bodies.map((b) => b.status)).toEqual(['approved', 'approved']);
    expect(bodies.filter((b) => b.session)).toHaveLength(1);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('is claimed before the session is minted', async () => {
    let usedAtMint: unknown = null;
    mint.mockImplementation(async () => { usedAtMint = request().status_grant_used_at; return MINTED; });
    await ask({ id: ID, secret: SECRET });
    expect(usedAtMint).toEqual(expect.any(String));
  });

  it('a grant used earlier is never minted again', async () => {
    request().status_grant_used_at = '2026-11-21T08:00:00Z';
    const body = await (await ask({ id: ID, secret: SECRET })).json();
    expect(body.status).toBe('approved');
    expect(body).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
    expect(request().status_grant_used_at).toBe('2026-11-21T08:00:00Z');
  });

  it('a failed mint gives the grant back: the next poll gets the session, the one after does not', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mint.mockResolvedValueOnce({ ok: false, error: 'auth down' });
    const failed = await ask({ id: ID, secret: SECRET });
    expect(failed.status).toBe(200);
    expect(await failed.json()).not.toHaveProperty('session');
    expect(request().status_grant_used_at).toBeNull();
    expect(tables.athletes[0].last_seen_at).toBeUndefined(); // a failed mint is not a sign-in
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
    expect(await (await ask({ id: ID, secret: SECRET })).json()).not.toHaveProperty('session');
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('a poll before the approval does not use the grant', async () => {
    request().status = 'pending';
    expect(await (await ask({ id: ID, secret: SECRET })).json()).not.toHaveProperty('session');
    expect(request().status_grant_used_at).toBeNull();
    request().status = 'approved';
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
  });
});

describe('the session grant is only for the account this approval created', () => {
  const athlete = () => tables.athletes[0];

  it('an account the approval created gets it', async () => {
    const body = JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body);
    expect(body.session).toBeDefined();
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('an account that existed before the approval does not, and the grant is left unused', async () => {
    athlete().created_at = '2026-10-01T10:00:00Z';
    const body = JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body);
    expect(body.status).toBe('approved');
    expect(body.session).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it.each([
    ['a staff role', { role: 'coach' }],
    ['a staff extra role', { role: 'runner', extra_roles: ['academy_manager'] }],
  ])('an account with %s does not', async (_n, patch) => {
    Object.assign(athlete(), patch);
    const body = JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body);
    expect(body.session).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it('no approval time or no creation time: no session (sign in by code)', async () => {
    request().approved_at = null;
    expect(JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body).session).toBeUndefined();
    request().approved_at = '2026-11-21T08:00:00Z';
    delete athlete().created_at;
    expect(JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body).session).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });
});

describe('no session for a row or an address that carries staff rights: the form never proved the address', () => {
  const athlete = () => tables.athletes[0];
  const POWERS: Array<[string, () => void]> = [
    ['an address in the old coaches table', () => { tables.coaches = [{ id: 'c1', email: 'runner@example.test' }]; }],
    ['the same, written with capitals on the row', () => { tables.coaches = [{ id: 'c1', email: 'runner@example.test' }]; athlete().email = 'Runner@Example.test'; }],
    ['the approver mark', () => { athlete().is_approver = true; }],
    ['the owner mark', () => { athlete().is_super_user = true; }],
  ];

  it.each(POWERS)('%s: approved without a session, which the app answers with the code sign-in', async (_n, give) => {
    give();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: 'approved' });
    expect(body).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it.each([
    ['the coaches table', (t: string) => t === 'coaches'],
    ['the rights on the row', (t: string, c: string) => t === 'athletes' && c.includes('is_approver')],
  ])('%s cannot be read: the app is told to ask again, and the next poll gets the session', async (_n, fails) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    broken = fails;
    const res = await ask({ id: ID, secret: SECRET });
    // Not "approved": that is final for the app, which stops asking and drops its key.
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'failed', code: 'unavailable' });
    expect(mint).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
    broken = () => false;
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
  });

  it.each<[string, (t: string, c: string) => boolean]>([
    ['the member', (t, c) => t === 'athletes' && c.includes('group_id')],
    ['whether they already signed in', (t, c) => t === 'athletes' && c.includes('last_seen_at')],
    ['their sign-ins', (t) => t === 'onboarding_events'],
    ['the proven address', (t, c) => t === 'signup_requests' && c === 'intake'],
  ])('%s cannot be read: 503 too, reported with no address, nothing used up, and the next poll gets the session', async (_n, fails) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    broken = fails;
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'failed', code: 'unavailable' });
    expect(mint).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([logged.mock.calls, reported.mock.calls.map((c) => [String(c[1]), c[2]])])).not.toMatch(/example|timeout/);
    broken = () => false;
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
  });

  it('the member row is gone: approved alone, as before (nothing to ask again for)', async () => {
    tables.athletes = [];
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('session');
  });

  it('a read that fails after the session was given changes nothing: nobody asks for the rights then', async () => {
    await ask({ id: ID, secret: SECRET });
    broken = (t) => t === 'coaches';
    expect((await ask({ id: ID, secret: SECRET })).status).toBe(200);
  });

  it('before migration 158 no address could be proven: approved alone, and nothing is claimed', async () => {
    broken = (t, c) => t === 'signup_requests' && c === 'intake';
    brokenCode = '42703';
    const res = await ask({ id: ID, secret: SECRET });
    expect([res.status, updates]).toEqual([200, []]);
    expect(await res.json()).not.toHaveProperty('session');
  });

  it('an address that Apple proved in the old form gets the session, Hide My Email too; the same request moved to another address does not', async () => {
    const { provenByApple, withJoiner } = await import('@/lib/join-flow/joiner');
    const relay = 'x1y2@privaterelay.appleid.com';
    tables.athletes[0].email = relay;
    request().intake = withJoiner({ heardFrom: 'friend' }, provenByApple('typed@example.test'));
    expect(await (await ask({ id: ID, secret: SECRET })).json()).not.toHaveProperty('session');
    request().intake = withJoiner({ heardFrom: 'friend' }, provenByApple(relay));
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
  });

  it('an ordinary new member, exactly as before: the same answer and the same writes, on the first poll', async () => {
    tables.coaches = [{ id: 'c1', email: 'coach@example.test' }];
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'approved', createdAt: '2026-11-21T07:41:00Z', notify: null, approvers: [], approvedBy: undefined, session: MINTED.body });
    expect(mint).toHaveBeenCalledTimes(1);
    expect(mint.mock.calls[0][1]).toMatchObject({ id: 'a1', email: 'runner@example.test', status: 'invited' });
    expect(updates.map((u) => [u.table, Object.keys(u.patch)])).toEqual([['signup_requests', ['status_grant_used_at']], ['athletes', ['last_seen_at']]]);
  });
});

describe('asked again between the claim and the session', () => {
  const athlete = () => tables.athletes[0];
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it.each<[string, () => void]>([
    ['a staff role was given', () => { athlete().role = 'coach'; }],
    ['the approver mark was given', () => { athlete().is_approver = true; }],
    ['the address joined the coaches table', () => { tables.coaches = [{ id: 'c1', email: 'runner@example.test' }]; }],
    ['the address was changed', () => { athlete().email = 'other@example.test'; }],
    ['the row was deleted', () => { tables.athletes = []; }],
  ])('%s: approved without a session, and the claimed grant stays used, so they sign in by code', async (_n, change) => {
    onClaim = change;
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('approved');
    expect(body).not.toHaveProperty('session');
    // Not given back: the next poll gets no session either, also when the change is undone. The way in is the mailed code.
    expect(request().status_grant_used_at).toEqual(expect.any(String));
    onClaim = () => {};
    tables.coaches = [];
    tables.athletes = [{ id: 'a1', email: 'runner@example.test', name: 'Noa Barak', group_id: null, status: 'invited', approved: true, created_at: '2026-11-21T08:00:01Z' }];
    expect(await (await ask({ id: ID, secret: SECRET })).json()).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
  });

  it.each([
    ['the rights', (t: string, c: string) => t === 'athletes' && c.includes('is_approver')],
    ['the address', (t: string, c: string) => t === 'athletes' && c === 'email'],
  ])('%s cannot be read then: 503, and the grant is given back for the next poll', async (_n, fails) => {
    onClaim = () => { broken = fails; };
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'failed', code: 'unavailable' });
    expect(mint).not.toHaveBeenCalled();
    expect(request().status_grant_used_at).toBeNull();
    onClaim = () => {};
    broken = () => false;
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
  });
});

it('rights that cannot be read are reported once, with no address, secret or stored value', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const real = await import('@/lib/auth/row-powers');
  // What a damaged settings value throws: the parser quotes the value.
  const spy = vi.spyOn(real, 'rowGivesMore').mockRejectedValueOnce(new SyntaxError(`Unexpected token 'r', "runner@example.test ${SECRET}" is not valid JSON`));
  expect((await ask({ id: ID, secret: SECRET })).status).toBe(503);
  spy.mockRestore();
  expect(reported).toHaveBeenCalledTimes(1);
  const [route, err, extra, status] = reported.mock.calls[0] as [string, Error, Row, number];
  expect([route, status]).toEqual(['public/signup/status', 503]);
  expect(err.message).toBe('rights not read: SyntaxError');
  expect(extra).toEqual({ athleteId: 'a1' });
  const said = JSON.stringify([err.message, err.stack, String(err.cause), logged.mock.calls.map((c) => c.map(String))]);
  for (const secret of ['runner@example.test', SECRET]) expect(said).not.toContain(secret);
});

it.each<[string, Row]>([
  ['on the club managers list', { key: 'club_managers', value: JSON.stringify(['a1']) }],
  ['with a Content level', { key: 'access_grants', value: JSON.stringify({ a1: { content: { messages: 1 } } }) }],
])('a new row put %s before its first poll gets no session; an ordinary new member still does', async (_n, setting) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  tables.app_settings = [setting];
  const res = await ask({ id: ID, secret: SECRET });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.status).toBe('approved');
  expect(body).not.toHaveProperty('session');
  expect(mint).not.toHaveBeenCalled();
  expect(request().status_grant_used_at ?? null).toBeNull();
  // The same settings about somebody else: this one is an ordinary new member.
  tables.app_settings = [{ ...setting, value: String(setting.value).replace('a1', 'a2') }];
  expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
});

describe('giving the grant back', () => {
  const OTHER_STAMP = '2026-11-21T08:04:59.000Z';
  const unreadable = (t: string, c: string) => t === 'athletes' && c === 'email';
  let logged: { mock: { calls: unknown[][] } };
  beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  const lines = () => JSON.stringify(logged.mock.calls.filter((c) => String(c[0]).includes('not given back')));

  // Each of the two places, and what happens there first.
  const PLACES: Array<[string, (also: () => void) => void, number]> = [
    ['after an unreadable second check', (also) => { onClaim = () => { broken = unreadable; also(); }; }, 503],
    ['after a session that was not made', (also) => { mint.mockImplementationOnce(async () => { also(); return { ok: false, error: 'link' }; }); }, 200],
  ];

  it.each(PLACES)('%s: never undoes a stamp this request did not write', async (_n, arrange, status) => {
    arrange(() => { request().status_grant_used_at = OTHER_STAMP; });
    expect((await ask({ id: ID, secret: SECRET })).status).toBe(status);
    expect(request().status_grant_used_at).toBe(OTHER_STAMP);
  });

  it.each(PLACES)('%s: when that fails, the same answer, the grant stays used, and only the code is logged', async (_n, arrange, status) => {
    arrange(() => { giveBackFails = true; });
    const res = await ask({ id: ID, secret: SECRET });
    expect(res.status).toBe(status);
    expect(await res.json()).not.toHaveProperty('session');
    expect(request().status_grant_used_at).toEqual(expect.any(String));
    expect(lines()).toBe(JSON.stringify([['[signup/status] grant not given back:', '57014']]));
  });
});

it.each<[string, () => void]>([
  ['a staff right on the row', () => { tables.athletes[0].is_approver = true; }],
  ['a request with no proof of its address', () => { request().intake = { goal: '10k' }; }],
  ['a request with no answers at all', () => { request().intake = null; }],
  ['an address the new form did not prove', () => { request().intake = { joiner: { birthDate: null, guardianPhone: null, proven: 'another address' } }; }],
])('%s is found before the claim: no session, and nothing is claimed', async (_n, give) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  give();
  const body = await (await ask({ id: ID, secret: SECRET })).json();
  expect(body.status).toBe('approved');
  expect(body).not.toHaveProperty('session');
  expect(updates).toEqual([]);
});

describe('join_account_first', () => {
  const on = () => { switches.rows = ['join_account_first', 'native_join_flow', 'signup_rejection_mail'].map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })); };
  const asked = async () => { const r = await ask({ id: ID, secret: SECRET }); return { status: r.status, body: await r.json() }; };
  beforeEach(() => { vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });
  const PLACES: Array<[string, () => void]> = [['off', () => {}], ['on', on], ['not read', () => { switches.failed = true; }]];
  it.each(PLACES)('%s: a request that proved no address gets `approved` alone, and nothing is claimed', async (_n, set) => {
    request().intake = { goal: '10k' }; set();
    const got = await asked();
    expect(got).toMatchObject({ status: 200, body: { status: 'approved' } });
    expect(got.body).not.toHaveProperty('session');
    expect(updates).toEqual([]);
  });
  it.each(PLACES)('%s: a proven address gets its session', async (_n, set) => {
    set();
    expect((await asked()).body).toHaveProperty('session');
  });
});

describe('what a failed check of the rights says in the report', () => {
  const said = () => (reported.mock.calls[0] as [string, Error])[1].message;
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it.each<[string, () => void, string]>([
    ['the member row', () => { broken = (t, c) => t === 'athletes' && c.includes('is_approver'); }, 'rights not read: Error 57014'],
    ['the coaches table', () => { broken = (t) => t === 'coaches'; }, 'rights not read: Error 57014'],
    ['a setting that is not JSON', () => { tables.app_settings = [{ key: 'access_grants', value: '{runner@example.test' }]; }, 'rights not read: Error bad_json'],
    ['a setting of another shape', () => { tables.app_settings = [{ key: 'club_managers', value: '{"runner@example.test":1}' }]; }, 'rights not read: Error bad_shape'],
  ])('%s', async (_n, arrange, message) => {
    arrange();
    expect((await ask({ id: ID, secret: SECRET })).status).toBe(503);
    expect(said()).toBe(message);
  });

  it('the thrown error itself never quotes a damaged setting', async () => {
    const { storedJson } = await import('@/lib/access/stored-json');
    tables.app_settings = [{ key: 'access_grants', value: '{runner@example.test' }];
    const err = await storedJson({ from: query } as never, 'access_grants', (v): v is object => !!v).catch((e: unknown) => e as Error);
    expect(err).toMatchObject({ code: 'bad_json', message: 'app_settings access_grants: not JSON' });
    expect(String((err as Error).stack) + String((err as Error).cause)).not.toContain('runner@example.test');
  });
});
