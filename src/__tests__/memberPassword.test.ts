// N-SIGNIN-PWD, step 4 (`signin_password`): a member chooses a password with a fresh code, and a right password at sign-in only mails
// the code. Real routes and real requireAthlete on an in-memory DB; the token check and the mail are stubs. FIXTURE people only.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MAIL = 'runner_one@example.test';
const PASS = 'ten letters or more';
let db = createMemoryDb({ schema: {} });
let codes: Array<{ email: string; code: string }> = [];
const later: Array<() => unknown> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
vi.mock('@/lib/auth/local-jwt', async (orig) => ({ ...(await orig<object>()), verifyAccessTokenLocally: async () => ({ kind: 'valid', email: MAIL }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (f: () => unknown) => { later.push(f); } }));
vi.mock('@/lib/email', () => ({ notifyLoginCode: async (o: (typeof codes)[number]) => { codes.push(o); return { ok: true, status: 'sent' }; }, notifyAdminJoinCodeLoad: async () => ({ ok: true }), notifySignInChanged: async () => ({ ok: true, status: 'sent' }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({ subscriptions: 0, delivered: 0 }) }));
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), grantsToChange: async () => ({}) }));
vi.mock('@/lib/club-numbers/access', async (orig) => ({ ...(await orig<object>()), clubManagersToChange: async () => [] }));

