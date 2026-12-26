// A removed row: no club route, no staff right, no new session, on any door. And nobody living is
// locked out by a removed duplicate beside their row. Real requireSession and real routes on an
// in-memory DB; only the JWT check, Supabase Auth and Strava are stubs. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';
import { APPROVER_EMAILS, COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import he from '../../messages/he.json';

const ME = '11111111-1111-4111-8111-111111111111';
const DUP = '22222222-2222-4222-8222-222222222222';
const S = 777;
const EMAIL = 'dana@example.test';
const STRAVA = `strava_${S}@strava.madregot.local`;
const APPROVER = APPROVER_EMAILS.find((e) => e !== SUPER_USER_EMAIL)!;
const COLS = ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'strava_enabled', 'data_source', 'avatar_url',
  'garmin_auth_failed_at', 'garmin_connected_at', 'garmin_connected_via', 'is_super_user', 'is_approver', 'is_core_runner', 'is_academy', 'is_story_editor', 'first_seen_at', 'last_seen_at', 'apple_sub', 'invite_token', 'onboarding_status', 'setup_progress'];

let db = createMemoryDb({ schema: {} });
let email = EMAIL;
const minted: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => db.client.from(t), auth: { getUser: async () => ({ data: { user: { email } }, error: null }) } }) }));
vi.mock('@/lib/auth/local-jwt', async (orig) => ({ ...(await orig<object>()), verifyAccessTokenLocally: async () => ({ kind: 'valid', email }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async (_a: unknown, e: string) => {
    minted.push(e);
    return { session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  },
}));
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: async () => ({ merged: true }) }));
// The app's Garmin connect: Garmin answers, and `atGarmin` runs meanwhile.
let atGarmin = () => {};
const afterConnect: string[] = [];
vi.mock('@/lib/garmin/auth-mfa', async (orig) => ({
  ...(await orig<object>()),
  exchangeTicketForTokens: async () => { atGarmin(); return { t: 1 }; },
  garminLogin: async () => { atGarmin(); return { tokens: { t: 1 } }; },
}));
vi.mock('@/lib/data-sources/after-connect', () => ({ afterGarminConnect: async (id: string) => { afterConnect.push(id); return { watchResent: 0 }; } }));
vi.mock('@/lib/data-sources/server', async (orig) => ({ ...(await orig<object>()), loadDataSourcesStatus: async () => ({}) }));
vi.mock('@/lib/onboarding/events', async (orig) => ({ ...(await orig<object>()), recordOnbEvent: async () => undefined }));

const { requireSession, clearSessionCache } = await import('@/lib/auth-session');
const { requireStaffCaller } = await import('@/lib/auth/self-or-staff');

const add = (over: object = {}) => {
  const r: Record<string, unknown> = {
    id: ME, coach_id: COACH_ID, name: 'Dana Back', email: EMAIL, role: 'runner', extra_roles: [], group_id: null, status: 'removed', approved: true, created_at: '2026-01-01T00:00:00Z',
    strava_athlete_id: null, strava_auth: null, garmin_auth: null, is_super_user: false, is_approver: false, is_core_runner: false, ...over,
  };
  db.tables.athletes.push(r);
  return r;
};
const b64 = (s: string) => Buffer.from(s).toString('base64url');
const token = () => `${b64('{"alg":"ES256"}')}.${b64(JSON.stringify({ email, exp: Math.floor(Date.now() / 1000) + 3600, user_metadata: { athlete_id: ME } }))}.sig`;
const get = (path: string, h: Record<string, string> = {}) => new Request(`https://www.madregot.app${path}`, { headers: { authorization: `Bearer ${token()}`, ...h } });
const post = (path: string, body: unknown = {}, h: Record<string, string> = {}) => new NextRequest(`https://www.madregot.app${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token()}`, ...h }, body: JSON.stringify(body),
});
const session = async (path = '/api/feed') => { clearSessionCache(); return requireSession(get(path)); };
const meRoute = async (h: Record<string, string> = {}) => {
  clearSessionCache();
  const { GET } = await import('@/app/api/auth/me/route');
  const r = await GET(get('/api/auth/me', h));
  return { status: r.status, body: await r.json() };
};
const resolveRole = async () => {
  const { POST } = await import('@/app/api/auth/resolve-role/route');
  return (await POST(post('/api/auth/resolve-role'))).json();
};
const stravaLogin = async () => {
  const { GET } = await import('@/app/api/strava/callback/route');
  const l = new URL((await GET(new Request('https://www.madregot.app/api/strava/callback?code=c&state=login'))).headers.get('location')!);
  return l.pathname + l.search;
};
const silent = async () => {
  const { signDeviceToken, DEVICE_COOKIE } = await import('@/lib/auth/device-token');
  const { POST } = await import('@/app/api/auth/silent-session/route');
  return POST(new NextRequest('https://www.madregot.app/api/auth/silent-session', { method: 'POST', headers: { cookie: `${DEVICE_COOKIE}=${signDeviceToken(email)}` } }));
};
const REFUSED = { ok: false, status: 403, error: 'account-inactive' };

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      athletes: COLS, coaches: ['id', 'email', 'name', 'role'], signup_requests: ['id', 'athlete_id', 'full_name', 'email', 'status', 'created_at'], login_handoffs: ['challenge', 'auth_email', 'created_at', 'expires_at', 'claimed_at'],
      app_settings: ['key', 'value'], workout_attendance: ['id', 'athlete_id', 'week_start_date', 'day_of_week', 'attending', 'updated_at', 'group_label', 'created_at'],
    },
    unique: { athletes: [['strava_athlete_id']] },
  });
  email = EMAIL; minted.length = 0; clearSessionCache();
  for (const [k, v] of Object.entries({
    ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'c', STRAVA_CLIENT_SECRET: 's', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 't', ADMIN_PASSWORD: 'pw',
  })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
    access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, expires_in: 3600, token_type: 'bearer', user: { email }, athlete: { id: S, firstname: 'Dana', lastname: 'Back' },
  })));
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

