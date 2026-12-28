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
let keysDown = false;
const keyFor = async (kid: string) => { if (keysDown) throw new Error('down'); return kid === KID ? jwk : null; };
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
let failRequestInsertWith: string | null = null;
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
    if (insertRow && table === 'signup_requests' && failRequestInsertWith) return { data: null, error: { code: failRequestInsertWith, message: 'no' } };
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
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; },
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
const { hashOfEmail } = await import('@/lib/join-flow/tokens');
const { addressProven, readJoiner, staffJoiner, withJoiner } = await import('@/lib/join-flow/joiner');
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
  failRequestInsertWith = null;
  keysDown = false;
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

describe('the address of the form and the address of the token', () => {
  const RELAY = 'x1y2@privaterelay.appleid.com';
  const sent = async (email: string, claims: Record<string, unknown> = {}, more: Row = {}) => {
    await post({ email, appleIdentityToken: token(claims), appleNonce: RAW_NONCE, ...more });
    const req = requestRow(email);
    req.status = 'approved';
    db.athletes = [{ id: 'ath-new', email, apple_sub: null }];
    return req;
  };
  beforeEach(() => {
    vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  });

  it.each([RELAY, 'dana@gmail.com'])('the same one, verified (%s): proven, and connected at the approval', async (email) => {
    const req = await sent(email, { email }, { intake: { heardFrom: 'friend' } });
    expect(addressProven(req.intake, email)).toBe(true);
    expect(req.intake).toHaveProperty('joiner.birthDate', null);
    expect(await carryAppleSubToAthlete(fakeDb, req.id as string, 'ath-new')).toBe('linked');
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['another address', 'dana@gmail.com', {}], ['not verified by Apple', RELAY, { email_verified: 'false' }], ['no address in the token', RELAY, { email: undefined }],
  ])('%s: the request as before, not proven, and nothing connected', async (_n, email, claims) => {
    const req = await sent(email, claims);
    expect([req.apple_sub, readJoiner(req.intake)]).toEqual(['apple-sub-1', null]);
    expect(await carryAppleSubToAthlete(fakeDb, req.id as string, 'ath-new')).toBe('not-allowed');
  });

  it('Hide My Email, and Apple\'s keys cannot be read: try again, and no request yet; the next one is whole', async () => {
    const send = (email: string) => post({ email, appleIdentityToken: token(), appleNonce: RAW_NONCE });
    keysDown = true;
    const res = await send(RELAY);
    expect([res.status, await res.json()]).toEqual([503, { error: 'try-again', code: 'try-again' }]);
    expect([db.signup_requests, writes]).toEqual([[], []]);
    // Any other address: the request, as before.
    expect((await (await send('dana@gmail.com')).json()).state).toBe('new');
    expect(requestRow('dana@gmail.com').apple_sub).toBeUndefined();
    keysDown = false;
    expect((await (await send(RELAY)).json()).state).toBe('new');
    expect(requestRow(RELAY)).toMatchObject({ apple_sub: 'apple-sub-1', intake: { joiner: { todaysForm: true } } });
  });

  it('Hide My Email, and what Apple said cannot be saved: try again, and nothing is saved without it', async () => {
    const send = () => post({ email: RELAY, appleIdentityToken: token(), appleNonce: RAW_NONCE });
    missingApple = true;
    expect((await send()).status).toBe(503);
    missingApple = false;
    failRequestInsertWith = '57014';
    expect((await send()).status).toBe(503);
    expect(db.signup_requests).toEqual([]);
    // Pressed twice at once: the first one is there, and this is an answer as before.
    failRequestInsertWith = '23505';
    expect((await send()).status).toBe(200);
  });

  // Each of these is a token that the server does not accept.
  const refused: Array<[string, () => Row]> = [
    ['too old', () => ({ appleIdentityToken: token({ exp: now() - 3600, iat: now() - 7200 }), appleNonce: RAW_NONCE })],
    ['from a clock far ahead', () => ({ appleIdentityToken: token({ iat: now() + 7200, exp: now() + 9000 }), appleNonce: RAW_NONCE })],
    ['another nonce', () => ({ appleIdentityToken: token(), appleNonce: 'other-nonce-0123456789' })],
    ['another signature', () => ({ appleIdentityToken: token({}, other.privateKey), appleNonce: RAW_NONCE })],
    ['not a token', () => ({ appleIdentityToken: 'not.a.jwt', appleNonce: RAW_NONCE })],
  ];

  it.each(refused)('Hide My Email, and a token that is not accepted (%s): try again, no request, and a good one then works', async (_n, bad) => {
    const res = await post({ email: RELAY, ...bad() });
    expect([res.status, await res.json()]).toEqual([503, { error: 'try-again', code: 'try-again' }]);
    expect([db.signup_requests, writes]).toEqual([[], []]);
    const again = await post({ email: RELAY, appleIdentityToken: token(), appleNonce: RAW_NONCE });
    expect([again.status, (await again.json()).state]).toEqual([200, 'new']);
    expect(addressProven(requestRow(RELAY).intake, RELAY)).toBe(true);
  });

  it.each(refused)('any other address, and a token that is not accepted (%s): the request, as before', async (_n, bad) => {
    const res = await post({ email: 'dana@gmail.com', ...bad() });
    expect([res.status, (await res.json()).state]).toEqual([200, 'new']);
    expect([requestRow('dana@gmail.com').apple_sub, readJoiner(requestRow('dana@gmail.com').intake)]).toEqual([undefined, null]);
  });

  it.each(refused)('Hide My Email that waits already, or is a member, and a token that is not accepted (%s): the answer as before', async (_n, bad) => {
    db.signup_requests = [{ id: 'req-p', email: RELAY, status: 'pending' }];
    expect(await (await post({ email: RELAY, ...bad() })).json()).toEqual({ ok: true, state: 'pending' });
    db.signup_requests = [];
    db.athletes = [{ id: 'ath-1', email: RELAY, status: 'active' }];
    expect(await (await post({ email: RELAY, ...bad() })).json()).toEqual({ ok: true, state: 'member' });
  });

  it('Hide My Email typed with no Apple sign-in: the request, as before', async () => {
    const res = await post({ email: RELAY });
    expect([res.status, (await res.json()).state]).toEqual([200, 'new']);
  });

  it('no key for the proof: Hide My Email tries again with no request; any other address as before', async () => {
    vi.stubEnv('ENCRYPTION_KEY', '');
    const send = (email: string) => post({ email, appleIdentityToken: token({ email }), appleNonce: RAW_NONCE });
    const res = await send(RELAY);
    expect([res.status, await res.json()]).toEqual([503, { error: 'try-again', code: 'try-again' }]);
    expect([db.signup_requests, writes]).toEqual([[], []]);
    expect((await (await send('dana@gmail.com')).json()).state).toBe('new');
    expect([requestRow('dana@gmail.com').apple_sub, readJoiner(requestRow('dana@gmail.com').intake)]).toEqual(['apple-sub-1', null]);
  });

  it('staff see it as any request of this form', async () => {
    const req = await sent(RELAY);
    expect(staffJoiner(req.intake, RELAY)).toBeNull();
    // Once they gave their details in the new form it is one of those.
    expect(staffJoiner(withJoiner(req.intake, { ...readJoiner(req.intake)!, birthDate: '1990-01-01' }), RELAY)).toMatchObject({ birthDate: '1990-01-01', addressProven: true });
  });
});

