import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, createSign, createHash } from 'crypto';

// Sign in with Apple (POST /api/auth/apple). A locally generated RSA key plays Apple: its public half
// is served as the JWKS (global fetch stub), its private half signs the identity tokens.

const BUNDLE = 'app.madregot.ios';
const KID = 'test-kid-1';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, string>), kty: 'RSA', kid: KID, alg: 'RS256', use: 'sig' };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const RAW_NONCE = 'raw-nonce-0123456789abcdef';
const now = () => Math.floor(Date.now() / 1000);

function token(claims: Record<string, unknown> = {}, opts: { kid?: string; alg?: string; key?: typeof privateKey } = {}) {
  const header = b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? KID });
  const payload = b64({
    iss: 'https://appleid.apple.com', aud: BUNDLE, exp: now() + 600, iat: now(), sub: 'apple-sub-1',
    nonce: sha(RAW_NONCE), email: 'noa@gmail.com', email_verified: 'true', ...claims,
  });
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(opts.key ?? privateKey).toString('base64url')}`;
}

// ── Fake DB: just enough of PostgREST's builder for the athletes reads/writes the route makes.
type Row = Record<string, unknown>;
let athletes: Row[] = [];
let flagOn = true;
let columnMissing = false;
const minted: Row[] = [];
let caller: { athleteId: string | null } | null = null;

function builder() {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let lim = Infinity;
  const b = {
    select: () => b,
    update: (p: Row) => { patch = p; return b; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
    limit: (n: number) => { lim = n; return b; },
    then: (res: (v: unknown) => void) => {
      if (columnMissing) return res({ data: null, error: { code: '42703', message: 'column athletes.apple_sub does not exist' } });
      const hit = athletes.filter((r) => filters.every((f) => f(r))).slice(0, lim);
      if (patch) for (const r of hit) Object.assign(r, patch);
      return res({ data: hit.map((r) => ({ ...r })), error: null });
    },
  };
  return b;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => builder() }) }));
vi.mock('@/lib/features/server', () => ({
  enablementRows: async () => (flagOn ? [{ feature: 'apple_signin', scope_type: 'club', scope_id: '*', enabled: true }] : []),
  readClubEnablementRows: async () => ({ rows: flagOn ? [{ feature: 'apple_signin', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
}));
vi.mock('@/lib/auth/member-session', () => ({
  mintMemberSession: async (_db: unknown, member: Row) => {
    minted.push(member);
    return { ok: true, body: { ok: true, email: member.email, athleteId: member.id, session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' } } };
  },
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller
    ? { denied: null, caller: { athleteId: caller.athleteId } }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: { athleteId: null } },
}));

vi.stubEnv('APPLE_BUNDLE_ID', BUNDLE);
const jwksFetch = vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }));
vi.stubGlobal('fetch', jwksFetch);

const { POST } = await import('@/app/api/auth/apple/route');
const { verifyAppleIdentityToken, createJwksCache } = await import('@/lib/auth/apple-identity');
const { CLUB_SCOPE_ID } = await import('@/lib/features/flags');

let ip = 0;
const req = (body: unknown, headers: Record<string, string> = {}) => new Request('http://x/api/auth/apple', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${++ip % 250}`, ...headers }, body: JSON.stringify(body),
});
const member = (over: Row = {}): Row => ({ id: 'ath-1', email: 'noa@gmail.com', name: 'Noa', group_id: 'g1', status: 'active', approved: true, role: 'runner', is_academy: false, apple_sub: null, ...over });

beforeEach(() => {
  athletes = [];
  flagOn = true;
  columnMissing = false;
  minted.length = 0;
  caller = null;
});

