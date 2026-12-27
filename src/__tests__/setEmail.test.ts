// B16 (`member_set_email`): a member with only the made-up Strava address gives a real one, proven by a code. Real route and
// real requireAthlete on an in-memory DB; the token check and the mail are stubs. FIXTURE people only, nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const strava = (n: number) => `strava_${n}@strava.madregot.local`;
const NEW = 'new_one@example.test';
let db = createMemoryDb({ schema: {} });
let email = strava(7);
const SID = '33333333-3333-4333-8333-333333333333';
let notices: Array<{ athleteId: string; kind: string; url: string; category?: string; copy: (l: 'he' | 'en') => { title: string; body: string } }> = [];
let codes: Array<{ email: string; code: string; toSave?: boolean; name?: string; unknownAddress?: boolean }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
vi.mock('@/lib/auth/local-jwt', async (orig) => ({ ...(await orig<object>()), verifyAccessTokenLocally: async () => ({ kind: 'valid', email }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
const later: Array<() => unknown> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (f: () => unknown) => { later.push(f); } }));
vi.mock('@/lib/email', () => ({ notifyLoginCode: async (o: (typeof codes)[number]) => { codes.push(o); return { ok: true, status: 'sent' }; }, notifyAdminJoinCodeLoad: async () => ({ ok: true }) }));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async (o: (typeof notices)[number]) => { notices.push(o); return { subscriptions: 1, delivered: 1 }; } }));
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), grantsToChange: async () => ({}) }));
vi.mock('@/lib/club-numbers/access', async (orig) => ({ ...(await orig<object>()), clubManagersToChange: async () => [] }));

const ways: string[] = [];
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async (_a: unknown, _e: string, _m: unknown, made: { way: string }) => { ways.push(made.way); return { session: { access_token: 'a', refresh_token: 'r' }, user: { id: 'u' }, error: null }; } }));

const { requireSession, clearSessionCache } = await import('@/lib/auth-session');
const { GET, POST } = await import('@/app/api/me/email/route');

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'is_super_user', 'is_approver', 'is_core_runner', 'is_academy', 'is_story_editor', 'birth_date', 'is_youth', 'data_source', 'strava_last_sync_at', 'strava_auth_failed_at', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'garmin_connected_at', 'garmin_connected_via', 'strava_connected_at'],
  coaches: ['id', 'email', 'name', 'role'], signup_requests: ['id', 'email', 'status'], login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  sign_in_sessions: ['session_id', 'athlete_id', 'way', 'created_at', 'ended_at'], onboarding_events: ['id', 'step', 'athlete_id', 'device', 'app_version', 'meta', 'created_at'],
};
const add = (id: string, n: number | null, over: object = {}) => db.tables.athletes.push({
  id, coach_id: COACH_ID, name: 'Test Person', email: strava(n ?? 0), role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: true, created_at: '2026-01-01', strava_athlete_id: n, is_super_user: false, is_approver: false, is_core_runner: false, is_story_editor: false, birth_date: '1990-01-01', is_youth: false, ...over,
});
const turnOn = (athlete?: string) => { db.tables.feature_enablements = [{ id: 'f', feature: 'member_set_email', scope_type: athlete ? 'athlete' : 'club', scope_id: athlete ?? '*', enabled: true }, { id: 'l', feature: 'signin_ledger', scope_type: 'club', scope_id: '*', enabled: true }]; };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const signedIn = (over: object = {}) => { db.tables.sign_in_sessions = [{ session_id: SID, athlete_id: ME, way: 'strava', created_at: ago(1), ended_at: null, ...over }]; };
const added = () => db.tables.onboarding_events.filter((e) => e.step === 'email_added');
const start = (o: Partial<MemoryDbOptions> = {}) => {
  db = createMemoryDb({ schema: SCHEMA, unique: { athletes: [['email']] }, defaults: { login_codes: () => ({ attempts: 0 }) }, ...o });
  add(ME, 7); turnOn(); signedIn();
};
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const req = (body?: unknown, h: Record<string, string> = {}) => new Request('https://www.madregot.app/api/me/email', {
  method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}),
  headers: { authorization: `Bearer ${b64({ alg: 'ES256' })}.${b64({ email, session_id: SID, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`, ...h },
});
const call = async (body?: unknown, h?: Record<string, string>) => {
  clearSessionCache();
  const r = await (body ? POST : GET)(req(body, h));
  const out = { status: r.status, body: await r.json() };
  for (const f of later.splice(0)) await f();
  return out;
};
const send = (to = NEW) => call({ action: 'send', email: to });
const verify = (code: string, to = NEW) => call({ action: 'verify', email: to, code });
const last = () => codes[codes.length - 1].code;
const wrong = () => (last() === '000000' ? '111111' : '000000');
const myEmail = () => db.tables.athletes.find((a) => a.id === ME)!.email;
const code = (c: string) => ({ error: c, code: c });