describe('verifiedSignupAppleSub', () => {
  it('returns the sub only for a verified token, and the address only when Apple verified it', async () => {
    const opts = { audiences: [BUNDLE], keyFor };
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token(), appleNonce: RAW_NONCE }, opts)).toEqual({ sub: 'apple-sub-1', provenEmail: 'x1y2@privaterelay.appleid.com' });
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token({ email_verified: 'false' }), appleNonce: RAW_NONCE }, opts)).toEqual({ sub: 'apple-sub-1', provenEmail: null });
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token({ aud: 'other.app' }), appleNonce: RAW_NONCE }, opts)).toBeNull();
    expect(await verifiedSignupAppleSub({}, opts)).toBeNull();
    expect(await verifiedSignupAppleSub({ appleIdentityToken: token(), appleNonce: RAW_NONCE }, { audiences: [], keyFor })).toBeNull();
  });
});

describe('carryAppleSubToAthlete at approval', () => {
  beforeEach(() => {
    vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
    db.signup_requests = [{ id: 'req-1', email: 'dana@gmail.com', status: 'approved', apple_sub: 'apple-sub-1', intake: { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('dana@gmail.com') } } }];
    db.athletes = [{ id: 'ath-new', email: 'dana@gmail.com', apple_sub: null }];
  });

  it('links the sub to the approved athlete', async () => {
    expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('linked');
    expect(db.athletes[0].apple_sub).toBe('apple-sub-1');
  });

  it('links nothing from a request whose address was not proven, or not this one', async () => {
    const [req] = db.signup_requests;
    for (const patch of [{ intake: null }, { intake: { goal: '10k' } }, { intake: { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('other@gmail.com') } } }]) {
      Object.assign(req, patch);
      expect(await carryAppleSubToAthlete(fakeDb, 'req-1', 'ath-new')).toBe('not-allowed');
    }
    expect(db.athletes[0].apple_sub).toBeNull();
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