describe('verifyAppleIdentityToken', () => {
  const keyFor = async (kid: string) => (kid === KID ? jwk : null);
  const opts = { audiences: [BUNDLE], rawNonce: RAW_NONCE, keyFor };

  it('accepts a good token and reads the claims', async () => {
    const r = await verifyAppleIdentityToken(token(), opts);
    expect(r).toEqual({ ok: true, claims: { sub: 'apple-sub-1', email: 'noa@gmail.com', emailVerified: true, isPrivateEmail: false } });
  });
  it('refuses a bad signature', async () => {
    expect(await verifyAppleIdentityToken(token({}, { key: other.privateKey }), opts)).toEqual({ ok: false, error: 'bad-signature' });
    const t = token().split('.');
    t[1] = b64({ iss: 'https://appleid.apple.com', aud: BUNDLE, exp: now() + 600, sub: 'someone-else', nonce: sha(RAW_NONCE) });
    expect(await verifyAppleIdentityToken(t.join('.'), opts)).toEqual({ ok: false, error: 'bad-signature' });
  });
  it('refuses alg none / HS256 and an unknown kid', async () => {
    expect((await verifyAppleIdentityToken(token({}, { alg: 'none' }), opts)).ok).toBe(false);
    expect(await verifyAppleIdentityToken(token({}, { alg: 'HS256' }), opts)).toEqual({ ok: false, error: 'bad-alg' });
    expect(await verifyAppleIdentityToken(token({}, { kid: 'nope' }), opts)).toEqual({ ok: false, error: 'unknown-key' });
  });
  it('refuses the wrong issuer and the wrong audience', async () => {
    expect(await verifyAppleIdentityToken(token({ iss: 'https://evil.example' }), opts)).toEqual({ ok: false, error: 'bad-issuer' });
    expect(await verifyAppleIdentityToken(token({ aud: 'com.other.app' }), opts)).toEqual({ ok: false, error: 'bad-audience' });
    expect(await verifyAppleIdentityToken(token(), { ...opts, audiences: [] })).toEqual({ ok: false, error: 'bad-audience' });
  });
  it('refuses an expired token (past the 60 s skew)', async () => {
    expect(await verifyAppleIdentityToken(token({ exp: now() - 120 }), opts)).toEqual({ ok: false, error: 'expired' });
    expect((await verifyAppleIdentityToken(token({ exp: now() - 30 }), opts)).ok).toBe(true);
  });
  it('refuses a nonce that is not sha256 of the raw nonce sent', async () => {
    expect(await verifyAppleIdentityToken(token(), { ...opts, rawNonce: 'another-raw-nonce-0000' })).toEqual({ ok: false, error: 'bad-nonce' });
    expect(await verifyAppleIdentityToken(token({ nonce: RAW_NONCE }), opts)).toEqual({ ok: false, error: 'bad-nonce' });
    expect(await verifyAppleIdentityToken(token({ nonce: undefined }), opts)).toEqual({ ok: false, error: 'bad-nonce' });
    expect(await verifyAppleIdentityToken(token(), { ...opts, rawNonce: '' })).toEqual({ ok: false, error: 'bad-nonce' });
  });
  it('marks Hide-My-Email addresses private, by claim or by domain', async () => {
    const a = await verifyAppleIdentityToken(token({ email: 'x@privaterelay.appleid.com' }), opts);
    const b = await verifyAppleIdentityToken(token({ is_private_email: true }), opts);
    expect(a.ok && a.claims.isPrivateEmail).toBe(true);
    expect(b.ok && b.claims.isPrivateEmail).toBe(true);
  });
  it('JWKS cache: one fetch for many tokens, one refetch on an unseen kid', async () => {
    const f = vi.fn(async () => [jwk]);
    const keyForCached = createJwksCache(f);
    await keyForCached(KID);
    await keyForCached(KID);
    expect(f).toHaveBeenCalledTimes(1);
    await keyForCached('rotated');
    expect(f).toHaveBeenCalledTimes(2);
    await keyForCached('rotated');
    expect(f).toHaveBeenCalledTimes(2); // miss-refetch is throttled
  });
});