beforeEach(() => {
  email = strava(7); codes = []; notices = []; later.length = 0;
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'k'.repeat(40), NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  start();
});

describe('off', () => {
  it('answers as a path that does not exist, signed in or not, and reads nothing but the switch', async () => {
    const { GET: unknown } = await import('@/app/api/[[...unknown]]/route');
    const none = { status: 404, body: await unknown().json() };
    db.tables.feature_enablements = [];
    expect(await call()).toEqual(none);
    expect(await send()).toEqual(none);
    expect(await call({ action: 'send', email: NEW }, { authorization: '' })).toEqual(none);
    expect([...new Set(db.log.map((q) => q.table))]).toEqual(['feature_enablements']);
    turnOn(OTHER);
    expect(await send()).toEqual(none);
    start({ fail: (q) => (q.table === 'feature_enablements' ? { code: '57014', message: 'timeout' } : null) });
    expect(await send()).toEqual(none);
    expect(codes).toEqual([]);
  });
});

describe('a new address', () => {
  it('is saved only with the right code, in small letters, and the present sign-in goes on', async () => {
    expect((await call()).body).toEqual({ state: 'can_set', email: null, freshSignIn: true });
    expect(await send(' New_One@Example.test ')).toEqual({ status: 200, body: { ok: true } });
    expect(codes).toMatchObject([{ email: NEW, toSave: true, unknownAddress: true }]);
    expect(codes[0].name).toBeUndefined();
    expect(myEmail()).toBe(strava(7));
    expect(await verify(wrong())).toEqual({ status: 400, body: code('wrong_code') });
    expect(myEmail()).toBe(strava(7));
    expect(await verify(last())).toEqual({ status: 200, body: { ok: true, email: NEW } });
    expect(myEmail()).toBe(NEW);
    expect(db.tables.login_codes).toEqual([]);
    clearSessionCache();
    expect(await requireSession(new Request('https://www.madregot.app/api/feed', { headers: req().headers }))).toMatchObject({ ok: true, user: { athleteId: ME } });
    expect((await call()).body).toEqual({ state: 'has_address', email: NEW, freshSignIn: false });
    expect((await send('again@example.test')).body).toEqual(code('has_address'));
  });

  it('the address is not stored before it is proven, and the code is no sign-in code', async () => {
    const { checkCode } = await import('@/lib/join-flow/codes');
    await send();
    expect(JSON.stringify(db.tables.login_codes)).not.toContain('example.test');
    expect(await checkCode(db.client, NEW, last())).toBe('wrong');
    expect(db.tables.login_codes[0].attempts).toBe(0);
  });

  it('a code is for the member who asked and the address they asked for', async () => {
    add(OTHER, 8);
    await send();
    expect((await verify(last(), 'else@example.test')).body).toEqual(code('wrong_code'));
    email = strava(8); signedIn({ athlete_id: OTHER });
    expect((await verify(last())).body).toEqual(code('wrong_code'));
    expect(db.tables.athletes.map((a) => a.email)).toEqual([strava(7), strava(8)]);
  });

  it('five wrong tries end the code; an expired one is wrong too', async () => {
    await send();
    for (let i = 0; i < 5; i++) await verify(wrong());
    expect((await verify(last())).body).toEqual(code('wrong_code'));
    await send();
    db.tables.login_codes.forEach((c) => { c.expires_at = new Date(Date.now() - 1000).toISOString(); });
    expect((await verify(last())).body).toEqual(code('wrong_code'));
    expect(myEmail()).toBe(strava(7));
  });

  it('refuses what is not an address', async () => {
    for (const bad of ['', 'x', 'a*b@example.test', 'a@b.test,c@d.test', strava(9), `deleted+${ME}@invalid`, `\u200fnew_one@example.test`, `new_one@example.test\u200e`, 'new\u05d0@example.test']) expect((await send(bad)).body).toEqual(code('invalid_email'));
    expect((await call({ action: 'other', email: NEW })).body).toEqual(code('bad_request'));
    expect(codes).toEqual([]);
  });
});

