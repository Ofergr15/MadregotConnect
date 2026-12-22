// Revoking Sign in with Apple when an account is deleted (App Store 5.1.1(v), lib/auth/apple-tokens).
// The real library against an in-memory DB; a stub plays Apple's /auth/token and /auth/revoke. The
// signing key is generated here. FIXTURE only, nothing leaves the test.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSign, generateKeyPairSync, verify } from 'crypto';
import { readFileSync } from 'fs';
import { createMemoryDb } from './helpers/memory-db';

const BUNDLE = 'app.example.ios';
const SUB = '000123.abc.0456';
const ME = '11111111-1111-4111-8111-111111111111';
const NONCE = 'raw-nonce-0123456789abcdef';
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, string>), kid: 'k1', alg: 'RS256' };

const ATHLETES = ['id', 'name', 'email', 'avatar_url', 'role', 'is_super_user', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'phone', 'status', 'removed_at',
  'approved', 'group_id', 'is_academy', 'apple_sub'];
const SCHEMA: Record<string, string[]> = {
  athletes: ATHLETES,
  signup_requests: ['id', 'athlete_id', 'email', 'status', 'apple_sub', 'created_at'],
  athlete_merge_log: ['id'],
  apple_auth_tokens: ['sub_hash', 'client_id', 'token_enc', 'state', 'next_attempt_at', 'revoke_requested_at', 'attempts', 'last_error', 'created_at', 'updated_at'],
  account_deletion_requests: ['id', 'athlete_id', 'reason', 'status', 'created_at', 'handled_at', 'handled_by'],
  push_subscriptions: ['id', 'athlete_id'],
};
let db = createMemoryDb({ schema: SCHEMA, unique: { apple_auth_tokens: [['sub_hash']], athletes: [['apple_sub']] } });

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => true,
  enablementRows: async () => [{ feature: 'apple_signin', scope_type: 'club', scope_id: '*', enabled: true }],
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, email: 'dana@example.test', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] } }),
}));
vi.mock('@/lib/auth-session', () => ({ invalidateToken: () => {} }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({}) }));
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: async (_d: unknown, m: { id: string }) => ({ ok: true, body: { ok: true, athleteId: m.id } }) }));

// after(): collected, so a test can look at the response before Apple is called.
let later: Array<() => Promise<unknown>> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => Promise<unknown>) => { later.push(fn); } }));
const flush = async () => { const jobs = later; later = []; for (const j of jobs) await j(); };