const KINDS: Array<[string, object, string?]> = [
  ['runner', {}], ['never approved', { approved: false }], ['approved null', { approved: null }], ['coach', { role: 'coach' }], ['admin', { role: 'admin' }], ['academy coach', { role: 'academy_coach' }],
  ['manager and admin by extra role', { extra_roles: ['academy_manager', 'admin'] }], ['super user flag', { is_super_user: true }], ['approver flag', { is_approver: true }],
  ['approver by address', { email: APPROVER }, APPROVER],
];

describe('a removed row', () => {
  it.each(KINDS)('%s: refused on a club route; no right at all on an exempt one', async (_n, over, as) => {
    if (as) email = as;
    add({ is_core_runner: true, ...over });
    db.tables.coaches.push({ id: 'c1', email, name: 'Old coach record', role: 'admin' });
    expect(await session()).toEqual(REFUSED);
    expect(await session('/api/auth/me')).toMatchObject({
      ok: true, user: { athleteId: ME, membership: 'inactive', role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false, canApprove: false, isCoreRunner: false },
    });
    expect((await requireStaffCaller(get('/api/public/x'))).denied?.status).toBe(403);
    // "View as" is an admin power: the header means nothing here.
    add({ id: DUP, email: 'other@example.test', status: 'active' });
    clearSessionCache();
    expect(await requireSession(get('/api/auth/me', { 'x-view-as': DUP }))).toMatchObject({ ok: true, user: { athleteId: ME } });
  });

  it('the refusal carries the code the web and the app know', async () => {
    add();
    const { denied } = await requireStaffCaller(get('/api/feed'));
    expect(denied!.status).toBe(403);
    expect(await denied!.json()).toEqual({ error: 'account-inactive', code: 'inactive' });
  });

  it('the refusal is logged once per session cache period, with the athlete id and nothing else', async () => {
    const r = add();
    vi.mocked(console.warn).mockClear();
    const lines = () => vi.mocked(console.warn).mock.calls.filter(([m]) => String(m).includes('removed member'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const req = get('/api/feed');
      await requireSession(get('/api/auth/me')); // open to a removed row: nothing refused, nothing logged
      expect(lines()).toEqual([]);
      for (let i = 0; i < 3; i++) expect(await requireSession(req)).toEqual(REFUSED);
      expect(lines()).toEqual([['[auth] removed member refused', { athleteId: ME }]]);
      vi.setSystemTime(Date.now() + 61_000);
      expect(await requireSession(req)).toEqual(REFUSED);
      expect(lines()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
    Object.assign(r, { status: 'invited', approved: false });
    expect((await session()).ok).toBe(false);
    expect(lines()).toHaveLength(2);
  });

  it('may still delete their own account: that exact path only', async () => {
    add({ approved: false });
    expect((await session('/api/account/delete')).ok).toBe(true);
    expect((await session('/api/account/delete-request')).ok).toBe(true);
    expect(await session('/api/account/delete/x')).toEqual(REFUSED);
    expect(await session('/api/account')).toEqual(REFUSED);
  });

  it('auth/me: "not active" and nothing else; the native gate still gets account_inactive', async () => {
    add({ role: 'admin', is_story_editor: true, is_super_user: true, approved: false });
    const r = await meRoute();
    expect(r).toMatchObject({ status: 200, body: { role: 'runner', membership: 'inactive', isSuper: false, canApprove: false, qualitySession: false, isClubManager: false } });
    expect(r.body).not.toHaveProperty('approved'); // false there draws "waiting for approval" in the app
    expect(await meRoute({ 'x-session-gate': '1', 'x-session-athlete': ME })).toEqual({ status: 401, body: { error: 'Account is not active', code: 'account_inactive' } });
  });

  it('resolve-role says removed, approved or not, coach record or not', async () => {
    const r = add({ role: 'coach' });
    db.tables.coaches.push({ id: 'c1', email, name: 'x', role: 'coach' });
    expect(await resolveRole()).toMatchObject({ removed: true });
    r.approved = false;
    expect(await resolveRole()).toMatchObject({ removed: true });
  });

  it('the photo routes know nobody, and a removed coach is not staff there', async () => {
    const r = add({ role: 'coach' });
    const { verifyRequest } = await import('@/lib/auth/verify');
    expect(await verifyRequest(new NextRequest(get('/api/photos')))).toBeNull();
    r.status = 'active';
    expect(await verifyRequest(new NextRequest(get('/api/photos')))).toMatchObject({ role: 'coach' });
  });

  it('an RSVP button from an old notification does nothing', async () => {
    const r = add();
    const { signActionToken, rsvpScope, ACTION_TOKEN_HEADER } = await import('@/lib/auth/action-token');
    const { POST } = await import('@/app/api/attendance/route');
    const tap = () => POST(post('/api/attendance', { athleteId: ME, weekStart: '2026-12-20', day: 2, attending: true }, { [ACTION_TOKEN_HEADER]: signActionToken(ME, rsvpScope('2026-12-20', 2))! }));
    expect((await tap()).status).toBe(403);
    expect(db.tables.workout_attendance).toEqual([]);
    r.status = 'active';
    expect((await tap()).status).toBe(200);
  });
});

describe('removed while the app connects Garmin: the credential is not kept', () => {
  const doors: Array<[string, () => Promise<Response>]> = [
    ['Garmin page', async () => (await import('@/app/api/me/data-sources/garmin/ticket/route')).POST(post('/api/me/data-sources/garmin/ticket', { ticket: 'ST-123456-abcdefghij-sso' }))],
    ['password', async () => (await import('@/app/api/me/data-sources/garmin/password/route')).POST(post('/api/me/data-sources/garmin/password', { email: 'g@example.test', password: 'p' }))],
  ];
  const answer = async (r: Response) => ({ status: r.status, body: await r.json() });
  beforeEach(() => { atGarmin = () => {}; afterConnect.length = 0; });

  it.each(doors)('%s: the same refusal as at the start, nothing written, nothing sent', async (_n, go) => {
    const r = add({ status: 'active' });
    atGarmin = () => { r.status = 'removed'; };
    const during = await answer(await go());
    expect(during).toMatchObject({ status: 403, body: { error: 'Account is not active' } });
    expect(r).toMatchObject({ status: 'removed', garmin_auth: null });
    expect(r.garmin_connected_at ?? null).toBeNull();
    expect(afterConnect).toEqual([]);
    clearSessionCache();
    expect(await answer(await go())).toEqual(during);
  });
  it.each(doors)('%s: an active member connects as before', async (_n, go) => {
    const r = add({ status: 'active' });
    expect(await answer(await go())).toMatchObject({ status: 200, body: { ok: true } });
    expect(r.garmin_auth).toBeTruthy();
    expect(afterConnect).toEqual([ME]);
  });
  it('Garmin page: somebody waiting for approval connects as before', async () => {
    const r = add({ status: 'invited', approved: false });
    expect((await doors[0][1]()).status).toBe(200);
    expect(r).toMatchObject({ status: 'invited', garmin_auth: expect.any(String) });
  });
  it('a row with no status, and a database without the connected-at columns: saved; a failed write still throws', async () => {
    const { storeGarminTokens } = await vi.importActual<typeof import('@/lib/data-sources/server')>('@/lib/data-sources/server');
    const r = add({ status: null });
    expect(await storeGarminTokens(db.client as never, ME, { t: 1 }, 'x', 'sso')).toBe('saved');
    const old = createMemoryDb({ schema: { athletes: ['id', 'status', 'garmin_auth', 'garmin_auth_failed_at'], app_settings: ['key', 'value'] } });
    old.tables.athletes.push({ id: ME, status: 'active', garmin_auth: null }, { id: DUP, status: 'removed', garmin_auth: null });
    expect(await storeGarminTokens(old.client as never, ME, { t: 1 }, 'x', 'sso')).toBe('saved');
    expect(await storeGarminTokens(old.client as never, DUP, { t: 1 }, 'x', 'sso')).toBe('removed');
    expect(old.tables.athletes.map((a) => !!a.garmin_auth)).toEqual([true, false]);
    const down = createMemoryDb({ schema: { athletes: ['id'], app_settings: ['key', 'value'] } });
    await expect(storeGarminTokens(down.client as never, ME, { t: 1 }, 'x', 'sso')).rejects.toBeTruthy();
    expect(r.garmin_auth).toBeTruthy();
  });
});

describe('no new session for a removed row', () => {
  const doors: Array<[string, () => Promise<number | string>, number | string]> = [
    ['device cookie', async () => (await silent()).status, 401],
    ['parked login / install key', async () => {
      const { challengeFor, newVerifier } = await import('@/lib/auth/login-handoff');
      const v = newVerifier();
      db.tables.login_handoffs.push({ challenge: await challengeFor(v), auth_email: email, claimed_at: null, expires_at: '2999-01-01T00:00:00Z' });
      const { POST } = await import('@/app/api/auth/claim-login/route');
      return (await POST(post('/x', { verifier: v }))).status;
    }, 404],
    ['native refresh', async () => {
      const { POST } = await import('@/app/api/native/auth/refresh/route');
      return (await POST(post('/x', { refresh_token: 'r' }, { 'x-forwarded-for': `${Math.random()}` }))).status;
    }, 401],
    ['staff password', async () => {
      const { POST } = await import('@/app/api/admin/login/route');
      return (await POST(post('/x', { email, password: 'pw' }))).status;
    }, 403],
    ['Strava', async () => (await stravaLogin()).replace(/^\/auth\/resolve.*/, 'in'), '/?strava=error&reason=account_inactive'],
  ];
  it.each(doors)('%s: refused; the same person active gets in', async (name, go, refused) => {
    const r = add({ role: 'coach', strava_athlete_id: S });
    const before = JSON.stringify(db.tables.athletes);
    expect(await go()).toBe(refused);
    expect(minted).toEqual([]);
    expect(JSON.stringify(db.tables.athletes)).toBe(before);
    r.status = 'active';
    expect(await go()).toBe(name === 'Strava' ? 'in' : 200);
  });

  it('native refresh: a check that hangs or fails lets the already rotated session through, within 2 s', async () => {
    const { POST } = await import('@/app/api/native/auth/refresh/route');
    const go = () => POST(post('/x', { refresh_token: 'r' }, { 'x-forwarded-for': `${Math.random()}` }));
    add();
    const real = db.client;
    const answer = async (then: (ok: unknown, bad?: (e: Error) => void) => void) => {
      const q: object = new Proxy({}, { get: (_t, k) => (k === 'then' ? then : () => q) });
      db = { ...db, client: { from: () => q } };
      const r = await go();
      db = { ...db, client: real };
      return { status: r.status, token: (await r.json()).refresh_token };
    };
    vi.useFakeTimers();
    try {
      let settled = false;
      const hung = answer(() => undefined).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(1900);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(settled).toBe(true);
      expect(await hung).toEqual({ status: 200, token: 'rt' });
    } finally { vi.useRealTimers(); }
    expect(await answer((_ok, bad) => bad?.(new Error('down')))).toEqual({ status: 200, token: 'rt' });
    expect((await go()).status).toBe(401);
  });

  it('the landing page says why, in the words of the blocked screen', async () => {
    const { loginErrorText } = await import('@/lib/auth/login-error');
    expect(loginErrorText('account_inactive', 'abc')).toEqual({ text: he.blocked.revokedBody, debug: null });
  });

  it('an unknown address or a failed read is not proof', async () => {
    const { isClosedLogin } = await import('@/lib/auth/closed-row');
    add();
    expect(await isClosedLogin(db.client, EMAIL)).toBe(true);
    expect(await isClosedLogin(db.client, 'nobody@example.test')).toBe(false);
    expect(await isClosedLogin({ from: () => { throw new Error('down'); } }, EMAIL)).toBe(false);
  });
});

describe('two rows for one person: the one still here wins', () => {
  // The removed duplicate is made as strong as the ranking allows: it holds the Strava id, the
  // credentials, a real address and a staff role. Older or newer than the living row.
  const AGES = ['2020-01-01T00:00:00Z', '2027-01-01T00:00:00Z'];
  const LIVING = [['active', true], ['invited', true], ['invited', false], ['disconnected', true], [null, null]] as const;
  it.each(LIVING.flatMap(([s, a]) => AGES.map((at) => [s, a, at] as const)))('Strava identity: living row %s / approved %s, removed one made %s', async (status, approved, at) => {
    email = STRAVA;
    add({ id: DUP, email: 'old@example.test', role: 'admin', strava_athlete_id: S, strava_auth: 'enc', garmin_auth: 'enc', created_at: at });
    const mine = add({ email: STRAVA, status, approved });
    expect(await session('/api/auth/me')).toMatchObject({ ok: true, user: { athleteId: ME, athleteStatus: status, isStaff: false } });
    expect((await meRoute()).body.membership).toBe(approved === false ? 'pending' : status === 'active' ? 'active' : 'inactive');
    expect((await silent()).status).toBe(200);
    expect(await stravaLogin()).toMatch(/^\/auth\/resolve/);
    const resolved = await resolveRole();
    expect(resolved).not.toHaveProperty('removed');
    expect(resolved.athlete.id).toBe(ME);
    expect(mine.strava_auth).toBeTruthy();
    expect(db.tables.athletes[0]).toMatchObject({ id: DUP, status: 'removed', strava_athlete_id: S, strava_auth: 'enc' });
  });

  it.each(AGES)('one address on two rows (removed one made %s)', async (at) => {
    add({ id: DUP, role: 'admin', created_at: at });
    const mine = add({ status: 'invited' });
    expect(await session()).toMatchObject({ ok: true, user: { athleteId: ME, isStaff: false } });
    expect((await resolveRole()).athlete.id).toBe(ME);
    mine.status = 'active';
    expect(await session()).toMatchObject({ ok: true, user: { athleteId: ME, membership: 'active' } });
  });
});

describe('everybody else is as before', () => {
  it.each([['disconnected', true], ['invited', true], ['invited', null], [null, null], ['paused', true], ['active', true]])('%s / approved %s: passes, staff keep their role', async (status, approved) => {
    add({ status, approved, role: 'coach' });
    expect(await session()).toMatchObject({ ok: true, user: { role: 'coach', isStaff: true, membership: 'active' } });
  });
  it('waiting for approval is still "pending"', async () => {
    add({ status: 'invited', approved: false });
    expect(await session()).toEqual({ ok: false, status: 403, error: 'pending_approval' });
  });
});

describe('the owner (his address is in the code, not on the row)', () => {
  it.each([['by email', SUPER_USER_EMAIL], ['by Strava', STRAVA]])('his own row removed by mistake, %s: still in, and can undo it', async (_n, as) => {
    email = as;
    const r = add({ email: SUPER_USER_EMAIL, strava_athlete_id: S });
    expect(await session()).toMatchObject({ ok: true, user: { isSuperUser: true, canApprove: true, membership: 'active', isStaff: false } });
    expect((await meRoute()).body).toMatchObject({ membership: 'active', isSuper: true });
    expect((await silent()).status).toBe(200);
    expect(await stravaLogin()).toMatch(/^\/auth\/resolve/);
    expect(r).toMatchObject({ status: 'removed', strava_auth: null });
    clearSessionCache();
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    expect((await POST(post('/api/admin/entry-queue/remove', { athleteId: ME, action: 'restore' }))).status).toBe(200);
    expect(r.status).toBe('active');
  });
});

describe('how long a removal takes', () => {
  it('a session resolved before it lives at most 60 seconds on a warm instance', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const r = add({ status: 'active' });
      const req = get('/api/feed');
      expect((await requireSession(req)).ok).toBe(true);
      r.status = 'removed';
      vi.setSystemTime(Date.now() + 59_000);
      expect((await requireSession(req)).ok).toBe(true);
      vi.setSystemTime(Date.now() + 2_000);
      expect(await requireSession(req)).toEqual(REFUSED);
    } finally {
      vi.useRealTimers();
    }
  });
});