describe('an address that is somebody\'s', () => {
  const uses: Array<[string, string, () => void]> = [
    ['a member', NEW, () => add(OTHER, 8, { email: NEW })],
    ['a member, in other letters', NEW, () => add(OTHER, 8, { email: 'New_One@example.test' })],
    ['a removed member', NEW, () => add(OTHER, 8, { email: NEW, status: 'removed' })],
    ['old staff', NEW, () => db.tables.coaches.push({ id: 'c', email: NEW })],
    ['somebody waiting to join', NEW, () => db.tables.signup_requests.push({ id: 's', email: NEW, status: 'pending' })],
    ['the owner', SUPER_USER_EMAIL, () => {}],
  ];
  it.each(uses)('%s: sending says and does the same; only the right code tells; nothing moves', async (_n, address, seed) => {
    const free = await send('free@example.test');
    const writes = () => db.log.filter((q) => q.op !== 'select').map((q) => q.table);
    seed();
    const before = JSON.stringify(db.tables.athletes);
    db.log.length = 0;
    expect(await send(address)).toEqual(free);
    expect(writes()).toEqual(['login_codes']);
    expect(codes).toHaveLength(2);
    expect((await verify(wrong(), address)).body).toEqual(code('wrong_code'));
    expect(await verify(last(), address)).toEqual({ status: 409, body: code('address_in_use') });
    expect(JSON.stringify(db.tables.athletes)).toBe(before);
  });

  it('taken in the very moment of saving: refused by the database', async () => {
    start({ fail: (q) => (q.table === 'athletes' && q.op === 'update' ? { code: '23505', message: 'duplicate' } : null) });
    await send();
    expect(await verify(last())).toEqual({ status: 409, body: code('address_in_use') });
  });
});

describe('who may not', () => {
  it.each([['coach', { role: 'coach' }], ['academy manager', { extra_roles: ['academy_manager'] }], ['owner flag', { is_super_user: true }], ['approver', { is_approver: true }], ['story editor', { is_story_editor: true }]])('%s', async (_n, over) => {
    Object.assign(db.tables.athletes[0], over);
    expect((await call()).body.state).toBe('staff');
    expect(await send()).toEqual({ status: 403, body: code('staff_not_here') });
    expect(codes).toEqual([]);
  });

  it('a real address stays; and no Strava account on the row means the sign-in would be lost', async () => {
    db.tables.athletes[0].strava_athlete_id = null;
    expect(await send()).toEqual({ status: 409, body: code('needs_strava') });
    Object.assign(db.tables.athletes[0], { email: 'old@example.test', strava_athlete_id: 7 });
    expect(await send()).toEqual({ status: 409, body: code('has_address') });
    email = 'old@example.test';
    expect((await send()).body).toEqual(code('has_address'));
    expect(myEmail()).toBe('old@example.test');
  });

  it('staff made or Strava taken off between the code and the saving', async () => {
    await send();
    db.tables.athletes[0].role = 'coach';
    expect((await verify(last())).body).toEqual(code('staff_not_here'));
    Object.assign(db.tables.athletes[0], { role: 'runner', strava_athlete_id: null });
    expect((await verify(last())).body).toEqual(code('needs_strava'));
    expect(myEmail()).toBe(strava(7));
  });

  it('removed, waiting, or not signed in', async () => {
    db.tables.athletes[0].status = 'removed';
    expect((await send()).status).toBe(403);
    Object.assign(db.tables.athletes[0], { status: 'invited', approved: false });
    expect((await send()).status).toBe(403);
    expect((await call({ action: 'send', email: NEW }, { authorization: '' })).status).toBe(401);
    expect(codes).toEqual([]);
  });

  it('nobody while viewing as somebody else', async () => {
    add(OTHER, 8, { role: 'admin' }); email = strava(8);
    expect((await call(undefined, { 'x-view-as': ME })).status).toBe(403);
    expect((await call({ action: 'send', email: NEW }, { 'x-view-as': ME })).status).toBe(403);
  });
});