describe('POST /api/auth/apple', () => {
  it('flag off → 404 and nothing else is read', async () => {
    flagOn = false;
    athletes = [member({ apple_sub: 'apple-sub-1' })];
    const res = await POST(req({ identityToken: token(), nonce: RAW_NONCE }));
    expect(res.status).toBe(404);
    expect(minted).toEqual([]);
    expect(CLUB_SCOPE_ID).toBe('*');
  });

  it('a linked sub signs that member in through the email-code mint', async () => {
    athletes = [member({ apple_sub: 'apple-sub-1', email: 'strava_1@strava.madregot.local' })];
    const res = await POST(req({ identityToken: token({ email: 'someone@else.com' }), nonce: RAW_NONCE }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.session.refresh_token).toBe('r');
    expect(minted.map((m) => m.id)).toEqual(['ath-1']);
    // Stamped with the session, so their old join link is spent from this moment (lib/auth/invite-token).
    expect(athletes[0].last_seen_at).toEqual(expect.any(String));
  });

  it('unknown sub + verified matching email → links the sub and signs in', async () => {
    athletes = [member()];
    const res = await POST(req({ identityToken: token(), nonce: RAW_NONCE }));
    expect(res.status).toBe(200);
    expect(athletes[0].apple_sub).toBe('apple-sub-1');
  });

  it('unknown sub and no usable email → 403 not-linked, nothing written', async () => {
    athletes = [member()];
    for (const claims of [{ email: 'stranger@gmail.com' }, { email_verified: 'false' }, { email: undefined }]) {
      const res = await POST(req({ identityToken: token(claims), nonce: RAW_NONCE }));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'not-linked' });
    }
    expect(athletes[0].apple_sub).toBeNull();
    expect(minted).toEqual([]);
  });

  it('a private-relay email never auto-links, even if a row has that address', async () => {
    athletes = [member({ email: 'abc@privaterelay.appleid.com' })];
    const res = await POST(req({ identityToken: token({ email: 'abc@privaterelay.appleid.com', is_private_email: 'true' }), nonce: RAW_NONCE }));
    expect(res.status).toBe(403);
    expect(athletes[0].apple_sub).toBeNull();
  });

  it('never re-points an account tied to a different Apple ID, and never picks between two rows', async () => {
    athletes = [member({ apple_sub: 'someone-elses-sub' })];
    expect((await POST(req({ identityToken: token(), nonce: RAW_NONCE }))).status).toBe(403);
    expect(athletes[0].apple_sub).toBe('someone-elses-sub');
    athletes = [member({ id: 'a' }), member({ id: 'b' })];
    expect((await POST(req({ identityToken: token(), nonce: RAW_NONCE }))).status).toBe(403);
    expect(minted).toEqual([]);
  });

  it('a removed / unapproved member is account-closed, not signed in', async () => {
    athletes = [member({ apple_sub: 'apple-sub-1', status: 'removed' })];
    expect((await POST(req({ identityToken: token(), nonce: RAW_NONCE }))).status).toBe(403);
    athletes = [member({ approved: false })];
    const res = await POST(req({ identityToken: token(), nonce: RAW_NONCE }));
    expect(await res.json()).toEqual({ error: 'account-closed' });
    expect(athletes[0].last_seen_at).toBeUndefined();
    expect(athletes[0].apple_sub).toBeNull();
    expect(minted).toEqual([]);
  });

  it('every verification failure is the same 401 invalid-token', async () => {
    athletes = [member({ apple_sub: 'apple-sub-1' })];
    const bad = [
      { identityToken: token({}, { key: other.privateKey }), nonce: RAW_NONCE },
      { identityToken: token({ aud: 'x' }), nonce: RAW_NONCE },
      { identityToken: token({ iss: 'x' }), nonce: RAW_NONCE },
      { identityToken: token({ exp: now() - 3600 }), nonce: RAW_NONCE },
      { identityToken: token(), nonce: 'wrong-nonce-wrong-nonce' },
      { identityToken: 'not.a.jwt', nonce: RAW_NONCE },
      { nonce: RAW_NONCE },
    ];
    for (const b of bad) {
      const res = await POST(req(b));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'invalid-token' });
    }
    expect(minted).toEqual([]);
  });

  it('migration 398 not pasted → 503 not-ready', async () => {
    columnMissing = true;
    expect((await POST(req({ identityToken: token(), nonce: RAW_NONCE }))).status).toBe(503);
  });

  it('APPLE_BUNDLE_ID unset → 503 not-configured', async () => {
    vi.stubEnv('APPLE_BUNDLE_ID', '');
    try {
      expect((await POST(req({ identityToken: token(), nonce: RAW_NONCE }))).status).toBe(503);
    } finally {
      vi.stubEnv('APPLE_BUNDLE_ID', BUNDLE);
    }
  });

  it('60 people on one address all sign in; the 121st try in a minute is refused, another address is not', async () => {
    athletes = Array.from({ length: 60 }, (_, i) => member({ id: `m${i}`, email: `m${i}@x.com`, apple_sub: `sub-${i}` }));
    const from = (ip: string, identityToken: string) => POST(req({ identityToken, nonce: RAW_NONCE }, { 'x-forwarded-for': ip }));
    const people: number[] = [];
    for (let i = 0; i < 60; i++) people.push((await from('9.9.9.9', token({ sub: `sub-${i}`, email: `m${i}@x.com` }))).status);
    expect(people.every((s) => s === 200)).toBe(true);
    const more: number[] = [];
    for (let i = 0; i < 61; i++) more.push((await from('9.9.9.9', 'x')).status);
    expect(more.slice(0, 60).every((s) => s === 401)).toBe(true);
    expect(more[60]).toBe(429);
    expect((await from('8.8.8.8', 'x')).status).toBe(401);
  });

  it('link: needs a verified session, writes only the caller\'s own row, refuses a taken Apple ID', async () => {
    athletes = [member({ id: 'me', email: 'me@x.com' }), member({ id: 'other', email: 'o@x.com', apple_sub: 'taken-sub' })];
    const unauth = await POST(req({ action: 'link', identityToken: token({ email: 'p@privaterelay.appleid.com' }), nonce: RAW_NONCE }));
    expect(unauth.status).toBe(401);
    caller = { athleteId: 'me' };
    const ok = await POST(req({ action: 'link', identityToken: token({ email: 'p@privaterelay.appleid.com' }), nonce: RAW_NONCE, athleteId: 'other' }));
    expect(ok.status).toBe(200);
    expect(athletes.map((a) => a.apple_sub)).toEqual(['apple-sub-1', 'taken-sub']);
    const taken = await POST(req({ action: 'link', identityToken: token({ sub: 'taken-sub' }), nonce: RAW_NONCE }));
    expect(taken.status).toBe(409);
    expect(athletes.map((a) => a.apple_sub)).toEqual(['apple-sub-1', 'taken-sub']);
  });

  it('link 409: this Apple ID on another account → apple-taken; no sub, email or account id in the body', async () => {
    athletes = [member({ id: 'me', email: 'me@x.com' }), member({ id: 'other', email: 'o@x.com', apple_sub: 'taken-sub' })];
    caller = { athleteId: 'me' };
    const res = await POST(req({ action: 'link', identityToken: token({ sub: 'taken-sub', email: 'leak@icloud.com' }), nonce: RAW_NONCE }));
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'apple-taken' });
    for (const secret of ['taken-sub', 'leak@icloud.com', 'o@x.com', 'other']) expect(text).not.toContain(secret);
    expect(athletes.map((a) => a.apple_sub)).toEqual([null, 'taken-sub']);
  });

  it('link 409: the caller already holds a DIFFERENT Apple ID → already-linked-self, never re-pointed, nothing leaked', async () => {
    athletes = [member({ id: 'me', email: 'me@x.com', apple_sub: 'my-old-sub' })];
    caller = { athleteId: 'me' };
    const res = await POST(req({ action: 'link', identityToken: token({ sub: 'new-sub', email: 'new@icloud.com' }), nonce: RAW_NONCE }));
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'already-linked-self' });
    for (const secret of ['my-old-sub', 'new-sub', 'new@icloud.com']) expect(text).not.toContain(secret);
    expect(athletes[0].apple_sub).toBe('my-old-sub');
  });

  it('link: the same Apple ID again is 200 (idempotent), no write, no sub in the body', async () => {
    athletes = [member({ id: 'me', email: 'me@x.com', apple_sub: 'same-sub' })];
    caller = { athleteId: 'me' };
    const res = await POST(req({ action: 'link', identityToken: token({ sub: 'same-sub' }), nonce: RAW_NONCE }));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, linked: true });
    expect(text).not.toContain('same-sub');
    expect(athletes[0].apple_sub).toBe('same-sub');
  });

  it('the JWKS comes from Apple, cached across requests', () => {
    expect(jwksFetch.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(jwksFetch.mock.calls.every((c) => String((c as unknown[])[0]) === 'https://appleid.apple.com/auth/keys')).toBe(true);
    expect(jwksFetch.mock.calls.length).toBeLessThan(4);
  });
});