type Reply = { status: number; body?: unknown } | 'down';
let tokenReply: () => Reply;
let revokeReply: () => Reply;
let calls: Array<{ url: string; form: URLSearchParams }> = [];
const idToken = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`;
vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
  if (String(url).endsWith('/auth/keys')) return new Response(JSON.stringify({ keys: [jwk] }));
  calls.push({ url: String(url), form: new URLSearchParams(init?.body) });
  const r = String(url).endsWith('/auth/token') ? tokenReply() : revokeReply();
  if (r === 'down') throw new Error('ECONNREFUSED');
  return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
});

const T = await import('@/lib/auth/apple-tokens');
const { sha256Hex } = await import('@/lib/auth/apple-identity');
const { softRemove, purgeAthlete } = await import('@/lib/admin/purge-athlete');
const { carryAppleSubToAthlete } = await import('@/lib/auth/apple-signup');
const { decrypt, encrypt } = await import('@/lib/encryption');
const { POST: appleRoute } = await import('@/app/api/auth/apple/route');
const { POST: deleteRoute } = await import('@/app/api/account/delete/route');

const configure = (on: boolean) => {
  vi.stubEnv('APPLE_BUNDLE_ID', BUNDLE);
  vi.stubEnv('ENCRYPTION_KEY', 'a'.repeat(64));
  vi.stubEnv('APPLE_TEAM_ID', on ? 'TEAM123456' : '');
  vi.stubEnv('APPLE_SIGNIN_KEY_ID', on ? 'KEY1234567' : '');
  vi.stubEnv('APPLE_SIGNIN_PRIVATE_KEY', on ? pem : '');
};
const c = () => db.client as never;
const tokens = () => db.tables.apple_auth_tokens;
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
const revokes = () => calls.filter((x) => x.url === T.APPLE_REVOKE_URL);
const remember = (over: object = {}) => T.rememberAppleAuthorization(c(), { sub: SUB, clientId: BUNDLE, code: 'code-1', from: 'account', ...over });
const makeDue = (extra: object = {}) => Object.assign(tokens()[0], { next_attempt_at: '2020-01-01T00:00:00.000Z' }, extra);

/** Make the next `times` calls of one kind on one table fail, the way PostgREST reports it. */
function failing(table: string, op: 'select' | 'update' | 'upsert', times = Infinity, onlyIf: (arg: any) => boolean = () => true) {
  const from = db.client.from.bind(db.client);
  let left = times;
  (db.client as any).from = (t: string) => {
    const q = from(t) as any;
    if (t !== table) return q;
    const real = q[op].bind(q);
    q[op] = (arg: any, o: any) => {
      const built = real(arg, o);
      if (left <= 0 || !onlyIf(arg)) return built;
      left--;
      const dead: any = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: any) => Promise.resolve({ data: null, error: { code: '57014', message: 'db timeout' } }).then(ok) : () => dead) });
      return dead;
    };
    return q;
  };
}

let ip = 0;
function identityToken(sub = SUB) {
  const now = Math.floor(Date.now() / 1000);
  const p = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${p({ alg: 'RS256', kid: 'k1' })}.${p({ iss: 'https://appleid.apple.com', aud: BUNDLE, exp: now + 600, iat: now, sub, nonce: sha256Hex(NONCE) })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(rsa.privateKey).toString('base64url')}`;
}
const apple = async (over: object = {}) => {
  const res = await appleRoute(new Request('http://x', { method: 'POST', headers: { 'x-forwarded-for': `10.7.0.${++ip}` }, body: JSON.stringify({ identityToken: identityToken(), nonce: NONCE, authorizationCode: 'code-1', ...over }) }));
  return { status: res.status, body: await res.json() };
};
const del = async () => {
  const res = await deleteRoute(new Request('http://x', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE' }), headers: { authorization: 'Bearer j' } }));
  return { status: res.status, body: await res.json() };
};

function wire(schema = SCHEMA) {
  db = createMemoryDb({ schema, unique: { apple_auth_tokens: [['sub_hash']], athletes: [['apple_sub']] } });
  const client = db.client as unknown as Record<string, unknown>;
  // anonymise_athlete as in 193, i.e. BEFORE migration 460 taught it about Apple: the TypeScript side must be enough.
  client.rpc = async (_fn: string, a: { target: string }) => { Object.assign(db.tables.athletes.find((r) => r.id === a.target)!, { name: 'חבר/ה לשעבר', strava_auth: null, garmin_auth: null, email: `deleted+${a.target}@invalid` }); return { error: null }; };
  client.auth = { admin: { listUsers: async () => ({ data: { users: [] }, error: null }), deleteUser: async () => ({ error: null }) } };
  client.storage = { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ error: null }) }) };
  db.tables.athletes.push({ id: ME, name: 'Dana', email: 'dana@example.test', role: 'runner', is_super_user: false, status: 'active', approved: true, apple_sub: SUB });
}

