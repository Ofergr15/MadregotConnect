// A Strava login handed back to the app needs the code shown at the end of that login.
// FIXTURE only: the DB is in memory and the session mint is a stub.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const COLS = ['challenge', 'auth_email', 'created_at', 'expires_at', 'claimed_at', 'grant_hash', 'grant_attempts'];
let db = createMemoryDb({ schema: { login_handoffs: COLS }, unique: { login_handoffs: [['challenge']] } });

vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
const minted: string[] = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async (_a: unknown, email: string) => {
    minted.push(email);
    return { session: { access_token: 'at', refresh_token: 'rt' }, error: null };
  },
}));
vi.mock('@/lib/auth/closed-row', () => ({ isClosedLogin: async () => false }));

import { challengeFor, newVerifier, handoffCodeFromHash } from '@/lib/auth/login-handoff';
import { claimHandoff, parkStravaLogin, HANDOFF_CODE_TRIES, normalizeHandoffCode } from '@/lib/auth/login-handoff-server';

const EMAIL = 'strava_1@strava.madregot.local';

beforeEach(() => {
  db = createMemoryDb({ schema: { login_handoffs: COLS }, unique: { login_handoffs: [['challenge']] } });
  minted.length = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
});

async function claim(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/auth/claim-login/route');
  const res = await POST(new Request('https://www.madregot.app/api/auth/claim-login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as any);
  return { status: res.status, body: await res.json() };
}

async function parked() {
  const verifier = newVerifier();
  const challenge = await challengeFor(verifier);
  const code = await parkStravaLogin(db.client, challenge, EMAIL);
  expect(code).toMatch(/^\d{6}$/);
  return { verifier, challenge, code: code! };
}

describe('a parked Strava login', () => {
  it('stores a hash of the code, never the code itself', async () => {
    const { code } = await parked();
    const row = db.tables.login_handoffs[0];
    expect(row.grant_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code);
  });

  it('is not handed over with the verifier alone', async () => {
    const { verifier } = await parked();
    const r = await claim({ verifier });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ codeRequired: true, attemptsLeft: HANDOFF_CODE_TRIES });
    expect(minted).toEqual([]);
  });

  it('is handed over once with the verifier and the right code', async () => {
    const { verifier, code } = await parked();
    const r = await claim({ verifier, code });
    expect(r.status).toBe(200);
    expect(r.body.session.access_token).toBe('at');
    expect(minted).toEqual([EMAIL]);
    expect((await claim({ verifier, code })).status).toBe(404);
  });

  it('accepts the code with spaces, as a person types it', async () => {
    const { verifier, code } = await parked();
    expect((await claim({ verifier, code: `${code.slice(0, 3)} ${code.slice(3)}` })).status).toBe(200);
  });

  it('counts wrong codes and ends the login after the last allowed one', async () => {
    const { verifier, code } = await parked();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 1; i <= HANDOFF_CODE_TRIES; i++) {
      const r = await claim({ verifier, code: wrong });
      expect(r.status).toBe(403);
      expect(r.body.attemptsLeft).toBe(HANDOFF_CODE_TRIES - i);
    }
    expect((await claim({ verifier, code })).status).toBe(404);
    expect(minted).toEqual([]);
  });

  it("does not take another login's code", async () => {
    const a = await parked();
    const b = await parked();
    if (a.code === b.code) return; // one in a million; the next line would pass for the wrong reason
    expect((await claim({ verifier: a.verifier, code: b.code })).status).toBe(403);
  });

  it('refuses a malformed code without touching the row', async () => {
    const { verifier } = await parked();
    expect((await claim({ verifier, code: '12ab56' })).status).toBe(400);
    expect(db.tables.login_handoffs[0].grant_attempts).toBe(0);
  });

  it('counts every try when many come at once', async () => {
    const { verifier, challenge, code } = await parked();
    const wrong = code === '000000' ? '111111' : '000000';
    // Straight at the claim, so that all of them have read the row before the first one writes.
    const all = await Promise.all(Array.from({ length: 40 }, () => claimHandoff(db.client, challenge, wrong)));
    expect(all.filter((r) => r.kind === 'wrong_code')).toHaveLength(HANDOFF_CODE_TRIES);
    expect(all.filter((r) => r.kind === 'none')).toHaveLength(40 - HANDOFF_CODE_TRIES);
    expect((await claim({ verifier, code })).status).toBe(404);
    expect(minted).toEqual([]);
  });

  it('takes the right code on the last allowed try', async () => {
    const { verifier, code } = await parked();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 1; i < HANDOFF_CODE_TRIES; i++) await claim({ verifier, code: wrong });
    expect((await claim({ verifier, code })).status).toBe(200);
  });

  it('is handed over once when the right code comes twice at once', async () => {
    const { verifier, code } = await parked();
    const both = await Promise.all([claim({ verifier, code }), claim({ verifier, code })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(minted).toEqual([EMAIL]);
  });

  // read = the select, count = taking the try, claim = spending the row.
  it.each([
    ['read', (q: any) => q.op === 'select'],
    ['count', (q: any) => q.op === 'update' && 'grant_attempts' in q.payload],
    ['claim', (q: any) => q.op === 'update' && 'claimed_at' in q.payload],
  ])('answers 503, hands nothing over and keeps the login when the database fails at: %s', async (_step, hit) => {
    let failOnce = false;
    db = createMemoryDb({
      schema: { login_handoffs: COLS }, unique: { login_handoffs: [['challenge']] },
      fail: (q) => (failOnce && hit(q) ? ((failOnce = false), { code: '57014', message: 'canceling statement due to statement timeout' }) : null),
    });
    const { verifier, code } = await parked();
    failOnce = true;
    expect((await claim({ verifier, code })).status).toBe(503);
    expect(minted).toEqual([]);
    expect((await claim({ verifier, code })).status).toBe(200);
  });

  it('is spent once it has expired', async () => {
    const { challenge, code } = await parked();
    expect(await claimHandoff(db.client, challenge, code, Date.now() + 11 * 60_000)).toEqual({ kind: 'none' });
  });
});