describe('limits', () => {
  it('three sends in a quarter of an hour and ten a day, over all addresses', async () => {
    for (let i = 0; i < 3; i++) expect((await send(`a${i}@example.test`)).status).toBe(200);
    expect(await send('a4@example.test')).toEqual({ status: 429, body: code('too_many') });
    expect(codes).toHaveLength(3);
    const earlier = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    db.tables.login_codes.forEach((c) => { c.created_at = earlier(20); });
    expect((await send()).status).toBe(200);
    for (let i = 0; i < 6; i++) db.tables.login_codes.push({ ...db.tables.login_codes[0], id: `x${i}`, created_at: earlier(100) });
    db.tables.login_codes.forEach((c) => { c.created_at = earlier(100); });
    expect((await send()).status).toBe(429);
  });

  it('many at once do not all pass', async () => {
    clearSessionCache();
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => POST(req({ action: 'send', email: `b${i}@example.test` }))));
    expect(all.filter((r) => r.status === 200).length).toBeLessThanOrEqual(3);
  });

  it('five codes a day to one address, over all members; the sixth goes nowhere and nobody is told', async () => {
    const free = await send();
    const [mine] = db.tables.login_codes;
    for (let i = 0; i < 4; i++) db.tables.login_codes.push({ ...mine, id: `d${i}`, email: String(mine.email).replace(ME, OTHER), created_at: ago(60 + i) });
    expect(await send()).toEqual(free);
    expect(codes).toHaveLength(1);
  });

  it('an address that had its codes is not mailed again, and the answer does not say so', async () => {
    const free = await send('free@example.test');
    for (let i = 0; i < 3; i++) db.tables.login_codes.push({ id: `s${i}`, email: NEW, code_hash: 'h', attempts: 0, expires_at: '2030-01-01', created_at: new Date().toISOString() });
    expect(await send()).toEqual(free);
    expect(codes).toHaveLength(1);
    expect(db.tables.login_codes.filter((c) => c.email === NEW).every((c) => c.attempts === 0)).toBe(true);
  });

  it('a read or write that failed is "try again", and nothing is saved', async () => {
    await send();
    for (const table of ['login_codes', 'signup_requests', 'coaches']) {
      let on = false;
      const kept = db.tables;
      start({ fail: (q) => (on && q.table === table ? { code: '57014', message: 'timeout' } : null) });
      Object.assign(db.tables, kept);
      on = true;
      expect((await verify(last())).status, table).toBe(503);
      expect(myEmail()).toBe(strava(7));
    }
    vi.stubEnv('ENCRYPTION_KEY', '');
    expect((await send()).status).toBe(503);
  });
});