beforeEach(() => {
  configure(true);
  wire();
  later = []; calls = [];
  tokenReply = () => ({ status: 200, body: { access_token: 'at', refresh_token: 'rt-1', id_token: idToken(SUB) } });
  revokeReply = () => ({ status: 200 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('configuration', () => {
  it('needs all four values and a P-256 key; accepts the .p8 as is, with \\n, or base64', () => {
    const env = { APPLE_BUNDLE_ID: BUNDLE, APPLE_TEAM_ID: 't', APPLE_SIGNIN_KEY_ID: 'k', APPLE_SIGNIN_PRIVATE_KEY: pem };
    expect(T.appleTokenConfig(env)).not.toBeNull();
    expect(T.appleTokenConfig({ ...env, APPLE_SIGNIN_PRIVATE_KEY: pem.replace(/\n/g, '\\n') })).not.toBeNull();
    expect(T.appleTokenConfig({ ...env, APPLE_SIGNIN_PRIVATE_KEY: Buffer.from(pem).toString('base64') })).not.toBeNull();
    for (const k of Object.keys(env)) expect(T.appleTokenConfig({ ...env, [k]: '' })).toBeNull();
    expect(T.appleTokenConfig({ ...env, APPLE_SIGNIN_PRIVATE_KEY: 'junk' })).toBeNull();
    expect(T.appleTokenConfig({ ...env, APPLE_SIGNIN_PRIVATE_KEY: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string })).toBeNull();
  });

  it('signs the client secret the way Apple documents it', () => {
    const jwt = T.appleClientSecret(T.appleTokenConfig()!, BUNDLE, 1_000_000_000_000);
    const [h, p, s] = jwt.split('.');
    const read = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString());
    expect(read(h)).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(read(p)).toEqual({ iss: 'TEAM123456', iat: 1_000_000_000, exp: 1_000_000_300, aud: 'https://appleid.apple.com', sub: BUNDLE });
    expect(verify('sha256', Buffer.from(`${h}.${p}`), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))).toBe(true);
  });

  it('not configured: no Apple call, no token query, sign-in and deletion as before, the Apple ID still freed', async () => {
    configure(false);
    expect((await apple()).status).toBe(200);
    await flush();
    expect(db.log.some((l) => l.table === 'apple_auth_tokens')).toBe(false);
    const r = await del();
    await flush();
    expect(r).toMatchObject({ status: 200, body: { deleted: true, appleManualRevoke: true } });
    expect(me().apple_sub).toBeNull();
    expect(calls).toEqual([]);
    expect(await T.processAppleRevocations(c())).toEqual({ revoked: 0, retry: 0, gaveUp: 0 });
  });
});

describe('the code exchange', () => {
  it('sign-in: answers first, then stores the refresh token encrypted under a hash of the Apple ID', async () => {
    const r = await apple();
    expect(r).toEqual({ status: 200, body: { ok: true, athleteId: ME } });
    expect(calls).toEqual([]);
    await flush();
    expect(Object.fromEntries(calls[0].form)).toMatchObject({ client_id: BUNDLE, code: 'code-1', grant_type: 'authorization_code' });
    expect(tokens()).toHaveLength(1);
    expect(tokens()[0]).toMatchObject({ sub_hash: sha256Hex(SUB), state: 'live', client_id: BUNDLE });
    expect(JSON.stringify(tokens())).not.toMatch(/rt-1|000123/);
    expect(decrypt(tokens()[0].token_enc)).toEqual({ refresh_token: 'rt-1', sub: SUB });
  });

  it('an app that sends no code signs in exactly as today', async () => {
    expect((await apple({ authorizationCode: undefined })).status).toBe(200);
    await flush();
    expect(calls).toEqual([]);
    expect(tokens()).toEqual([]);
  });

  it('link stores before it answers, also when this Apple ID was already linked (the pre-deletion path)', async () => {
    expect(await apple({ action: 'link' })).toEqual({ status: 200, body: { ok: true, linked: true } });
    expect(tokens()[0].state).toBe('live');
  });

  it.each([
    ['invalid_grant (code used or older than 5 minutes)', { status: 400, body: { error: 'invalid_grant' } }, 1],
    ['invalid_client (wrong key)', { status: 400, body: { error: 'invalid_client' } }, 1],
    ['Apple down', 'down' as const, 2],
    ['Apple 503', { status: 503 }, 2],
    ['a code of another Apple ID', { status: 200, body: { refresh_token: 'theirs', id_token: idToken('someone-else') } }, 1],
    ['no refresh token in the answer', { status: 200, body: { id_token: idToken(SUB) } }, 1],
  ])('%s: signed in anyway, and a token stored earlier is kept', async (_n, reply, asks) => {
    await remember();
    calls = [];
    tokenReply = () => reply;
    expect((await apple({ authorizationCode: 'code-2' })).status).toBe(200);
    await flush();
    expect(calls).toHaveLength(asks);
    expect(decrypt(tokens()[0].token_enc)).toEqual({ refresh_token: 'rt-1', sub: SUB });
  });

  it('a junk code is not sent to Apple', async () => {
    for (const code of [123, {}, '', 'x'.repeat(5000)]) expect(await remember({ code })).toBe('nothing');
    expect(calls).toEqual([]);
  });

  it('migration 460 not applied: Apple is not even asked for a token', async () => {
    const { apple_auth_tokens: _drop, ...rest } = SCHEMA;
    wire(rest);
    expect(await remember()).toBe('not-migrated');
    expect(calls).toEqual([]);
    expect(await del()).toMatchObject({ status: 200, body: { deleted: true, appleManualRevoke: true } });
    expect(me().apple_sub).toBeNull();
  });

  it('a broken ENCRYPTION_KEY stores nothing in clear and does not throw', async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'short');
    expect(await remember()).toBe('failed');
    expect(tokens()).toEqual([]);
  });
});

