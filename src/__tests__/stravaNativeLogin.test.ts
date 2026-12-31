// "Sign in with Strava" in the iPhone app, from GET /api/strava to a session. FIXTURE only: the token
// exchange is a fetch stub, the DB is in memory, the session mint is a stub.
// Contract: docs/native-contracts/strava-signin.md.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const ATHLETE = ['id', 'name', 'email', 'role', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth',
  'strava_enabled', 'data_source', 'avatar_url', 'coach_id'];
const HANDOFF = ['challenge', 'auth_email', 'created_at', 'expires_at', 'claimed_at', 'grant_hash', 'grant_attempts'];
const world = (handoff = HANDOFF) => createMemoryDb({
  schema: {
    athletes: ATHLETE, login_handoffs: handoff, signup_requests: ['athlete_id', 'full_name'], coaches: ['id', 'email', 'name'],
    app_settings: ['key', 'value', 'updated_at'], feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
  },
  unique: { athletes: [['strava_athlete_id']], login_handoffs: [['challenge']] },
  defaults: { athletes: () => ({ id: NEW }) },
});
let db: ReturnType<typeof createMemoryDb>;

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
const minted: Array<{ email: string; metadata: Record<string, unknown> }> = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: vi.fn(async (_a: unknown, email: string, metadata: Record<string, unknown>) => {
    minted.push({ email, metadata });
    return { session: { access_token: 'SESSION-AT', refresh_token: 'SESSION-RT', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  }),
}));
vi.mock('@/lib/signup-queue', () => ({ queuePendingStravaSignup: vi.fn(async () => undefined) }));
vi.mock('@/lib/onboarding/events', () => ({ deviceFromUa: () => 'test', recordOnbEvent: vi.fn(async () => undefined) }));

import { challengeFor, newVerifier } from '@/lib/auth/login-handoff';
import { HANDOFF_CODE_TRIES } from '@/lib/auth/login-handoff-server';
import { NATIVE_LOGIN_MAX_AGE_SECONDS, nativeLoginAnswer, readNativeLoginState, signNativeLoginState } from '@/lib/auth/native-login';

const LINKED = '00000000-0000-4000-8000-0000000000a3';
const NEW = '00000000-0000-4000-8000-0000000000ff';
const member = (over: object) => ({
  id: LINKED, name: 'Ron Linked', email: 'ron@example.test', role: 'runner', status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z',
  strava_auth: null, garmin_auth: 'g', strava_enabled: true, data_source: 'garmin', avatar_url: null, coach_id: 'c', strava_athlete_id: 555, ...over,
});
/** The member who signs in, and the switch, on for the club. */
const seed = () => {
  db.tables.athletes.push(member({}));
  db.tables.feature_enablements.push({ feature: 'native_strava_signin', scope_type: 'club', scope_id: '*', enabled: true });
};
let strava: () => Response;
const as = (id: number, firstname: string, lastname: string) => {
  strava = () => new Response(JSON.stringify({ access_token: 'STRAVA-AT', refresh_token: 'STRAVA-RT', expires_at: 9999999999, athlete: { id, firstname, lastname } }));
};