describe('a fresh sign-in with Strava', () => {
  const stale = { status: 403, body: code('needs_fresh_signin') };
  it.each([
    ['ten minutes ago', { created_at: ago(11) }], ['a remembered browser', { way: 'remembered_browser' }], ['a parked login that is not from Strava', { way: 'parked_login' }],
    ['a code from a mail', { way: 'email_code' }], ['somebody else\'s', { athlete_id: OTHER }], ['ended', { ended_at: ago(0) }], ['collected by the app, too old', { way: 'strava_parked', created_at: ago(9) }], ['no time', { created_at: 'x' }],
  ])('%s: neither a code nor the saving', async (_n, over) => {
    await send();
    signedIn(over);
    expect(await verify(last())).toEqual(stale);
    expect(await send()).toEqual(stale);
    expect((await call()).body).toEqual({ state: 'can_set', email: null, freshSignIn: false });
    expect(codes).toHaveLength(1);
    expect(myEmail()).toBe(strava(7));
  });

  it('collected by the app just now is one; no row is not; not read is "try again"', async () => {
    signedIn({ way: 'strava_parked' });
    expect((await send()).status).toBe(200);
    db.tables.sign_in_sessions = [];
    expect(await send()).toEqual(stale);
    start({ fail: (q) => (q.table === 'sign_in_sessions' ? { code: '57014', message: 'timeout' } : null) });
    expect((await send()).status).toBe(503);
    expect((await call()).status).toBe(503);
  });

  it('sign-ins are not recorded for this member, or there is no table: not available, on every action', async () => {
    const none = async () => {
      expect((await call()).body).toEqual({ state: 'not_available', email: null, freshSignIn: false });
      for (const r of [await send(), await verify('123456')]) expect(r).toEqual({ status: 403, body: code('not_available') });
    };
    db.tables.feature_enablements.pop();
    await none();
    const { sign_in_sessions: _s, ...rest } = SCHEMA;
    db = createMemoryDb({ schema: rest }); add(ME, 7); turnOn();
    await none();
  });

  it('what the app collected says Strava only when Strava parked it a moment ago', async () => {
    const { challengeFor, newVerifier } = await import('@/lib/auth/login-handoff');
    const { POST: claim } = await import('@/app/api/auth/claim-login/route');
    for (const [made, life, way] of [[0, 10, 'strava_parked'], [3, 10, 'parked_login'], [0, 360, 'parked_login'], [355, 360, 'parked_login']] as const) {
      const v = newVerifier();
      ways.length = 0;
      db = createMemoryDb({ schema: { ...SCHEMA, login_handoffs: ['challenge', 'auth_email', 'created_at', 'expires_at', 'claimed_at'] } });
      add(ME, 7);
      db.tables.login_handoffs.push({ challenge: await challengeFor(v), auth_email: strava(7), claimed_at: null, created_at: ago(made), expires_at: ago(made - life) });
      await claim(new Request('https://www.madregot.app/x', { method: 'POST', body: JSON.stringify({ verifier: v }) }) as never);
      expect(ways, `${made}/${life}`).toEqual([way]);
    }
  });
});

describe('under 21', () => {
  const no = { status: 403, body: code('not_available') };
  it.each([['marked', { is_youth: true }], ['by the birth date', { birth_date: `${new Date().getFullYear() - 18}-01-01` }]])('%s: no, and nothing says why', async (_n, over) => {
    Object.assign(db.tables.athletes[0], over);
    expect(await send()).toEqual(no);
    expect((await call()).body).toEqual({ state: 'not_available', email: null, freshSignIn: false });
    expect(codes).toEqual([]);
  });
  it('marked between the code and the saving; and a row that was not read is "try again"', async () => {
    await send();
    db.tables.athletes[0].is_youth = true;
    expect(await verify(last())).toEqual(no);
    expect(myEmail()).toBe(strava(7));
    start({ fail: (q) => (q.table === 'athletes' && q.columns?.includes('birth_date') ? { code: '57014', message: 'timeout' } : null) });
    expect((await send()).status).toBe(503);
  });
  it('before the mark exists, the birth date decides', async () => {
    db = createMemoryDb({ schema: { ...SCHEMA, athletes: SCHEMA.athletes.filter((c) => c !== 'is_youth') } });
    add(ME, 7); turnOn(); signedIn();
    expect((await send()).status).toBe(200);
  });
});

describe('after the saving', () => {
  it('who and when is written, without the address, and the member is told', async () => {
    await send(); await verify(wrong());
    expect([added(), notices]).toEqual([[], []]);
    await verify(last());
    expect(added()).toMatchObject([{ athlete_id: ME }]);
    expect(JSON.stringify(added())).not.toContain('example');
    expect(notices).toMatchObject([{ athleteId: ME, kind: 'email_added' }]);
    expect(notices[0].category).toBeUndefined();
    expect(notices[0].copy('en').body).toContain('n\u2022\u2022\u2022@example.test');
    expect(notices[0].copy('he').body).not.toContain('new_one');
  });

  it('it could not be written: nothing is saved and the code still works. Not saved: no row and no notice', async () => {
    let down = true;
    start({ fail: (q) => (down && q.table === 'onboarding_events' && q.op === 'insert' ? { code: '57014', message: 'timeout' } : null) });
    await send();
    expect((await verify(last())).status).toBe(503);
    expect(myEmail()).toBe(strava(7));
    down = false;
    expect((await verify(last())).status).toBe(200);
    start({ fail: (q) => (q.table === 'athletes' && q.op === 'update' ? { code: '23505', message: 'duplicate' } : null) });
    notices = [];
    await send(); await verify(last());
    expect([added(), notices]).toEqual([[], []]);
  });

  it('saved, and the answer was lost: the row says so, and the member is told; not there = "try again" and no notice', async () => {
    for (const landed of [true, false]) {
      start({ fail: (q) => {
        if (q.table !== 'athletes' || q.op !== 'update') return null;
        if (landed) db.tables.athletes[0].email = NEW;
        return { message: 'fetch failed' };
      } });
      notices = [];
      await send();
      expect((await verify(last())).status).toBe(landed ? 200 : 503);
      expect(notices).toHaveLength(landed ? 1 : 0);
      expect(db.tables.login_codes).toHaveLength(landed ? 0 : 1);
    }
  });

  it('the role that was read is part of the saving', async () => {
    await send(); await verify(last());
    expect(db.log.find((q) => q.table === 'athletes' && q.op === 'update')!.filters.join(' ')).toMatch(/role/);
  });
});