describe('people with no account yet', () => {
  beforeEach(() => { me().apple_sub = null; me().email = 'x@example.test'; });

  it('not-linked → held; approval makes it live', async () => {
    expect((await apple()).body).toEqual({ error: 'not-linked' });
    await flush();
    expect(tokens()[0].state).toBe('held');
    // The join form: the code was already used, so only the hold is extended.
    tokenReply = () => ({ status: 400, body: { error: 'invalid_grant' } });
    expect(await remember({ from: 'signup' })).toBe('held');
    expect(Date.parse(tokens()[0].next_attempt_at)).toBeGreaterThan(Date.now() + 80 * 86_400_000);
    // Tapping the button again while waiting does not shorten it.
    tokenReply = () => ({ status: 200, body: { refresh_token: 'rt-2', id_token: idToken(SUB) } });
    expect(await remember({ from: 'signin' })).toBe('held');
    expect(Date.parse(tokens()[0].next_attempt_at)).toBeGreaterThan(Date.now() + 80 * 86_400_000);

    db.tables.signup_requests.push({ id: 'r1', email: 'new@example.test', apple_sub: SUB });
    expect(await carryAppleSubToAthlete(c(), 'r1', ME)).toBe('linked');
    expect(tokens()[0]).toMatchObject({ state: 'live', next_attempt_at: null });
  });

  it('never joined → revoked when the hold ends, not before', async () => {
    await remember({ from: 'signin' });
    expect((await T.processAppleRevocations(c())).revoked).toBe(0);
    makeDue();
    expect((await T.processAppleRevocations(c())).revoked).toBe(1);
    expect(tokens()).toEqual([]);
  });
});

describe('deleting the account', () => {
  beforeEach(async () => { await remember(); calls = []; db.tables.signup_requests.push({ id: 'r1', athlete_id: ME, status: 'approved', apple_sub: SUB }); });

  it('answers first, then revokes; the token row goes and the Apple ID is free', async () => {
    const r = await del();
    expect(r).toEqual({ status: 200, body: { deleted: true, stravaDeauthorized: null, signedOut: true } });
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('revoke');
    await flush();
    expect(Object.fromEntries(revokes()[0].form)).toMatchObject({ client_id: BUNDLE, token: 'rt-1', token_type_hint: 'refresh_token' });
    expect(tokens()).toEqual([]);
    expect(me().apple_sub).toBeNull();
    expect(db.tables.signup_requests[0].apple_sub).toBeNull();
    expect((await apple()).body).toEqual({ error: 'not-linked' }); // was 'account-closed' for ever
  });

  it('Apple down: deleted anyway, retried with a growing wait, done when Apple is back', async () => {
    revokeReply = () => 'down';
    expect((await del()).status).toBe(200);
    await flush();
    expect(tokens()[0]).toMatchObject({ state: 'revoke', attempts: 1, last_error: 'unreachable' });
    expect((await T.processAppleRevocations(c())).retry).toBe(0); // not due yet
    makeDue();
    revokeReply = () => ({ status: 503 });
    expect((await T.processAppleRevocations(c())).retry).toBe(1);
    expect(tokens()[0]).toMatchObject({ attempts: 2, last_error: 'http_503' });
    makeDue();
    revokeReply = () => ({ status: 200 });
    expect((await T.processAppleRevocations(c())).revoked).toBe(1);
    expect(tokens()).toEqual([]);
    expect([1, 2, 3, 20].map(T.revokeBackoffMs)).toEqual([300_000, 600_000, 1_200_000, 86_400_000]);
  });

  it('already revoked: Apple says 200, or invalid_grant for a dead token; both finish the job', async () => {
    revokeReply = () => ({ status: 400, body: { error: 'invalid_grant' } });
    await del(); await flush();
    expect(tokens()).toEqual([]);
  });

  it('a wrong key keeps the request and stops the run instead of hammering Apple', async () => {
    tokens().push({ ...tokens()[0], sub_hash: 'second', token_enc: encrypt({ refresh_token: 'rt-9', sub: 'other-sub' }), state: 'revoke', next_attempt_at: '2020-01-01T00:00:00.000Z' });
    revokeReply = () => ({ status: 400, body: { error: 'invalid_client' } });
    await del(); await flush();
    expect(revokes()).toHaveLength(1);
    expect(tokens()).toHaveLength(2);
  });

  it('config removed after the token was stored: queued, and sent once it is back', async () => {
    configure(false);
    expect((await del()).body).not.toHaveProperty('appleManualRevoke');
    await flush();
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('revoke');
    configure(true);
    expect((await T.processAppleRevocations(c())).revoked).toBe(1);
  });

  it('still failing after 30 days: the token is dropped, loudly', async () => {
    revokeReply = () => 'down';
    await del();
    later = [];
    makeDue({ revoke_requested_at: '2020-01-01T00:00:00.000Z' });
    expect((await T.processAppleRevocations(c())).retry).toBe(1); // the first real try is never the last
    makeDue({ attempts: 9 });
    expect((await T.processAppleRevocations(c())).gaveUp).toBe(1);
    expect(tokens()).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('gave up'), 'unreachable');
  });

  it('a token that cannot be decrypted is retried, not sent', async () => {
    tokens()[0].token_enc = 'AAAA';
    await del(); await flush();
    expect(calls).toEqual([]);
    expect(tokens()[0].last_error).toBe('undecryptable');
  });

  it('double deletion: one revocation; the second answer is alreadyDeleted', async () => {
    await del(); await flush();
    const again = await del(); await flush();
    expect(again).toEqual({ status: 200, body: { deleted: true, alreadyDeleted: true, stravaDeauthorized: null, signedOut: true } });
    expect(revokes()).toHaveLength(1);
  });

  it('two runs at once revoke once', async () => {
    await del(); later = [];
    const both = await Promise.all([T.processAppleRevocations(c()), T.processAppleRevocations(c())]);
    expect(both[0].revoked + both[1].revoked).toBe(1);
    expect(revokes()).toHaveLength(1);
  });

  it('back before the retry: the new account keeps its Apple sign-in', async () => {
    revokeReply = () => 'down';
    await del(); await flush();
    makeDue();
    db.tables.athletes.push({ id: 'new', email: 'dana@example.test', status: 'active', approved: true, apple_sub: SUB });
    expect(await remember({ code: undefined })).toBe('live');
    calls = [];
    expect(await T.processAppleRevocations(c())).toEqual({ revoked: 0, retry: 0, gaveUp: 0 });
    expect(calls).toEqual([]);
  });

  it('deleted while the sign-in exchange was still running: that late token is revoked too', async () => {
    tokens().length = 0;
    await apple();                                   // the exchange is waiting in after()
    const exchange = later; later = [];
    await del(); await flush();
    for (const j of exchange) await j();
    expect(tokens()[0].state).toBe('revoke');
    expect((await T.processAppleRevocations(c())).revoked).toBe(1);
  });

  it('the queue write fails: the deletion still succeeds and the Apple ID is still freed', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as unknown as { from: unknown }).from = (t: string) => {
      if (t === 'apple_auth_tokens') throw new Error('db down');
      return from(t);
    };
    expect((await del()).status).toBe(200);
    expect(me().apple_sub).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('NOT queued'), 'db down');
  });
});

