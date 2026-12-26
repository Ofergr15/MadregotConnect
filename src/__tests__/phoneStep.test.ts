// The new phone of staff waits for an approval (lib/auth/phone-step). Real requireSession and real routes on an in-memory
// DB; only the token check is a stub. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const COACH = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const RUNNER = '33333333-3333-4333-8333-333333333333';
const sid = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mail = (id: string) => `p${id[0]}@example.test`;

let db = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
const claimsOf = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
vi.mock('@/lib/auth/local-jwt', async (orig) => ({ ...(await orig<object>()), verifyAccessTokenLocally: async (t: string) => ({ kind: 'valid', email: claimsOf(t).email }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));

const { requireSession, clearSessionCache } = await import('@/lib/auth-session');
const { GET, POST } = await import('@/app/api/auth/phone/route');
const { POST: signOut } = await import('@/app/api/auth/sign-out/route');
const { GET: me } = await import('@/app/api/auth/me/route');

const SESSIONS = ['session_id', 'auth_user_id', 'auth_email_hash', 'athlete_id', 'way', 'device', 'created_at', 'approved_at', 'approved_by', 'ended_at', 'ended_by', 'id'];
const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'strava_enabled', 'data_source', 'avatar_url',
    'garmin_auth_failed_at', 'garmin_connected_at', 'garmin_connected_via', 'is_super_user', 'is_approver', 'is_core_runner', 'is_academy', 'is_story_editor', 'first_seen_at', 'last_seen_at', 'apple_sub', 'invite_token', 'onboarding_status', 'setup_progress'],
  coaches: ['id', 'email', 'name', 'role'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  sign_in_sessions: SESSIONS,
  sign_in_phone_requests: ['id', 'session_id', 'person_key', 'athlete_id', 'number', 'tries', 'admin_only', 'created_at', 'expires_at', 'closed_at', 'result', 'closed_by'],
};
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const req = (who: string, session: number | null, path: string, body?: unknown, h: Record<string, string> = {}) => new Request(`https://www.madregot.app${path}`, {
  method: body ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${b64({ alg: 'ES256' })}.${b64({ email: mail(who), sub: `u-${who}`, exp: Math.floor(Date.now() / 1000) + 3600, ...(session ? { session_id: sid(session) } : {}) })}.sig`, ...h },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const open = async (who: string, session: number | null, path = '/api/feed') => {
  clearSessionCache();
  const r = await requireSession(req(who, session, path));
  return r.ok ? 'open' : `${r.status} ${r.error}`;
};
const phone = async (who: string, session: number | null, body?: unknown, query = '') => {
  clearSessionCache();
  const r = await (body ? POST : GET)(req(who, session, `/api/auth/phone${query}`, body));
  return { status: r.status, body: await r.json() };
};
const signIn = (who: string, n: number, over: object = {}) => db.tables.sign_in_sessions.push({ session_id: sid(n), auth_user_id: `u-${who}`, auth_email_hash: 'h', athlete_id: who, way: 'apple', device: 'iphone', created_at: '2026-01-01', approved_at: null, ended_at: null, ...over });
const switches = (...features: string[]) => { db.tables.feature_enablements = features.map((feature, i) => ({ id: `f${i}`, feature, scope_type: 'club', scope_id: '*', enabled: true })); };
/** What the function in SIGNIN-2 does, in one step. */
type EndArgs = { p_session: string; p_by: string | null; p_admins: string[]; p_owner_only: boolean };
const endSignIn = (a: EndArgs) => {
  const all = db.tables.sign_in_sessions;
  const s = all.find((x) => x.session_id === a.p_session);
  if (!s) return 'not_found';
  if (s.approved_at && !s.ended_at) {
    if (a.p_owner_only) return 'owner_only';
    const another = all.some((o) => o !== s && a.p_admins.includes(o.athlete_id) && o.approved_at && !o.ended_at);
    if ((!s.athlete_id || a.p_admins.includes(s.athlete_id)) && !another) return 'last_admin_phone';
  }
  s.ended_at ??= 'now'; s.ended_by ??= a.p_by;
  for (const r of db.tables.sign_in_phone_requests) if (r.session_id === a.p_session && !r.closed_at) Object.assign(r, { closed_at: 'now', result: 'ended' });
  return 'ended';
};
const start = (o: Partial<MemoryDbOptions> = {}) => {
  db = createMemoryDb({ schema: SCHEMA, ...o });
  db.client.rpc = async (name: string, a: EndArgs) => (name === 'end_sign_in' ? { data: endSignIn(a), error: null } : { data: null, error: { code: 'PGRST202', message: name } });
  const person = (id: string, role: string) => ({ id, coach_id: COACH_ID, name: `Person ${role}`, email: mail(id), role, extra_roles: [], group_id: null, status: 'active', approved: true, created_at: '2026-01-01', is_super_user: false, is_approver: false, is_core_runner: false });
  db.tables.athletes.push(person(COACH, 'coach'), person(ADMIN, 'admin'), person(RUNNER, 'runner'));
  if (db.tables.feature_enablements) switches('staff_new_device_step', 'signin_ledger');
};
const WAITS = '403 pending_approval';
const APPROVED = { approved_at: '2026-01-02' };

beforeEach(() => {
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'k'.repeat(40), STAFF_PHONE_STEP: 'on', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  start();
});

describe('who waits', () => {
  it('without the server\'s setting: nobody, nothing more is read, and there is no such route', async () => {
    for (const v of ['', 'true', 'ON']) {
      vi.stubEnv('STAFF_PHONE_STEP', v);
      expect(await open(COACH, 1)).toBe('open');
      expect((await phone(COACH, 1)).status).toBe(404);
    }
    expect(db.log.filter((q) => /sign_in|feature_enablements/.test(q.table))).toEqual([]);
  });

  it('with either switch off: nobody', async () => {
    for (const on of [[], ['signin_ledger'], ['staff_new_device_step']]) { switches(...on); expect(await open(COACH, 1)).toBe('open'); }
  });

  it('staff wait until approved, and an ended phone is signed out; a runner never waits', async () => {
    signIn(COACH, 1); signIn(COACH, 2, APPROVED); signIn(COACH, 3, { ...APPROVED, ended_at: '2026-01-03' });
    expect(await open(COACH, 1)).toBe(WAITS);
    expect(await open(COACH, 2)).toBe('open');
    expect(await open(COACH, 3)).toBe('401 Invalid or expired session');
    expect(await open(RUNNER, 9)).toBe('open');
  });

  it('no row, or a token that names no session: waits, and is not signed out', async () => {
    expect(await open(COACH, 7)).toBe(WAITS);
    expect(await open(COACH, null)).toBe(WAITS);
  });

  it('only its own page is open while it waits', async () => {
    expect(await open(COACH, 1, '/api/auth/phone')).toBe('open');
    for (const p of ['/api/auth/phone/x', '/api/auth/me', '/api/account/delete']) expect(await open(COACH, 1, p)).toBe(WAITS);
  });

  it('a switch or a row that was not read: staff ask again (503), a runner goes on; no table yet: as if off', async () => {
    const failing = (table: string) => start({ fail: (q) => (q.table === table ? { code: '57014', message: 'timeout' } : null) });
    failing('feature_enablements');
    expect(await open(COACH, 1)).toMatch(/^503/);
    expect(await open(RUNNER, 1)).toBe('open');
    failing('sign_in_sessions');
    expect(await open(COACH, 1)).toMatch(/^503/);
    const { sign_in_sessions: _s, ...rest } = SCHEMA;
    start({ schema: rest });
    expect(await open(COACH, 1)).toBe('open');
  });

  it('auth/me: the app gets the 403 it knows, the web its waiting page and no right', async () => {
    clearSessionCache();
    expect((await me(req(COACH, 1, '/api/auth/me', undefined, { 'x-session-gate': '1' }))).status).toBe(403);
    const web = await me(req(COACH, 1, '/api/auth/me'));
    expect(web.status).toBe(200);
    expect(await web.json()).toMatchObject({ role: 'runner', roles: ['runner'], membership: 'pending', approved: false, isSuper: false, canApprove: false });
  });
});

describe('the approval', () => {
  const ask = (who = COACH, n = 1) => phone(who, n, { action: 'ask' });
  const waiting = async (who: string, n: number) => (await phone(who, n)).body.waiting as Array<Record<string, unknown>>;

  it('asks, is approved with the number from an approved phone, and opens at once', async () => {
    signIn(COACH, 2, APPROVED);
    const asked = await ask();
    expect(asked).toMatchObject({ status: 200, body: { state: 'waiting', adminOnly: false } });
    expect(asked.body.number).toBeGreaterThanOrEqual(10); expect(asked.body.number).toBeLessThanOrEqual(99);
    expect(db.tables.sign_in_sessions.find((s) => s.session_id === sid(1))).toMatchObject({ athlete_id: COACH, way: 'not_recorded' });
    expect(await open(COACH, 1)).toBe(WAITS);               // the row alone opens nothing
    expect((await ask()).body.number).toBe(asked.body.number);
    const [w] = await waiting(COACH, 2);
    expect(w).toMatchObject({ name: 'Person coach', own: true });
    expect(w).not.toHaveProperty('number');
    expect(await phone(COACH, 2, { action: 'approve', id: w.id, number: String(asked.body.number) })).toEqual({ status: 200, body: { ok: true } });
    expect(await open(COACH, 1)).toBe('open');
    expect((await phone(COACH, 2, { action: 'approve', id: w.id, number: asked.body.number })).status).toBe(409);
  });

  it('three wrong numbers end it; the right one does not help after that', async () => {
    signIn(COACH, 2, APPROVED);
    const right = (await ask()).body.number as number;
    const [w] = await waiting(COACH, 2);
    const wrong = right === 10 ? 11 : 10;
    for (const left of [2, 1, 0]) expect(await phone(COACH, 2, { action: 'approve', id: w.id, number: wrong })).toMatchObject({ status: 400, body: { code: 'wrong_number', left } });
    expect((await phone(COACH, 2, { action: 'approve', id: w.id, number: right })).status).toBe(409);
    expect(await open(COACH, 1)).toBe(WAITS);
  });

  it('a waiting phone, one never approved, and a runner approve nothing', async () => {
    signIn(ADMIN, 5); signIn(RUNNER, 6);
    const number = (await ask()).body.number;
    const id = db.tables.sign_in_phone_requests[0].id;
    for (const [who, n] of [[COACH, 1], [COACH, 3], [ADMIN, 5], [RUNNER, 6]] as const) expect((await phone(who, n, { action: 'approve', id, number })).status).toBe(403);
    Object.assign(db.tables.sign_in_sessions.find((s) => s.session_id === sid(6))!, APPROVED);
    expect((await phone(RUNNER, 6, { action: 'approve', id, number })).status).toBe(409);   // as one that is not there
    expect(await waiting(RUNNER, 6)).toEqual([]);
    expect(await open(COACH, 1)).toBe(WAITS);
  });

  it('one request at a time; an old one makes room; declined = that sign-in is ended, and the next phone asks', async () => {
    signIn(COACH, 2, APPROVED);
    await ask();
    expect(await ask(COACH, 3)).toMatchObject({ status: 409, body: { code: 'another_phone_waits' } });
    db.tables.sign_in_phone_requests[0].expires_at = '2026-01-01';
    expect((await ask(COACH, 3)).status).toBe(200);
    const [w] = await waiting(COACH, 2);
    expect((await phone(COACH, 2, { action: 'decline', id: w.id })).status).toBe(200);
    expect(w.signInId).toBe(sid(3));
    expect(await open(COACH, 3)).toMatch(/^401/);
    expect((await ask(COACH, 3)).status).toBe(401);
    expect(await open(COACH, 2)).toBe('open');
    expect((await ask(COACH, 4)).body).toMatchObject({ state: 'waiting', adminOnly: false });
  });

  it('a decline whose second write failed is finished by declining again', async () => {
    let failing = false;
    start({ fail: (q) => (failing && q.table === 'sign_in_phone_requests' && q.op === 'update' ? { code: '57014', message: 'timeout' } : null) });
    signIn(COACH, 2, APPROVED);
    await ask();
    const [w] = await waiting(COACH, 2);
    failing = true;
    expect((await phone(COACH, 2, { action: 'decline', id: w.id })).status).toBe(503);
    failing = false;
    expect((await phone(COACH, 2, { action: 'decline', id: w.id })).status).toBe(200);
    expect(db.tables.sign_in_phone_requests[0].result).toBe('declined');
  });

  it('from the fourth of one sign-in in an hour only another person, an admin, answers; after ten it asks no more', async () => {
    signIn(COACH, 2, APPROVED); signIn(ADMIN, 5, APPROVED);
    const closeAll = () => db.tables.sign_in_phone_requests.forEach((r) => { r.closed_at = 'x'; });
    for (let i = 0; i < 3; i++) { expect((await ask()).body.adminOnly).toBe(false); closeAll(); }
    const fourth = await ask();
    expect(fourth.body.adminOnly).toBe(true);
    const id = db.tables.sign_in_phone_requests[3].id;
    expect((await phone(COACH, 2, { action: 'approve', id, number: fourth.body.number })).status).toBe(403);
    expect(db.tables.sign_in_phone_requests[3].tries).toBe(0);
    expect((await phone(ADMIN, 5, { action: 'approve', id, number: fourth.body.number })).status).toBe(200);
    expect(await open(COACH, 1)).toBe('open');
    for (let i = 0; i < 10; i++) { expect((await ask(COACH, 4)).status).toBe(200); closeAll(); }
    expect((await ask(COACH, 4)).status).toBe(429);
    expect((await ask(COACH, 6)).body).toMatchObject({ state: 'waiting', adminOnly: false });   // another phone has its own count
  });

  it('the list and the end of a phone: one\'s own, or anybody\'s for an admin', async () => {
    signIn(COACH, 2, APPROVED); signIn(COACH, 3, APPROVED); signIn(COACH, 4); signIn(ADMIN, 5, APPROVED);
    const list = await phone(COACH, 2, undefined, '?phones=1');
    expect(list.body.phones.map((p: { id: string; current: boolean }) => [p.id, p.current]).sort()).toEqual([[sid(2), true], [sid(3), false]]);
    expect((await phone(COACH, 2, undefined, `?phones=1&athleteId=${ADMIN}`)).status).toBe(403);
    expect((await phone(ADMIN, 5, undefined, `?phones=1&athleteId=${COACH}`)).body.phones).toHaveLength(2);
    expect((await phone(COACH, 2, { action: 'end', id: sid(5) })).status).toBe(404);
    expect((await phone(COACH, 2, { action: 'end', id: sid(3) })).status).toBe(200);
    expect(await open(COACH, 3)).toMatch(/^401/);
    expect((await phone(ADMIN, 5, { action: 'end', id: sid(2) })).status).toBe(200);
    expect(await open(COACH, 2)).toMatch(/^401/);
  });

  it.each(['decline', 'end'])('the fourth is in the person\'s own list, marked for an admin, and they may still %s it', async (action) => {
    signIn(COACH, 2, APPROVED);
    for (let i = 0; i < 3; i++) { await ask(); db.tables.sign_in_phone_requests[i].closed_at = 'x'; }
    const { number } = (await ask()).body;
    const [w] = await waiting(COACH, 2);
    expect(w).toMatchObject({ own: true, adminOnly: true, signInId: sid(1) });
    expect(w).not.toHaveProperty('number');
    expect(await phone(COACH, 2, { action: 'approve', id: w.id, number })).toMatchObject({ status: 403, body: { code: 'admin_only' } });
    expect(await open(COACH, 1)).toBe(WAITS);
    expect((await phone(COACH, 2, { action, id: action === 'end' ? w.signInId : w.id })).status).toBe(200);
    expect(await open(COACH, 1)).toMatch(/^401/);
    expect((await ask(COACH, 3)).body).toMatchObject({ state: 'waiting', adminOnly: false });
  });

  it('an admin does not approve their own fourth either', async () => {
    signIn(ADMIN, 5, APPROVED);
    for (let i = 0; i < 3; i++) { await ask(ADMIN, 6); db.tables.sign_in_phone_requests[i].closed_at = 'x'; }
    const { number } = (await ask(ADMIN, 6)).body;
    const [w] = await waiting(ADMIN, 5);
    expect((await phone(ADMIN, 5, { action: 'approve', id: w.id, number })).status).toBe(403);
    expect((await phone(ADMIN, 5, { action: 'decline', id: w.id })).status).toBe(200);
  });

  it('thirty in an hour from all new phones of one person: no more are asked, and an approved phone works as always', async () => {
    signIn(COACH, 2, APPROVED); signIn(COACH, 3, APPROVED); signIn(ADMIN, 5, APPROVED);
    for (let i = 0; i < 30; i++) db.tables.sign_in_phone_requests.push({ id: `r${i}`, session_id: sid(50 + i), person_key: `athlete:${COACH}`, created_at: new Date().toISOString(), closed_at: 'x' });
    expect((await ask()).status).toBe(429);
    expect(await open(COACH, 2)).toBe('open');
    expect((await phone(COACH, 2)).body.canApprove).toBe(true);
    expect((await phone(COACH, 2, { action: 'end', id: sid(3) })).status).toBe(200);
  });

  it('the last approved phone among the admins is not ended, also when two arrive together', async () => {
    signIn(COACH, 2, APPROVED); signIn(ADMIN, 5, APPROVED);
    const last = await phone(ADMIN, 5, { action: 'end', id: sid(5) });
    expect(last).toMatchObject({ status: 409, body: { code: 'last_admin_phone' } });
    expect(last.body.message.he).toMatch(/[א-ת]/);
    expect(await open(ADMIN, 5)).toBe('open');
    signIn(ADMIN, 6, APPROVED);
    clearSessionCache();
    const both = await Promise.all([5, 6].map((n) => POST(req(ADMIN, n, '/api/auth/phone', { action: 'end', id: sid(n) }))));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(db.tables.sign_in_sessions.filter((s) => s.athlete_id === ADMIN && !s.ended_at)).toHaveLength(1);
  });

  it('a removed admin does not count as one that is left', async () => {
    signIn(ADMIN, 5, APPROVED); signIn(COACH, 2, APPROVED);
    for (const over of [{ role: 'admin' }, { is_super_user: true }]) {
      Object.assign(db.tables.athletes[0], { status: 'removed', ...over });
      expect((await phone(ADMIN, 5, { action: 'end', id: sid(5) })).status).toBe(409);
    }
    db.tables.athletes[0].status = 'active';
    expect((await phone(ADMIN, 5, { action: 'end', id: sid(5) })).status).toBe(200);
  });

  it('an approved phone of the owner is ended by the owner only', async () => {
    db.tables.athletes[0].is_super_user = true;
    signIn(COACH, 2, APPROVED); signIn(COACH, 3, APPROVED); signIn(ADMIN, 5, APPROVED);
    const other = await phone(ADMIN, 5, { action: 'end', id: sid(3) });
    expect(other).toMatchObject({ status: 403, body: { code: 'owner_only' } });
    expect(other.body.message.he).toMatch(/[א-ת]/);
    expect(await open(COACH, 3)).toBe('open');
    expect((await phone(COACH, 2, { action: 'end', id: sid(3) })).status).toBe(200);
  });

  it('an admin ends a waiting sign-in by the id in the list, and its request goes with it', async () => {
    signIn(ADMIN, 5, APPROVED);
    await ask();
    const [w] = await waiting(ADMIN, 5);
    expect((await phone(ADMIN, 5, { action: 'end', id: w.signInId })).status).toBe(200);
    expect(await open(COACH, 1)).toMatch(/^401/);
    expect((await ask(COACH, 3)).status).toBe(200);
  });

  it('a failed read or write says "try again", and anything else asked is refused', async () => {
    expect((await phone(COACH, 1, { action: 'approve', id: 'x', number: 12 })).status).toBe(400);
    expect((await phone(COACH, 1, { action: 'other' })).status).toBe(400);
    start({ fail: (q) => (q.table === 'sign_in_phone_requests' ? { code: '57014', message: 'timeout' } : null) });
    expect((await ask()).status).toBe(503);
  });
});

describe('signing out', () => {
  const leave = async (r: Request) => { clearSessionCache(); const res = await signOut(r); return [res.status, await res.json(), res.headers.get('set-cookie')]; };
  const bare = () => new Request('https://www.madregot.app/api/auth/sign-out', { method: 'POST' });
  const ended = () => db.tables.sign_in_sessions.filter((s) => s.ended_at).map((s) => s.session_id);

  it('ends every phone of that account and its open request, and nobody else\'s; it is no longer the one that is left', async () => {
    signIn(ADMIN, 5, APPROVED); signIn(COACH, 2, APPROVED); signIn(COACH, 3, APPROVED);
    db.tables.athletes[0].role = 'admin';
    await phone(COACH, 1, { action: 'ask' });
    expect(await leave(req(COACH, 2, '/api/auth/sign-out', {}))).toEqual(await leave(bare()));
    expect(ended().sort()).toEqual([sid(1), sid(2), sid(3)]);
    expect(db.tables.sign_in_phone_requests[0].result).toBe('ended');
    expect((await phone(ADMIN, 5, { action: 'end', id: sid(5) })).body.code).toBe('last_admin_phone');
  });

  it('a phone that waits may sign out; with no token nothing is written', async () => {
    signIn(COACH, 1); signIn(ADMIN, 5, APPROVED);
    await leave(bare());
    expect(ended()).toEqual([]);
    await leave(req(COACH, 1, '/api/auth/sign-out', {}));
    expect(ended()).toEqual([sid(1)]);
  });

  it('without the server\'s setting nothing is read or written, and a failed write changes no answer', async () => {
    const as = await leave(bare());
    start({ fail: (q) => (q.table === 'sign_in_sessions' && q.op === 'update' ? { code: '57014', message: 'timeout' } : null) });
    signIn(COACH, 2, APPROVED);
    expect(await leave(req(COACH, 2, '/api/auth/sign-out', {}))).toEqual(as);
    vi.stubEnv('STAFF_PHONE_STEP', '');
    db.log.length = 0;
    expect(await leave(req(COACH, 2, '/api/auth/sign-out', {}))).toEqual(as);
    expect(db.log).toEqual([]);
  });
});

describe('the key of the hourly check', () => {
  const KEY = 'c'.repeat(40);
  const ask = async (path: string, key = KEY, method = 'GET') => {
    clearSessionCache();
    const r = await requireSession(new Request(`https://www.madregot.app${path}`, { method, headers: { authorization: `Bearer check_${key}` } }));
    return r.ok ? r.user : r.status;
  };
  it('reads its few pages as its own account, with no special mark', async () => {
    vi.stubEnv('SITE_CHECK_KEY', KEY); vi.stubEnv('SITE_CHECK_ATHLETE_ID', COACH);
    Object.assign(db.tables.athletes[0], { is_super_user: true, is_approver: true });
    for (const p of ['/api/auth/me', '/api/feed', '/api/dashboard/weekly', '/api/plan-builder/weeks/2026-01-04']) expect(await ask(p)).toMatchObject({ athleteId: COACH, isSuperUser: false, canApprove: false });
    for (const p of ['/api/athletes', '/api/feed/x', '/api/plan-builder/weeks/x', '/api/auth/phone']) expect(await ask(p)).toBe(403);
    expect(await ask('/api/feed', KEY, 'POST')).toBe(403);
    db.tables.athletes[0].status = 'removed';
    expect(await ask('/api/feed')).toBe(403);
  });
  it('a wrong key, a short one or no setting: not a key at all', async () => {
    const { siteCheckAccount } = await import('@/lib/auth/site-check');
    const at = (key: string) => siteCheckAccount(`check_${key}`, 'GET', '/api/feed');
    vi.stubEnv('SITE_CHECK_KEY', ''); expect(at(KEY)).toBeNull();
    vi.stubEnv('SITE_CHECK_ATHLETE_ID', COACH); vi.stubEnv('SITE_CHECK_KEY', 'short');
    expect(at('short')).toBeNull();
    vi.stubEnv('SITE_CHECK_KEY', KEY);
    expect(at('d'.repeat(40))).toBeNull(); expect(at(`${KEY}x`)).toBeNull(); expect(at('')).toBeNull();
    expect(at(KEY)).toBe(COACH);
  });
});