describe('the Strava account stays for seven days', () => {
  const off = async () => {
    const { POST: disconnect } = await import('@/app/api/strava/disconnect/route');
    clearSessionCache();
    const r = await disconnect(new Request('https://www.madregot.app/api/strava/disconnect', { method: 'POST', headers: req().headers, body: JSON.stringify({ athleteId: ME }) }));
    return { status: r.status, body: await r.json() };
  };
  const offInApp = async () => {
    const { POST: disconnect } = await import('@/app/api/me/data-sources/disconnect/route');
    clearSessionCache();
    const r = await disconnect(new Request('https://www.madregot.app/api/me/data-sources/disconnect', { method: 'POST', headers: req().headers, body: JSON.stringify({ provider: 'strava' }) }));
    return { status: r.status, body: await r.json() };
  };
  const onRow = () => db.tables.athletes[0].strava_athlete_id;
  const stays = { status: 409, body: code('strava_stays_for_now') };

  it('after the saving neither door takes it off; a week later it goes', async () => {
    await send(); await verify(last());
    added()[0].created_at = ago(6 * 1440);
    expect(await off()).toEqual(stays);
    expect(await offInApp()).toEqual(stays);
    expect(onRow()).toBe(7);
    added()[0].created_at = ago(8 * 1440);
    expect((await off()).status).toBe(200);
    expect(onRow()).toBeNull();
  });

  it('switch off, or no address added here: as before, and the row is not asked for', async () => {
    db.tables.onboarding_events.push({ id: 'e', step: 'email_added', athlete_id: ME, created_at: ago(5) });
    db.tables.athletes[0].email = NEW;
    db.tables.feature_enablements = [];
    expect((await off()).status).toBe(200);
    expect(db.log.some((q) => q.table === 'onboarding_events')).toBe(false);
    start();
    expect((await off()).status).toBe(200);
  });

  it('an address saved between the question and the write: nothing is taken off, at either door', async () => {
    for (const door of [off, offInApp]) {
      let asked = false;
      start({ fail: (q) => {
        if (q.table === 'athletes' && q.op === 'update' && !asked) {
          asked = true;
          db.tables.onboarding_events.push({ id: 'e', step: 'email_added', athlete_id: ME, created_at: ago(0) });
          db.tables.athletes[0].email = NEW;
        }
        return null;
      } });
      expect(await door()).toEqual(stays);
      expect(asked).toBe(true);
      expect(onRow()).toBe(7);
    }
  });

  it('on, and not known: "try again", nothing taken off', async () => {
    start({ fail: (q) => (q.table === 'onboarding_events' ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes[0].email = NEW;
    expect((await off()).status).toBe(503);
    expect(onRow()).toBe(7);
  });
});

it('the codes go with the person, and only theirs', async () => {
  const { eraseStoredIds } = await import('@/lib/account/stored-ids');
  db.tables.login_codes.push({ id: 'a', email: `set-email:${ME}:h` }, { id: 'b', email: `set-email:${OTHER}:h` }, { id: 'c', email: NEW });
  expect(await eraseStoredIds(db.client, ME, { write: false })).toMatchObject({ found: 1, failed: [] });
  await eraseStoredIds(db.client, ME);
  expect(db.tables.login_codes.map((c) => c.id)).toEqual(['b', 'c']);
});