describe('an admin', () => {
  beforeEach(async () => { await remember(); calls = []; });

  it('remove is reversible: nothing revoked or erased, no sign-in meanwhile, Apple works after the restore', async () => {
    await softRemove(c(), ME); await flush();
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('live');
    expect(me().apple_sub).toBe(SUB);
    expect((await apple()).body).toEqual({ error: 'account-closed' });
    me().status = 'active';
    expect((await apple()).status).toBe(200);
  });

  it('full delete revokes, also after an earlier remove', async () => {
    await softRemove(c(), ME);
    const r = await purgeAthlete(c(), { id: ME, email: 'dana@example.test', strava_athlete_id: null });
    expect(r.ok).toBe(true);
    await flush();
    expect(revokes()).toHaveLength(1);
    expect(tokens()).toEqual([]);
  });

  it('a delete that matched no row (wrong coach filter) leaves the living member alone', async () => {
    await T.releaseDeletedAppleAccount(c(), SUB); await flush();
    expect(tokens()[0].state).toBe('live');
    expect(me().apple_sub).toBe(SUB);
    expect(calls).toEqual([]);
  });

  it('a full delete that fails revokes nothing', async () => {
    const from = db.client.from.bind(db.client);
    (db.client as unknown as { from: unknown }).from = (t: string) => {
      const q = from(t);
      if (t === 'athletes') q.delete = () => ({ eq: async () => ({ error: { code: '23503', message: 'fk' } }) }) as never;
      return q;
    };
    expect((await purgeAthlete(c(), { id: ME, email: null, strava_athlete_id: null })).ok).toBe(false);
    await flush();
    expect(tokens()[0].state).toBe('live');
    expect(me().apple_sub).toBe(SUB);
  });
});