const { clearSessionCache } = await import('@/lib/auth-session');
const mine = await import('@/app/api/me/password/route');
const door = await import('@/app/api/auth/password/route');
const { isPassword, passwordProblem, scramble, AT_ONCE, PasswordBusy } = await import('@/lib/auth/password-hash');
const { hashOfEmail } = await import('@/lib/join-flow/tokens');
const { FEATURES, isAdminOnlyFeature } = await import('@/lib/features/flags');

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'is_super_user', 'is_approver', 'is_core_runner', 'is_academy', 'is_story_editor', 'birth_date', 'is_youth', 'data_source', 'strava_last_sync_at', 'strava_auth_failed_at', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'garmin_connected_at', 'garmin_connected_via', 'strava_connected_at'],
  coaches: ['id', 'email', 'name', 'role'], signup_requests: ['id', 'email', 'status', 'athlete_id', 'intake'], login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  onboarding_events: ['id', 'step', 'athlete_id', 'device', 'app_version', 'meta', 'created_at'],
  member_passwords: ['athlete_id', 'scrambled', 'changed_at'], member_password_tries: ['id', 'who', 'place', 'created_at'],
};
const now = () => ({ created_at: new Date().toISOString() });
const turnOn = (athlete?: string) => { db.tables.feature_enablements = [{ id: 'f', feature: 'signin_password', scope_type: athlete ? 'athlete' : 'club', scope_id: athlete ?? '*', enabled: true }]; };
const start = (o: Partial<MemoryDbOptions> = {}, over: object = {}) => {
  db = createMemoryDb({ schema: SCHEMA, defaults: { login_codes: () => ({ attempts: 0, ...now() }), onboarding_events: now }, ...o });
  db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'Test Person', email: MAIL, role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: true, created_at: '2026-01-01', strava_athlete_id: null, is_super_user: false, is_approver: false, is_core_runner: false, is_story_editor: false, birth_date: '1990-01-01', is_youth: false, ...over });
  turnOn();
};
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const token = `Bearer ${b64({ alg: 'ES256' })}.${b64({ email: MAIL, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const settle = async (r: Response) => {
  const out = { status: r.status, body: await r.json() };
  for (const f of later.splice(0)) await f();
  return out;
};
const me = async (body?: unknown, h: Record<string, string> = { authorization: token }) => {
  clearSessionCache();
  const req = new Request('https://www.madregot.app/api/me/password', { method: body ? 'POST' : 'GET', headers: h, ...(body ? { body: JSON.stringify(body) } : {}) });
  return settle(await (body ? mine.POST : mine.GET)(req));
};
const signIn = async (password: unknown = PASS, email = MAIL, ip = '192.0.2.1', cookie = '') => settle(await door.POST(new Request('https://www.madregot.app/api/auth/password', {
  method: 'POST', headers: { 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ email, password }),
})));
const code = (c: string) => ({ error: c, code: c });
const last = () => codes[codes.length - 1].code;
const choose = async (password = PASS) => { await me({ action: 'send' }); return me({ action: 'save', password, code: last() }); };

beforeEach(() => {
  codes = []; later.length = 0;
  vi.stubGlobal('fetch', async () => new Response('0000000000000000000000000000000000A:0'));
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'k'.repeat(40), NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  start();
});

describe('the scrambled password', () => {
  it('is another text every time, holds no letter of it, and only the right one fits', async () => {
    const [a, b] = [await scramble(PASS), await scramble(PASS)];
    expect(a).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PASS);
    expect(await isPassword(PASS, a)).toBe(true);
    expect(await isPassword(`${PASS}.`, a)).toBe(false);
    expect(await isPassword(PASS, null)).toBe(false);
    expect(await isPassword(PASS, 'plain')).toBe(false);
  });
  it('is 10 to 128 characters, with no other rule', () => {
    expect([passwordProblem('123456789'), passwordProblem('1234567890'), passwordProblem('א'.repeat(128)), passwordProblem('a'.repeat(129)), passwordProblem(undefined)])
      .toEqual(['too_short', null, null, 'too_long', 'too_short']);
  });
  it('a few at once, and one more is told to try again', async () => {
    const all = await Promise.allSettled(Array.from({ length: AT_ONCE + 1 }, () => scramble(PASS)));
    expect(all.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason)).toEqual([expect.any(PasswordBusy)]);
    await scramble(PASS);
  });
});

describe('off', () => {
  it('is off by default, for the owner alone to open, and both routes answer as a path that does not exist', async () => {
    expect(FEATURES.signin_password.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('signin_password')).toBe(true);
    const { GET: unknown } = await import('@/app/api/[[...unknown]]/route');
    const none = { status: 404, body: await unknown().json() };
    db.tables.feature_enablements = [];
    expect([await me(), await me({ action: 'send' }), await signIn()]).toEqual([none, none, none]);
    expect([...new Set(db.log.map((q) => q.table))]).toEqual(['feature_enablements']);
    expect(codes).toEqual([]);
  });
});

describe('choosing one', () => {
  it('needs a code from their own mailbox, and that code opens no sign-in', async () => {
    expect((await me()).body).toEqual({ state: 'can_set', isSet: false });
    expect((await me({ action: 'save', password: PASS, code: '123456' })).body).toEqual(code('wrong_code'));
    expect(db.tables.member_passwords).toEqual([]);
    expect(await me({ action: 'send' })).toEqual({ status: 200, body: { ok: true } });
    expect(codes).toMatchObject([{ email: MAIL }]);
    expect(db.tables.login_codes.map((c) => c.email)).toEqual([expect.stringMatching(new RegExp(`^set-password:${ME}:[\\w-]{43}$`))]);
    expect((await me({ action: 'save', password: 'short', code: last() })).body).toEqual(code('too_short'));
    expect(await me({ action: 'save', password: PASS, code: last() })).toEqual({ status: 200, body: { ok: true } });
    expect((await me()).body).toEqual({ state: 'can_set', isSet: true });
    expect(JSON.stringify(db.tables)).not.toContain(PASS);
    // Used once.
    expect((await me({ action: 'save', password: 'another password', code: last() })).body).toEqual(code('wrong_code'));
  });
  it('a new one takes the place of the old one', async () => {
    await choose();
    await choose('another password');
    expect(db.tables.member_passwords).toHaveLength(1);
    expect((await signIn()).status).toBe(401);
    expect((await signIn('another password')).status).toBe(200);
  });
  it('not without a session, not under 21, and not with a made-up address', async () => {
    expect((await me({ action: 'send' }, {})).status).not.toBe(200);
    start({}, { birth_date: '2010-01-01' });
    expect(await me({ action: 'send' })).toEqual({ status: 403, body: code('not_available') });
    expect(codes).toEqual([]);
  });
  it('by the date on the account and on the request: under 21 on either is no, and so is no date at all', async () => {
    const no = { state: 'not_available', isSet: false };
    const asked = (birthDate: string, over: object = {}) => db.tables.signup_requests.push({ id: 'r', email: MAIL, status: 'approved', athlete_id: ME, intake: { joiner: { birthDate, guardianPhone: null, proven: hashOfEmail(MAIL) } }, ...over });
    asked('2010-01-01');
    expect((await me()).body).toEqual(no);
    start({}, { birth_date: null });
    expect((await me()).body).toEqual(no);
    expect((await me({ action: 'send' })).body).toEqual(code('not_available'));
    asked('1990-01-01');
    expect((await me()).body).toEqual({ state: 'can_set', isSet: false });
    asked('2010-01-01', { athlete_id: null });
    expect((await me()).body).toEqual(no);
    // Somebody else's request with this address typed, never proven, decides nothing.
    start();
    asked('2010-01-01', { athlete_id: null, intake: { joiner: { birthDate: '2010-01-01', guardianPhone: null, proven: 'x' } } });
    expect((await me()).body).toEqual({ state: 'can_set', isSet: false });
  });
  it('one that was chosen opens nothing once the date is under 21, and requests that cannot be read are no yes', async () => {
    await choose();
    db.tables.signup_requests.push({ id: 'r', email: MAIL, status: 'approved', athlete_id: ME, intake: { joiner: { birthDate: '2010-01-01', guardianPhone: null, proven: 'x' } } });
    expect((await signIn()).status).toBe(401);
    start({ fail: (q) => (q.table === 'signup_requests' && q.columns?.includes('intake') ? { code: '57014', message: 'timeout' } : null) });
    expect((await me()).status).toBe(503);
  });
  it('a code mailed to an address that changed since chooses nothing', async () => {
    const { savePassword } = await import('@/lib/auth/member-password');
    await me({ action: 'send' });
    expect(await savePassword(db.client as never, ME, 'new@example.test', PASS, last())).toBe('wrong');
    expect(db.tables.member_passwords).toEqual([]);
  });
  it('does the heavy work only with a live code, and only ten times an hour', async () => {
    const work = vi.spyOn(db.client, 'from');
    const asked = () => work.mock.calls.filter(([t]) => t === 'member_password_tries').length;
    expect((await me({ action: 'save', password: PASS, code: '123456' })).body).toEqual(code('wrong_code'));
    expect(asked()).toBe(0);
    await me({ action: 'send' });
    db.tables.login_codes[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await me({ action: 'save', password: PASS, code: last() })).body).toEqual(code('wrong_code'));
    expect(asked()).toBe(0);
    await me({ action: 'send' });
    const { keyed } = await import('@/lib/join-flow/limits');
    db.tables.member_password_tries = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, who: keyed('password-save-v1', ME), place: 'save', ...now() }));
    expect(await me({ action: 'save', password: PASS, code: last() })).toEqual({ status: 429, body: code('too_many') });
    expect(db.tables.member_password_tries).toHaveLength(10);
    db.tables.member_password_tries.pop();
    expect((await me({ action: 'save', password: PASS, code: last() })).status).toBe(200);
  });
  it('one save at a time for a member', async () => {
    const { savePassword } = await import('@/lib/auth/member-password');
    await me({ action: 'send' });
    const all = await Promise.allSettled([1, 2, 3].map(() => savePassword(db.client as never, ME, MAIL, PASS, last())));
    expect(all.filter((r) => r.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 'saved' }]);
    expect(all.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason)).toEqual([expect.any(PasswordBusy), expect.any(PasswordBusy)]);
  });
  it('three codes in a quarter of an hour', async () => {
    for (let i = 0; i < 3; i++) expect((await me({ action: 'send' })).status).toBe(200);
    expect(await me({ action: 'send' })).toEqual({ status: 429, body: code('too_many') });
  });
  it('before the migration: not available for now, and nothing breaks', async () => {
    const { member_passwords: _p, member_password_tries: _t, ...rest } = SCHEMA;
    start({ schema: rest });
    expect(await me()).toEqual({ status: 503, body: code('unavailable') });
    expect(await signIn()).toEqual({ status: 503, body: code('unavailable') });
  });
});

describe('at sign-in', () => {
  it('a right one mails the sign-in code and hands out no session', async () => {
    await choose();
    codes = [];
    expect(await signIn(PASS, ' Runner_One@Example.test ')).toEqual({ status: 200, body: { ok: true } });
    expect(codes).toMatchObject([{ email: MAIL }]);
    expect(db.tables.login_codes.map((c) => c.email)).toEqual([MAIL]);
  });
  it('one answer for a wrong one, no password, an unknown address and a member it is not on for', async () => {
    const wrong = { status: 401, body: code('wrong') };
    expect(await signIn()).toEqual(wrong);
    await choose();
    codes = [];
    expect(await signIn('not the password')).toEqual(wrong);
    expect(await signIn(PASS, 'nobody@example.test')).toEqual(wrong);
    expect(await signIn('short')).toEqual(wrong);
    turnOn(OTHER);
    expect(await signIn()).toEqual(wrong);
    turnOn();
    db.tables.athletes[0].status = 'removed';
    expect(await signIn()).toEqual(wrong);
    expect(codes).toEqual([]);
  });
  it('rests after five from one place, also with the right one; another place still works', async () => {
    await choose();
    for (let i = 0; i < 5; i++) expect((await signIn('not the password')).status).toBe(401);
    expect(await signIn()).toEqual({ status: 429, body: code('too_many') });
    expect((await signIn(PASS, MAIL, '198.51.100.7')).status).toBe(200);
    expect(JSON.stringify(db.tables.member_password_tries)).not.toMatch(/example\.test|192\.0\.2/);
  });
  it('rests after twenty in an hour from anywhere, and old tries are thrown away', async () => {
    await choose();
    const { keyed } = await import('@/lib/join-flow/limits');
    const who = keyed('password-who-v1', MAIL);
    const old = new Date(Date.now() - 49 * 3_600_000).toISOString();
    db.tables.member_password_tries = [{ id: 'old', who, place: 'x', created_at: old }, ...Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, who, place: `p${i}`, ...now() }))];
    expect((await signIn()).status).toBe(429);
    expect(db.tables.member_password_tries.some((t) => t.id === 'old')).toBe(false);
  });
  it('a refused try does not count, so knocking on does not keep it closed', async () => {
    await choose();
    const tries = () => db.tables.member_password_tries.filter((t) => t.place !== 'save');
    for (let i = 0; i < 5; i++) await signIn('not the password');
    for (let i = 0; i < 4; i++) expect((await signIn('not the password')).status).toBe(429);
    expect(tries()).toHaveLength(5);
    // A quarter of an hour after the five, not after the last knock.
    for (const t of tries()) t.created_at = new Date(Date.now() - 16 * 60_000).toISOString();
    expect((await signIn()).status).toBe(200);
  });
  it('a browser that signed in as them before is not stopped by other people, only by its own five', async () => {
    await choose();
    const { keyed } = await import('@/lib/join-flow/limits');
    const { signDeviceToken } = await import('@/lib/auth/device-token');
    const who = keyed('password-who-v1', MAIL);
    db.tables.member_password_tries = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, who, place: `p${i}`, ...now() }));
    const mine = `a=b; mc_device=${signDeviceToken(MAIL)}`;
    expect((await signIn()).status).toBe(429);
    expect((await signIn(PASS, MAIL, '192.0.2.1', `mc_device=${signDeviceToken('nobody@example.test')}`)).status).toBe(429);
    expect((await signIn(PASS, MAIL, '192.0.2.1', `${mine}x`)).status).toBe(429);
    expect((await signIn(PASS, MAIL, '192.0.2.1', mine)).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await signIn('not the password', MAIL, '192.0.2.1', mine)).status).toBe(401);
    expect((await signIn(PASS, MAIL, '192.0.2.1', mine)).status).toBe(429);
  });
  it('makes the same reads for a member, one with no password and an address nobody has', async () => {
    const reads = async (email: string, password = 'not the password') => {
      const from = db.log.length;
      expect((await signIn(password, email)).status).toBe(401);
      return db.log.slice(from).map((q) => `${q.op} ${q.table} ${q.columns ?? ''} ${q.filters.map((f) => f.split('=')[0]).join()}`);
    };
    for (const scope of [undefined, OTHER]) {
      turnOn(scope);
      const none = await reads(MAIL);
      expect(none.filter((r) => r.includes('member_passwords'))).toHaveLength(1);
      expect(await reads('nobody@example.test')).toEqual(none);
      db.tables.member_passwords = [{ athlete_id: ME, scrambled: await scramble(PASS), changed_at: '2026-01-01' }];
      expect(await reads(MAIL)).toEqual(none);
      db.tables.member_passwords = [];
    }
  }, 30_000); // eight passwords are really scrambled, slow on purpose
  it('tries that cannot be counted are no yes', async () => {
    await choose();
    const kept = db.tables.member_passwords;
    start({ fail: (q) => (q.table === 'member_password_tries' && q.op === 'select' ? { code: '57014', message: 'timeout' } : null) });
    db.tables.member_passwords.push(...kept);
    expect(await signIn()).toEqual({ status: 503, body: code('unavailable') });
  });
});

describe('a deleted account', () => {
  it('keeps no password, and a password that could not be erased is said', async () => {
    const { eraseIdentityCopies } = await import('@/lib/account/leftovers');
    await choose();
    db.tables.member_passwords.push({ athlete_id: OTHER, scrambled: 'scrypt$x', changed_at: '2026-01-01' });
    await eraseIdentityCopies(db.client as never, ME);
    expect(db.tables.member_passwords.map((p) => p.athlete_id)).toEqual([OTHER]);
    start({ fail: (q) => (q.table === 'member_passwords' ? { code: '57014', message: 'timeout' } : null) });
    expect((await eraseIdentityCopies(db.client as never, ME)).failed.join()).toContain('member_passwords');
  });
});

describe('two accounts joined into one', () => {
  // merge_athlete_rows (097) finds what to move, and what to copy aside, by the foreign keys to athletes.
  const file = readFileSync('supabase/migrations/467_member_passwords.sql', 'utf8');
  const sql = file.replace(/--[^\n]*/g, '');
  it('the password is not moved and not copied: no foreign key leads to it, and it goes with its own row', () => {
    expect(readFileSync('supabase/migrations/097_merge_athlete_rows_function.sql', 'utf8')).toMatch(/c\.confrelid = 'public\.athletes'::regclass\s+AND c\.contype = 'f'/);
    expect(sql).not.toMatch(/REFERENCES|FOREIGN KEY/i);
    expect(sql).toMatch(/AFTER DELETE ON athletes\s+FOR EACH ROW EXECUTE FUNCTION member_password_goes_with_athlete\(\)/);
    expect(sql).toContain('DELETE FROM member_passwords WHERE athlete_id = OLD.id;');
  });
  it('is one step that gives up on a long wait, and has a way back: the trigger, its function, then the tables', () => {
    expect(sql.trim()).toMatch(/^BEGIN;\s+SET LOCAL lock_timeout = '3s';[\s\S]+COMMIT;\s+NOTIFY pgrst, 'reload schema';$/);
    expect([...file.matchAll(/^--   DROP (\w+)/gm)].map((m) => m[1])).toEqual(['TRIGGER', 'FUNCTION', 'TABLE']);
  });
});
