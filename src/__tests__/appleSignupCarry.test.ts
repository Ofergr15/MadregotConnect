import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, createSign, createHash } from 'crypto';

/**
 * Sign in with Apple joiners through the queue (migration 422).
 * A new person's Apple attempt (403 not-linked) → join form → POST /api/public/signup
 * with the identity token → staff approve → athletes.apple_sub, so the NEXT Apple sign-in
 * matches by sub even with Hide My Email or a different typed address.
 * A locally generated RSA key plays Apple. Synthetic data only.
 */

const BUNDLE = 'app.madregot.ios';
const KID = 'test-kid-1';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, string>), kty: 'RSA', kid: KID, alg: 'RS256', use: 'sig' };
const keyFor = async (kid: string) => (kid === KID ? jwk : null);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const RAW_NONCE = 'raw-nonce-0123456789abcdef';
const now = () => Math.floor(Date.now() / 1000);

function token(claims: Record<string, unknown> = {}, key = privateKey) {
  const header = b64({ alg: 'RS256', kid: KID });
  const payload = b64({
    iss: 'https://appleid.apple.com', aud: BUNDLE, exp: now() + 600, iat: now(), sub: 'apple-sub-1',
    nonce: sha(RAW_NONCE), email: 'x1y2@privaterelay.appleid.com', email_verified: 'true', is_private_email: 'true', ...claims,
  });
  const s = createSign('RSA-SHA256');
  s.update(`${header}.${payload}`);
  return `${header}.${payload}.${s.sign(key).toString('base64url')}`;
}

// ── Fake PostgREST: filters, update/insert, thenable, with a switch for "migration 422 not applied".
type Row = Record<string, unknown>;
let db: Record<string, Row[]>;
let writes: Array<{ table: string; op: 'insert' | 'update'; row: Row }>;
let missingApple = false;
let failAthleteWriteWith: string | null = null;
let seq = 0;

const missing = (col: string) => ({ code: '42703', message: `column ${col} does not exist` });

function from(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let insertRow: Row | null = null;
  let selectCols = '';
  let lim = Infinity;
  let head = false;
  const run = () => {
    const touchesApple = JSON.stringify(patch ?? insertRow ?? {}).includes('apple_sub') || selectCols.includes('apple_sub');
    if (missingApple && touchesApple) return { data: null, error: missing(`${table}.apple_sub`) };
    if (insertRow) {
      const r = { id: `${table}-${++seq}`, created_at: new Date().toISOString(), ...insertRow };
      (db[table] ||= []).push(r);
      writes.push({ table, op: 'insert', row: insertRow });
      return { data: [r], error: null };
    }
    const hit = (db[table] || []).filter((r) => filters.every((f) => f(r))).slice(0, lim);
    if (patch) {
      if (table === 'athletes' && failAthleteWriteWith && 'apple_sub' in patch) return { data: null, error: { code: failAthleteWriteWith, message: 'dup' } };
      for (const r of hit) Object.assign(r, patch);
      writes.push({ table, op: 'update', row: patch });
    }
    if (head) return { data: null, count: hit.length, error: null };
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const b: Record<string, unknown> = {
    select: (cols = '', o?: { head?: boolean }) => { selectCols = cols; head = !!o?.head; return b; },
    insert: (r: Row) => { insertRow = r; return b; },
    update: (p: Row) => { patch = p; return b; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b; },
    // Only `col.is.null` and `col.eq.value`, as lib/auth/apple-signup asks.
    or: (expr: string) => { const parts = expr.split(',').map((p) => p.split('.')); filters.push((r) => parts.some(([c, op, v]) => (op === 'is' ? (r[c] ?? null) === null : r[c] === v))); return b; },
    order: () => b,
    limit: (n: number) => { lim = n; return b; },
    maybeSingle: () => { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }); },
    single: () => { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }); },
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
  };
  return b;
}
const fakeDb = { from };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));
vi.mock('@/lib/email', () => ({
  notifyAdminNewSignupRequest: vi.fn(async () => {}),
  notifyRegistrationReceived: vi.fn(async () => {}),
}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: vi.fn(async () => {}), deviceFromUa: () => 'test' }));
// The real verifier, with the test key standing in for Apple's JWKS and the test bundle as audience.
vi.mock('@/lib/auth/apple-signup', async (orig) => {
  const actual = await orig<typeof import('@/lib/auth/apple-signup')>();
  return {
    ...actual,
    verifiedSignupAppleSub: (body: Parameters<typeof actual.verifiedSignupAppleSub>[0]) =>
      actual.verifiedSignupAppleSub(body, { audiences: [BUNDLE], keyFor }),
  };
});

const { POST: signup } = await import('@/app/api/public/signup/route');
const { verifiedSignupAppleSub, carryAppleSubToAthlete } = await vi.importActual<typeof import('@/lib/auth/apple-signup')>('@/lib/auth/apple-signup');