describe('revoke only on proof (review B3)', () => {
  const request = (over: object = {}) => db.tables.signup_requests.push({ id: 'r1', email: 'new@example.test', status: 'approved', apple_sub: SUB, ...over });
  const day90 = () => makeDue();

  it('an approved member whose held → live write failed survives day 90', async () => {
    me().apple_sub = null; request();
    await remember({ from: 'signup' });
    failing('apple_auth_tokens', 'update', 1);
    expect(await carryAppleSubToAthlete(c(), 'r1', ME)).toBe('linked');
    expect(tokens()[0].state).toBe('held');
    day90(); calls = [];
    expect(await T.processAppleRevocations(c())).toEqual({ revoked: 0, retry: 0, gaveUp: 0 });
    expect(calls).toEqual([]);
    expect(tokens()[0]).toMatchObject({ state: 'live', next_attempt_at: null });
  });

  it('so does one whose token was stored just after the approval', async () => {
    me().apple_sub = null;
    const from = db.client.from.bind(db.client);
    (db.client as any).from = (t: string) => { // the approval lands between the holder read and the write
      const q = from(t) as any;
      if (t === 'apple_auth_tokens') { const up = q.upsert.bind(q); q.upsert = (...a: unknown[]) => { me().apple_sub = SUB; return up(...a); }; }
      return q;
    };
    expect(await remember({ from: 'signup' })).toBe('held');
    day90(); calls = [];
    await T.processAppleRevocations(c());
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('live');
  });

  it.each(['held', 'revoke'])('a %s row is left alone while the holder cannot be read, and done when it can', async (state) => {
    await remember();
    me().apple_sub = null;
    makeDue({ state });
    calls = [];
    failing('athletes', 'select', 2);
    expect((await T.processAppleRevocations(c())).retry).toBe(1);
    expect(calls).toEqual([]);
    expect(tokens()[0]).toMatchObject({ state, last_error: 'holder_unknown' });
    makeDue();
    expect((await T.processAppleRevocations(c())).revoked).toBe(1);
  });

  it('a queued revocation is dropped when the person has an account again, even if nobody told the queue', async () => {
    await remember();
    makeDue({ state: 'revoke', revoke_requested_at: '2026-01-01T00:00:00.000Z' });
    calls = [];
    await T.processAppleRevocations(c());
    expect(calls).toEqual([]);
    expect(tokens()[0]).toMatchObject({ state: 'live', revoke_requested_at: null });
  });

  it('a request still waiting on day 90 keeps its token', async () => {
    me().apple_sub = null; request({ status: 'pending' });
    await remember({ from: 'signup' });
    day90(); calls = [];
    await T.processAppleRevocations(c());
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('held');
    expect(Date.parse(tokens()[0].next_attempt_at)).toBeGreaterThan(Date.now() + 80 * 86_400_000);
  });
});

describe('a deleted+ address is not proof (review, second round)', () => {
  // Self-deleted, came back through Strava (the old row is adopted, the address stays), was made active
  // again and linked Apple. Alive, whatever the address says.
  const back = () => Object.assign(me(), { email: `deleted+${ME}@invalid`, name: 'Dana Strava', strava_auth: 'enc', status: 'active' });

  it.each(['held', 'revoke'])('a due %s row of such a person goes live, and their Apple ID is not erased', async (state) => {
    await remember(); back(); makeDue({ state }); calls = [];
    expect(await T.processAppleRevocations(c())).toEqual({ revoked: 0, retry: 0, gaveUp: 0 });
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('live');
    expect(me().apple_sub).toBe(SUB);
  });

  it.each([['active', { status: 'active' }], ['a Strava token', { strava_auth: 'x' }], ['a Garmin token', { garmin_auth: 'x' }], ['a real name', { name: 'Dana' }]])('one missing proof is enough: %s', async (_n, over) => {
    await remember();
    Object.assign(me(), { email: `deleted+${ME}@invalid`, name: 'חבר/ה לשעבר', status: 'removed', strava_auth: null, garmin_auth: null });
    expect(await T.appleHolder(c(), SUB)).toBe('nobody');
    Object.assign(me(), over);
    expect(await T.appleHolder(c(), SUB)).toBe('account');
  });

  it('their approved request counts as in use too', async () => {
    await remember(); back(); me().apple_sub = null;
    db.tables.signup_requests.push({ id: 'r', status: 'approved', athlete_id: ME, apple_sub: SUB });
    expect(await T.appleHolder(c(), SUB)).toBe('request');
  });

  it('the member deleting themselves now is still revoked at once, before their status is written', async () => {
    await remember(); calls = [];
    expect((await del()).status).toBe(200);
    await flush();
    expect(revokes()).toHaveLength(1);
    expect(me().apple_sub).toBeNull();
  });
});