beforeEach(() => {
  db = world();
  seed();
  minted.length = 0;
  as(555, 'Ron', 'Linked');
  for (const [k, v] of Object.entries({
    ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'c', STRAVA_CLIENT_SECRET: 's', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost',
    SUPABASE_SERVICE_ROLE_KEY: 't', NEXT_PUBLIC_APP_URL: 'https://www.madregot.app',
  })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async () => strava());
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function start(query: string) {
  const { GET } = await import('@/app/api/strava/route');
  const res = await GET(new Request(`https://www.madregot.app/api/strava?${query}`));
  const body = await res.json();
  return { status: res.status, body, state: body.authUrl ? new URL(body.authUrl).searchParams.get('state') : null };
}
async function begin() {
  const verifier = newVerifier();
  const { state } = await start(`mode=login&native=2&challenge=${await challengeFor(verifier)}`);
  return { verifier, state: state! };
}
async function back(params: Record<string, string>) {
  const { GET } = await import('@/app/api/strava/callback/route');
  const res = await GET(new Request(`https://www.madregot.app/api/strava/callback?${new URLSearchParams(params)}`));
  return res.headers.get('location')!;
}
async function claim(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/auth/claim-login/route');
  const res = await POST(new Request('https://www.madregot.app/api/auth/claim-login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as never);
  return { status: res.status, body: await res.json() };
}
const grantIn = (location: string) => new URL(location).searchParams.get('grant');

describe('a login the iPhone app started', () => {
  it('ends on the app, and the app collects a session with its verifier and the grant, once', async () => {
    const { verifier, state } = await begin();
    const location = await back({ code: 'c', state });
    expect(location).toMatch(/^madregot:\/\/auth\/strava\?result=ok&grant=[0-9a-f]{64}$/);
    expect(minted).toEqual([]);                                  // no session before the app asks for it
    const got = await claim({ verifier, code: grantIn(location) });
    expect(got.status).toBe(200);
    expect(got.body.session.refresh_token).toBe('SESSION-RT');
    expect(minted).toEqual([{ email: 'strava_555@strava.madregot.local', metadata: { athlete_id: LINKED } }]);
    expect((await claim({ verifier, code: grantIn(location) })).status).toBe(404);
  });

  it('is not handed over with the verifier alone', async () => {
    const { verifier, state } = await begin();
    await back({ code: 'c', state });
    expect((await claim({ verifier })).status).toBe(409);
    expect((await claim({ verifier, code: '' })).status).toBe(409);
    expect(minted).toEqual([]);
  });

  it("is not handed over with another login's grant, or with the grant and another verifier", async () => {
    const a = await begin();
    const b = await begin();
    await back({ code: 'c', state: a.state });
    const grant = grantIn(await back({ code: 'c', state: b.state }));
    expect((await claim({ verifier: a.verifier, code: grant })).status).toBe(403);
    expect((await claim({ verifier: newVerifier(), code: grant })).status).toBe(404);
    expect(minted).toEqual([]);
  });

  it('ends after a few wrong grants', async () => {
    const { verifier, state } = await begin();
    const grant = grantIn(await back({ code: 'c', state }));
    for (let i = 0; i < HANDOFF_CODE_TRIES; i++) expect((await claim({ verifier, code: 'f'.repeat(64) })).status).toBe(403);
    expect((await claim({ verifier, code: grant })).status).toBe(404);
  });

  it('one approval parks one login: the same state again parks nothing, before or after it was collected', async () => {
    const { verifier, state } = await begin();
    const grant = grantIn(await back({ code: 'c', state }));
    const again = 'madregot://auth/strava?result=error&reason=session_failed';
    expect(await back({ code: 'c2', state })).toBe(again);
    expect(db.tables.login_handoffs).toHaveLength(1);
    expect((await claim({ verifier, code: grant })).status).toBe(200);
    expect(await back({ code: 'c3', state })).toBe(again);
    expect((await claim({ verifier, code: grant })).status).toBe(404);
    expect(minted).toHaveLength(1);
  });

  it('stores only a hash of the grant', async () => {
    const { state } = await begin();
    const grant = grantIn(await back({ code: 'c', state }))!;
    expect(JSON.stringify(db.tables)).not.toContain(grant);
  });

  it('somebody the club does not know gets a waiting row, and a session that names it', async () => {
    as(904, 'Brand', 'New');
    const { verifier, state } = await begin();
    const location = await back({ code: 'c', state });
    expect(db.tables.athletes.find((a) => a.strava_athlete_id === 904)).toMatchObject({ approved: false, status: 'invited' });
    expect((await claim({ verifier, code: grantIn(location) })).status).toBe(200);
    expect(minted[0].metadata).toEqual({ athlete_id: NEW });
  });
});

describe('a login that did not work out still ends on the app, with a word and nothing else', () => {
  it.each([
    ['cancelled at Strava', async (state: string) => back({ error: 'access_denied', state }), 'result=denied'],
    ['another error of Strava', async (state: string) => back({ error: 'server_error', state }), 'result=error&reason=missing_params'],
    ['no code', async (state: string) => back({ state }), 'result=error&reason=missing_params'],
    ['Strava refuses the code', async (state: string) => { strava = () => new Response('{"errors":[{"code":"invalid"}]}', { status: 400 }); return back({ code: 'c', state }); }, 'result=error&reason=unknown'],
    ['Strava is down', async (state: string) => { strava = () => new Response('down', { status: 503 }); return back({ code: 'c', state }); }, 'result=error&reason=unknown'],
    ['Strava names nobody', async (state: string) => { strava = () => new Response('{}'); return back({ code: 'c', state }); }, 'result=error&reason=no_athlete'],
    ["a member's name, not yet linked", async (state: string) => { as(900, 'Ron', 'Linked'); db.tables.athletes[0].strava_athlete_id = null; return back({ code: 'c', state }); }, 'result=error&reason=verify_email'],
    ['a removed member', async (state: string) => { db.tables.athletes[0].status = 'removed'; return back({ code: 'c', state }); }, 'result=error&reason=account_inactive'],
  ])('%s', async (_name, go, answer) => {
    const { state } = await begin();
    expect(await go(state)).toBe(`madregot://auth/strava?${answer}`);
    expect(minted).toEqual([]);
    expect(db.tables.login_handoffs).toHaveLength(0);
  });

  it('before migration 469 nothing is parked and no session is made', async () => {
    db = world(['challenge', 'auth_email', 'created_at', 'expires_at', 'claimed_at']);
    seed();
    const { state } = await begin();
    expect(await back({ code: 'c', state })).toBe('madregot://auth/strava?result=error&reason=session_failed');
    expect(minted).toEqual([]);
  });

  it('a state past its ten minutes', async () => {
    const old = signNativeLoginState('A'.repeat(43), Math.floor(Date.now() / 1000) - NATIVE_LOGIN_MAX_AGE_SECONDS - 5)!;
    expect(await back({ code: 'c', state: old })).toBe('madregot://auth/strava?result=error&reason=expired');
    expect(db.tables.login_handoffs).toHaveLength(0);
  });

  it("keeps only the reason of a web answer, never what else it holds", () => {
    expect(nativeLoginAnswer('https://www.madregot.app/auth/resolve#access_token=AT&refresh_token=RT')).toBe('madregot://auth/strava?result=error&reason=unknown');
    expect(nativeLoginAnswer('https://www.madregot.app/?strava=error&reason=save_failed&debug=1')).toBe('madregot://auth/strava?result=error&reason=save_failed');
    expect(nativeLoginAnswer('https://www.madregot.app/?reason=%26grant%3Dx')).toBe('madregot://auth/strava?result=error&reason=unknown');
    expect(nativeLoginAnswer(null)).toBe('madregot://auth/strava?result=error&reason=unknown');
  });
});

describe('who gets the app address', () => {
  it('only a state this server signed; anything else is an ordinary web answer', async () => {
    const { state } = await begin();
    const challenge = readNativeLoginState(state)!.challenge;
    const forged = [state.slice(0, -2) + 'xx', state.replace(challenge, 'B'.repeat(43)), `nlogin.${challenge}.1.x`, 'nlogin.', `nlogin.${challenge}`];
    for (const bad of forged) {
      expect(readNativeLoginState(bad)).toBeNull();
      expect(await back({ code: 'c', state: bad })).toMatch(/^https:\/\/www\.madregot\.app\//);
    }
    vi.stubEnv('ENCRYPTION_KEY', 'cd'.repeat(32));
    expect(readNativeLoginState(state)).toBeNull();
    expect(minted).toEqual([]);
  });

  it('the website and the installed web app are as they were', async () => {
    const challenge = await challengeFor(newVerifier());
    expect((await start('mode=login')).state).toBe('login');
    expect((await start(`mode=login&challenge=${challenge}`)).state).toBe(`login:${challenge}`);
    expect(await back({ code: 'c', state: 'login' })).toMatch(/^https:\/\/www\.madregot\.app\/auth\/resolve#/);
    const verifier = newVerifier();
    const page = await back({ code: 'c', state: `login:${await challengeFor(verifier)}` });
    expect(page).toMatch(/\/auth\/handoff\?debug=[\w-]+#code=\d{6}$/);
    minted.length = 0;
    expect((await claim({ verifier, code: page.slice(-6) })).status).toBe(200);
    expect(minted[0].metadata).toEqual({});
    expect(await back({ error: 'access_denied', state: 'login' })).toMatch(/\/\?strava=error&reason=denied/);
  });
});

describe('GET /api/strava for the app', () => {
  const C = 'A'.repeat(43);
  it('is closed while the switch is off, and the website is not', async () => {
    db.tables.feature_enablements[0].enabled = false;
    expect(await start(`mode=login&native=2&challenge=${C}`)).toMatchObject({ status: 404, body: { code: 'off' } });
    db.tables.feature_enablements.length = 0;
    expect((await start(`mode=login&native=2&challenge=${C}`)).status).toBe(404);
    expect((await start('mode=login')).status).toBe(200);
  });
  it('tells an app that cannot send the grant to update, before anybody goes to Strava', async () => {
    expect(await start(`mode=login&native=1&challenge=${C}`)).toMatchObject({ status: 426, body: { code: 'update_required' }, state: null });
  });
  it('needs a challenge', async () => {
    expect((await start('mode=login&native=2')).status).toBe(400);
    expect((await start('mode=login&native=2&challenge=short')).status).toBe(400);
  });
  it('makes no state without a usable key', async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'short');
    expect((await start(`mode=login&native=2&challenge=${C}`)).status).toBe(500);
  });
});