describe('a login parked by the install step', () => {
  it('is still handed over with the verifier alone', async () => {
    const verifier = newVerifier();
    db.tables.login_handoffs.push({ challenge: await challengeFor(verifier), auth_email: EMAIL, claimed_at: null, expires_at: '2999-01-01T00:00:00Z', grant_hash: null, grant_attempts: 0 });
    expect((await claim({ verifier })).status).toBe(200);
    expect(minted).toEqual([EMAIL]);
  });
});

describe('before migration 469', () => {
  const OLD = ['challenge', 'auth_email', 'created_at', 'expires_at', 'claimed_at'];
  it('parks no Strava login, so the callback signs in where the login finished', async () => {
    db = createMemoryDb({ schema: { login_handoffs: OLD } });
    expect(await parkStravaLogin(db.client, await challengeFor(newVerifier()), EMAIL)).toBeNull();
    expect(db.tables.login_handoffs).toHaveLength(0);
  });
  it('still hands over an install-step login', async () => {
    db = createMemoryDb({ schema: { login_handoffs: OLD } });
    const verifier = newVerifier();
    db.tables.login_handoffs.push({ challenge: await challengeFor(verifier), auth_email: EMAIL, claimed_at: null, expires_at: '2999-01-01T00:00:00Z' });
    expect((await claim({ verifier })).status).toBe(200);
  });
});

describe('before migration 082', () => {
  it('answers 404: nothing can be waiting', async () => {
    db = createMemoryDb({ schema: {} });
    expect((await claim({ verifier: newVerifier() })).status).toBe(404);
  });
});

describe('the code on the page that ends the login', () => {
  it('is read from the fragment only in its exact shape', () => {
    expect(handoffCodeFromHash('#code=123456')).toBe('123456');
    expect(handoffCodeFromHash('#code=12345')).toBeNull();
    expect(handoffCodeFromHash('#x=1')).toBeNull();
    expect(handoffCodeFromHash('')).toBeNull();
    expect(normalizeHandoffCode('123-456')).toBe('123456');
    expect(normalizeHandoffCode(123456)).toBeNull();
  });
});