describe('deletion never pays for Apple (review B1, S1, S2, S3, S6)', () => {
  it('S1: a second request waiting under the same Apple ID keeps it, and its token is held, not revoked', async () => {
    await remember(); calls = [];
    db.tables.signup_requests.push({ id: 'old', status: 'approved', apple_sub: SUB }, { id: 'new', status: 'pending', email: 'n@example.test', apple_sub: SUB });
    expect((await del()).status).toBe(200);
    await flush();
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('held');
    expect(db.tables.signup_requests.map((r) => r.apple_sub)).toEqual([null, SUB]);
    db.tables.athletes.push({ id: 'again', email: 'n@example.test', status: 'active', approved: true, apple_sub: null });
    expect(await carryAppleSubToAthlete(c(), 'new', 'again')).toBe('linked');
    expect(tokens()[0].state).toBe('live');
  });

  it('S1: approved first, old account deleted second: the living member is not revoked, now or on day 90', async () => {
    await remember(); calls = [];
    const B = '33333333-3333-4333-8333-333333333333';
    db.tables.athletes.push({ id: B, email: 'b@example.test', status: 'active', approved: true, apple_sub: null });
    db.tables.signup_requests.push({ id: 'new', status: 'approved', email: 'b@example.test', athlete_id: B, apple_sub: SUB }, { id: 'old', status: 'approved', athlete_id: ME, apple_sub: SUB });
    await del(); await flush();
    expect(me().apple_sub).toBeNull();
    expect(db.tables.signup_requests.map((r) => r.apple_sub)).toEqual([SUB, null]);
    expect(tokens()[0].state).toBe('held');
    makeDue(); await T.processAppleRevocations(c());
    expect(calls).toEqual([]);
    expect(tokens()[0].state).toBe('held');
    // B goes too: now it is nobody's.
    db.tables.athletes = db.tables.athletes.filter((a) => a.id !== B);
    makeDue();
    expect((await T.processAppleRevocations(c())).revoked).toBe(1);
  });

  it('S1 holds with no configuration at all', async () => {
    configure(false);
    db.tables.signup_requests.push({ id: 'new', status: 'pending', apple_sub: SUB });
    await del();
    expect(me().apple_sub).toBeNull();
    expect(db.tables.signup_requests[0].apple_sub).toBe(SUB);
  });

  it('S2: erasing apple_sub is tried twice, and a failure is logged, never a 500', async () => {
    failing('athletes', 'update', 1, (p) => 'apple_sub' in p);
    expect((await del()).status).toBe(200);
    expect(me().apple_sub).toBeNull();

    wire(); await remember();
    failing('athletes', 'update', 2, (p) => 'apple_sub' in p);
    expect((await del()).status).toBe(200);
    expect(me().apple_sub).toBe(SUB);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('NOT erased from athletes'), 'db timeout');
    // The anonymised row is not an account: the revocation goes through and clears what was left.
    await flush();
    expect(tokens()).toEqual([]);
    expect(me().apple_sub).toBeNull();
  });

  it('S3: a failed read of the Apple ID is asked again, then logged', async () => {
    failing('athletes', 'select', 1, (cols) => cols === 'apple_sub');
    expect(await T.readAppleSub(c(), ME)).toBe(SUB);
    wire();
    failing('athletes', 'select', 2, (cols) => cols === 'apple_sub');
    expect(await T.readAppleSub(c(), ME)).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('could not read the Apple ID'), 'db timeout');
  });

  it.each([['no request', false], ['a request filed before', true]])('S6: a deletion that failed half-way still says appleManualRevoke on the retry (%s)', async (_n, filed) => {
    if (filed) db.tables.account_deletion_requests.push({ id: 'q', athlete_id: ME, status: 'pending', reason: 'moving away' });
    const storage = (db.client as any).storage;
    (db.client as any).storage = { from: () => ({ list: async () => ({ data: null, error: { message: 'down' } }) }) };
    expect((await del()).status).toBe(500);
    (db.client as any).storage = storage;
    expect(await del()).toMatchObject({ status: 200, body: { deleted: true, alreadyDeleted: true, appleManualRevoke: true } });
    if (filed) expect(db.tables.account_deletion_requests.find((r) => r.id === 'q')!.reason).toMatch(/^moving away/);
    else expect(db.tables.account_deletion_requests).toHaveLength(1);
  });

  it('B1/B2/S7: the pasted SQL cannot fail an anonymise, grants the table, and brings the unique index', () => {
    const sql = readFileSync('supabase/migrations/460_apple_auth_tokens.sql', 'utf8');
    const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION anonymise_athlete'), sql.indexOf('$$ LANGUAGE plpgsql;'));
    expect(fn.match(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/g)).toHaveLength(2);
    expect(fn.indexOf('UPDATE apple_auth_tokens')).toBeLessThan(fn.indexOf('EXCEPTION WHEN OTHERS'));
    expect(sql).toMatch(/GRANT ALL ON TABLE public\.apple_auth_tokens TO service_role;/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS athletes_apple_sub_key/);
    expect(sql).toMatch(/BEGIN;\nSET LOCAL lock_timeout/);
    expect(sql).toMatch(/ROLLBACK, in this order/);
  });
});