let ip = 0;
const post = (body: Row) => signup(new Request('https://example.test/api/public/signup', {
  method: 'POST', headers: { 'x-forwarded-for': `10.9.0.${++ip % 250}` }, body: JSON.stringify(body),
}));
const requestRow = (email: string) => db.signup_requests.find((r) => r.email === email)!;

beforeEach(() => {
  db = { athletes: [], signup_requests: [], groups: [] };
  writes = [];
  missingApple = false;
  failAthleteWriteWith = null;
});

describe('POST /api/public/signup with an Apple identity token', () => {
  it('stores the verified sub on the new request, and never returns it', async () => {
    const res = await post({ email: 'dana@gmail.com', appleIdentityToken: token(), appleNonce: RAW_NONCE });
    const out = await res.json();
    expect(out.state).toBe('new');
    expect(requestRow('dana@gmail.com').apple_sub).toBe('apple-sub-1');
    expect(JSON.stringify(out)).not.toContain('apple-sub-1');
  });

  it('a forged token (wrong key) stores nothing and the signup still succeeds', async () => {
    const res = await post({ email: 'eve@gmail.com', appleIdentityToken: token({ sub: 'victim-sub' }, other.privateKey), appleNonce: RAW_NONCE });
    expect((await res.json()).state).toBe('new');
    expect(requestRow('eve@gmail.com').apple_sub).toBeUndefined();
  });

  it('a wrong nonce, a garbage token, or a bare client-sent sub stores nothing', async () => {
    await post({ email: 'a@gmail.com', appleIdentityToken: token(), appleNonce: 'other-nonce' });
    await post({ email: 'b@gmail.com', appleIdentityToken: 'not.a.jwt', appleNonce: RAW_NONCE });
    await post({ email: 'c@gmail.com', apple_sub: 'victim-sub', appleSub: 'victim-sub' });
    for (const e of ['a@gmail.com', 'b@gmail.com', 'c@gmail.com']) expect(requestRow(e).apple_sub).toBeUndefined();
    expect(writes.some((w) => 'apple_sub' in w.row)).toBe(false);
  });

  it('a resubmission for an address already pending writes no sub', async () => {
    db.signup_requests = [{ id: 'req-p', email: 'dana@gmail.com', status: 'pending' }];
    const res = await post({ email: 'dana@gmail.com', appleIdentityToken: token(), appleNonce: RAW_NONCE });
    expect((await res.json()).state).toBe('pending');
    expect(db.signup_requests[0].apple_sub).toBeUndefined();
  });

  it('works pre-migration 422: the request is created, the sub is ignored', async () => {
    missingApple = true;
    const res = await post({ email: 'dana@gmail.com', appleIdentityToken: token(), appleNonce: RAW_NONCE });
    expect(res.status).toBe(200);
    expect((await res.json()).state).toBe('new');
    expect(requestRow('dana@gmail.com').status).toBe('pending');
    expect(requestRow('dana@gmail.com').apple_sub).toBeUndefined();
  });
});

describe('verifiedSignupAppleSub', () => {
  it('returns the sub only for a verified token', async () => {
    const opts = { audiences: [BUNDLE], keyFor };
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token(), appleNonce: RAW_NONCE }, opts)).toBe('apple-sub-1');
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token({ aud: 'other.app' }), appleNonce: RAW_NONCE }, opts)).toBeNull();
    expect(await verifiedSignupAppleSub({}, opts)).toBeNull();
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token(), appleNonce: RAW_NONCE }, { audiences: [], keyFor })).toBeNull();
  });
});

describe('carryAppleSubToAthlete at approval', () => {
  beforeEach(() => {
    db.signup_requests = [{ id: 'req-1', email: 'dana@gmail.com', status: 'approved', apple_sub: 'apple-sub-1' }];
    db.athletes = [{ id: 'ath-new', email: 'dana@gmail.com', apple_sub: null }];
  });

  it('links the sub to the approved athlete', async () => {
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('linked');
    expect(db.athletes[0].apple_sub).toBe('apple-sub-1');
  });

  it('skips on a clash with another athlete, without throwing', async () => {
    db.athletes.push({ id: 'ath-other', email: 'other@gmail.com', apple_sub: 'apple-sub-1' });
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('clash');
    expect(db.athletes[0].apple_sub).toBeNull();
  });

  it('skips a unique-index race (23505) on write', async () => {
    failAthleteWriteWith = '23505';
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('clash');
  });

  it('never overwrites an athlete that already holds a different sub', async () => {
    db.athletes[0].apple_sub = 'their-own-sub';
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('clash');
    expect(db.athletes[0].apple_sub).toBe('their-own-sub');
  });

  it('does nothing when the request has no sub, or pre-migration', async () => {
    db.signup_requests[0].apple_sub = null;
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('none');
    missingApple = true;
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('not-ready');
  });
});