describe('the other ways a row goes (review S4)', () => {
  beforeEach(async () => { await remember(); calls = []; vi.spyOn(console, 'info').mockImplementation(() => {}); });

  // A stranger can link their own Apple ID to an unapproved row and be merged into a member by a wrong claim
  // or approval. If the merge carried it, they could open that member's account with Apple for good.
  it.each([null, 'their-own'])('a merge never moves an Apple ID, and touches no token (survivor has %s)', async (own) => {
    const real = '22222222-2222-4222-8222-222222222222';
    db.tables.athletes.push({ id: real, email: 'real@example.test', status: 'active', approved: true, apple_sub: own });
    (db.client as any).rpc = async (_f: string, a: { p_dup: string }) => { db.tables.athletes = db.tables.athletes.filter((r) => r.id !== a.p_dup); return { data: { merged: true }, error: null }; };
    const before = JSON.stringify(tokens());
    db.log.length = 0;
    const { mergeAthleteRows } = await import('@/lib/auth/merge-athletes');
    expect(await mergeAthleteRows(c(), { duplicateId: ME, realId: real, reason: 't' })).toEqual({ merged: true });
    await flush();
    expect(db.log).toEqual([]);
    expect(db.tables.athletes).toMatchObject([{ id: real, apple_sub: own }]);
    expect(JSON.stringify(tokens())).toBe(before);
    expect(calls).toEqual([]);
    expect((await apple()).body).toEqual({ error: 'not-linked' });
  });

  it('test-account cleanup: the deleted test athlete\'s token is revoked, a real member\'s is not', async () => {
    const { cleanupTestAccounts } = await import('@/lib/testing/actions');
    const { TEST_EMAIL_LIST } = await import('@/lib/testing/flows');
    await cleanupTestAccounts(c()); await flush();
    expect(calls).toEqual([]);
    me().email = TEST_EMAIL_LIST[0];
    await cleanupTestAccounts(c()); await flush();
    expect(db.tables.athletes).toEqual([]);
    expect(revokes()).toHaveLength(1);
  });

  it('every file that deletes an athletes row releases the Apple ID', () => {
    for (const f of ['src/app/api/academy/candidates/route.ts', 'src/lib/testing/actions.ts', 'src/app/api/athletes/route.ts', 'src/app/api/admin/users/route.ts', 'src/lib/admin/purge-athlete.ts']) {
      const src = readFileSync(f, 'utf8');
      const read = src.lastIndexOf('readAppleSub('); const release = src.lastIndexOf('releaseDeletedAppleAccount(');
      expect([f, read > 0 && release > read]).toEqual([f, true]);
    }
  });
});

describe('the cron (review S5)', () => {
  it('is the last job of the tick, with 5 s and a guard on a slow tick', () => {
    const src = readFileSync('src/app/api/cron/tick/route.ts', 'utf8');
    const at = src.indexOf('await processAppleRevocations(supabase, { budgetMs: 5_000 })');
    expect(at).toBeGreaterThan(src.indexOf('await runWeekSummaryPushes('));
    expect(at).toBeLessThan(src.indexOf('const durationMs = Date.now() - startedAt'));
    expect(src.slice(at - 200, at)).toContain('< 45_000');
  });

  it('starts nothing when the budget is spent', async () => {
    await remember(); me().apple_sub = null;
    makeDue({ state: 'revoke' }); calls = [];
    await T.processAppleRevocations(c(), { budgetMs: 100 });
    expect(calls).toEqual([]);
    expect(tokens()[0].attempts).toBe(0);
  });
});
