// R179 / R146: one account however a person comes in (`join_account_first`, off). Real routes on an in-memory DB; the session maker,
// mail, push, Apple's check and the list of leaked passwords are stubs. FIXTURE people only.
import { randomUUID as uuid } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const GROUP = uuid();
/** A table that cannot be read. */
let unread = '';
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'status_grant_used_at', 'notify_opt_in_at', 'notify_email', 'apple_sub', 'athlete_id', 'approved_by', 'approved_at', 'rejected_at', 'rejected_by', 'invite_token', 'created_at'],
    athletes: ['id', 'coach_id', 'email', 'name', 'status', 'approved', 'approved_at', 'approved_by', 'invite_token', 'group_id', 'role', 'extra_roles', 'is_super_user', 'is_approver', 'is_academy', 'is_story_editor', 'birth_date', 'is_youth', 'strava_auth', 'garmin_auth', 'apple_sub', 'invite_token_used_at', 'left_at', 'last_seen_at', 'created_at'],
    groups: ['id', 'name', 'coach_id'], coaches: ['id', 'email'], login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
    onboarding_events: ['id', 'step', 'app_version', 'meta', 'signup_request_id', 'athlete_id', 'created_at'],
    feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    member_passwords: ['athlete_id', 'scrambled', 'changed_at'], member_password_tries: ['id', 'who', 'place', 'created_at'],
    sign_in_sessions: ['session_id', 'athlete_id', 'way', 'created_at', 'ended_at'],
  },
  fail: (q) => (q.table === unread ? { code: '57014', message: 'timeout' } : null),
  unique: { athletes: [['email']] },
  defaults: {
    login_codes: () => ({ id: uuid(), attempts: 0, created_at: new Date().toISOString() }), onboarding_events: () => ({ id: uuid(), created_at: new Date().toISOString() }),
    signup_requests: () => ({ id: uuid(), athlete_id: null, apple_sub: null }), athletes: () => ({ id: uuid(), is_academy: false, apple_sub: null }),
  },
});
let db = make();
const jobs: Array<Promise<unknown>> = [];
const mails = vi.hoisted(() => [] as Any[]);
const made = vi.hoisted(() => ({ list: [] as Any[], fails: false }));
let user: Any = null;
let apple: Any = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { jobs.push(Promise.resolve(f())); } }));
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Any) => { mails.push(m); return { ok: true, status: 'sent' }; } }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({ subscriptions: 0, delivered: 0 }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@supabase/supabase-js', async (orig) => ({ ...(await orig<object>()), createClient: () => ({}) }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async (_a: unknown, email: string, meta: Any, how: Any) => {
  if (made.fails) return { error: 'no' };
  const session_id = uuid();
  made.list.push({ email, athlete: meta.athlete_id, way: how.way });
  db.tables.sign_in_sessions.push({ session_id, athlete_id: meta.athlete_id, way: how.way, created_at: new Date().toISOString(), ended_at: null });
  return { session: { access_token: `h.${Buffer.from(JSON.stringify({ session_id })).toString('base64url')}.s` }, user: {} };
} }));
vi.mock('@/lib/auth/apple-identity', async (orig) => ({ ...(await orig<object>()), appleAudiences: () => ['a'], verifyAppleIdentityToken: async () => ({ ok: true, claims: apple }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'no' }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => (user ? { denied: null, caller: user } : { denied: Response.json({}, { status: 401 }), caller: {} }) }));
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: () => {} }));

const R = {
  code: (await import('@/app/api/public/join/code/route')).POST,
  verify: (await import('@/app/api/public/join/verify/route')).POST,
  request: (await import('@/app/api/public/join/request/route')).POST,
  correct: (await import('@/app/api/public/join/correct/route')).POST,
  mine: (await import('@/app/api/public/join/mine/route')).POST,
  password: (await import('@/app/api/public/join/password/route')).POST,
  approve: (await import('@/app/api/admin/registrations/approve/route')).POST,
  apple: (await import('@/app/api/auth/apple/route')).POST,
};
const { matchAppleIdentity } = await import('@/lib/auth/apple-signin');
const { carryAppleSubToAthlete } = await import('@/lib/auth/apple-signup');
const { FEATURES, SERVER_READ_FEATURES, isAdminOnlyFeature, resolveClubScope } = await import('@/lib/features/flags');
const { hashOfEmail } = await import('@/lib/join-flow/tokens');
const { COACH_ID } = await import('@/lib/constants');

const NOA = 'noa@example.test';
const call = async (r: keyof typeof R, body: object, token = 't') => {
  const res = await R[r](new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.1', authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));
  await Promise.all(jobs.splice(0));
  return { status: res.status, json: (await res.json()) as Any };
};
const codeOf = (to: string) => String(mails.filter((m) => m.template === 'login_code' && m.to === to).at(-1)?.subject).match(/\d{6}/)?.[0] ?? '';
const typed = async (email = NOA) => { await call('code', { email }); return call('verify', { email, code: codeOf(email) }); };
const FORM = { fullName: 'Noa Barak', birthDate: '1994-03-14', channel: 'app_ios' };
const form = (proof: string, more: object = {}) => call('request', { proof, ...FORM, ...more });
const people = () => db.tables.athletes;
const flag = (feature: string, enabled = true) => { db.tables.feature_enablements = [...db.tables.feature_enablements.filter((r) => r.feature !== feature), { id: feature, feature, scope_type: 'club', scope_id: '*', enabled }]; };
const row = (email: string, more: object = {}) => { const p = { id: uuid(), coach_id: COACH_ID, email, name: 'Test Person', status: 'active', approved: true, role: 'runner', extra_roles: [], is_super_user: false, is_approver: false, is_academy: false, apple_sub: null, ...more }; people().push(p); return p as Any; };
const asAdmin = () => { user = { athleteId: uuid(), email: 'boss@example.test', role: 'admin', roles: ['admin'], canApprove: true, isStaff: true, membership: 'active' }; };
const asWaiting = () => { const me = people().find((p) => p.email === NOA)!; user = { athleteId: me.id, email: NOA, role: 'runner', roles: ['runner'], membership: 'waiting' }; return me; };

beforeEach(() => {
  vi.unstubAllEnvs(); vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.stubGlobal('fetch', async () => new Response('0000000000000000000000000000000000A:0'));
  db = make(); unread = ''; mails.length = made.list.length = 0; made.fails = false; user = null; apple = null;
  db.tables.groups.push({ id: GROUP, name: 'Group A', coach_id: COACH_ID });
  for (const f of ['native_join_flow', 'signup_rejection_mail', 'join_account_first', 'apple_signin']) flag(f);
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('off', () => {
  beforeEach(() => flag('join_account_first', false));
  it('is off by default, for the owner to open, and never on without the new join flow', () => {
    expect(FEATURES.join_account_first.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('join_account_first')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('join_account_first');
    const on = (feature: string) => ({ feature, scope_type: 'club' as const, scope_id: '*', enabled: true });
    expect(resolveClubScope('join_account_first', [on('join_account_first')])).toBe(false);
    expect(resolveClubScope('join_account_first', ['join_account_first', 'native_join_flow', 'signup_rejection_mail'].map(on))).toBe(true);
  });
  it('the code answers as before: no account, no session, and the two new paths are off', async () => {
    const got = await typed();
    expect(Object.keys(got.json).sort()).toEqual(['ok', 'proof', 'state']);
    await form(got.json.proof);
    expect(Object.keys((await typed()).json).sort()).toEqual(['details', 'key', 'ok', 'sentAt', 'state']);
    expect([people(), made.list]).toEqual([[], []]);
    flag('signin_password');
    for (const r of ['mine', 'password'] as const) expect(await call(r, { proof: got.json.proof, password: 'ten letters or more' })).toMatchObject({ status: 404, json: { error: 'off' } });
  });
  it('an approval still opens an account with a link and leaves it "invited"', async () => {
    await form((await typed()).json.proof);
    asAdmin();
    expect(await call('approve', { id: db.tables.signup_requests[0].id, action: 'approve', groupId: GROUP })).toMatchObject({ status: 200 });
    expect(people()).toMatchObject([{ email: NOA, status: 'invited', approved: true }]);
  });
  it('Apple: the first one by address, the carry at approval of a proven address and "link" with no code, as before', async () => {
    const { provenByApple, withJoiner } = await import('@/lib/join-flow/joiner');
    const boss = row('boss@example.test', { role: 'admin' });
    expect((await matchAppleIdentity(db.client as Any, { sub: 's1', email: boss.email, emailVerified: true } as Any)).kind).toBe('member');
    const me = row(NOA);
    db.tables.signup_requests.push({ id: 'r', email: NOA, apple_sub: 's2', intake: null, status: 'approved' });
    expect(await carryAppleSubToAthlete(db.client as Any, 'r', me.id)).toBe('not-allowed');
    db.tables.signup_requests.at(-1)!.intake = withJoiner(null, provenByApple(NOA));
    expect(await carryAppleSubToAthlete(db.client as Any, 'r', me.id)).toBe('linked');
    const other = row('other@example.test');
    user = { athleteId: other.id }; apple = { sub: 's3' };
    expect(await call('apple', { action: 'link', identityToken: 'x' })).toEqual({ status: 200, json: { ok: true, linked: true } });
  });
});

describe('the account that waits', () => {
  it('is made when the code was right, at that address, not approved, with a session', async () => {
    const got = await typed();
    expect(got.json).toMatchObject({ state: 'new', email: NOA, athleteId: people()[0].id, proof: expect.any(String), session: { access_token: expect.any(String) } });
    expect(people()).toMatchObject([{ email: NOA, status: 'invited', approved: false, role: 'runner' }]);
    expect(made.list).toEqual([{ email: NOA, athlete: people()[0].id, way: 'join_code' }]);
  });
  it('one for an address: a second phone, and after the form, is the same one', async () => {
    const first = await typed();
    await form(first.json.proof);
    const again = await typed();
    expect(again.json).toMatchObject({ state: 'waiting', key: expect.any(String), athleteId: first.json.athleteId });
    expect(people()).toHaveLength(1);
  });
  it('a wrong code makes nothing', async () => {
    await call('code', { email: NOA });
    expect((await call('verify', { email: NOA, code: codeOf(NOA) === '123456' ? '654321' : '123456' })).status).toBe(401);
    expect([people(), made.list]).toEqual([[], []]);
  });
  it('a session that was not made: the code still works', async () => {
    await call('code', { email: NOA });
    made.fails = true;
    expect((await call('verify', { email: NOA, code: codeOf(NOA) })).status).toBeGreaterThanOrEqual(500);
    made.fails = false;
    expect((await call('verify', { email: NOA, code: codeOf(NOA) })).json.session).toBeTruthy();
    expect(people()).toHaveLength(1);
  });
  it.each([
    ['rights on the row', { approved: false, status: 'invited', role: 'coach' }], ['the academy', { approved: false, status: 'invited', is_academy: true }],
    ['removed', { approved: false, status: 'removed' }],
  ])('none on a row with %s', async (_name, more) => {
    row(NOA, more);
    expect((await typed()).json.session).toBeUndefined();
    expect(made.list).toEqual([]);
    expect(people()).toHaveLength(1);
  });
  it('none at an address of the old staff table, or one written in other letters', async () => {
    db.tables.coaches.push({ id: 'c', email: NOA });
    expect((await typed()).json.session).toBeUndefined();
    db.tables.coaches = [];
    row('NOA@example.test', { approved: false, status: 'invited' });
    expect((await typed()).json.session).toBeUndefined();
    expect(made.list).toEqual([]);
  });
  it('none after a "no"', async () => {
    await form((await typed()).json.proof);
    Object.assign(db.tables.signup_requests[0], { status: 'rejected', rejected_at: new Date().toISOString() });
    const got = await typed();
    expect(got.json.state).toBe('declined');
    expect(got.json.session).toBeUndefined();
    expect(made.list).toHaveLength(1);
  });
});

describe('what is next for them', () => {
  it('the form, then the request, on a session that began with the code', async () => {
    const got = await typed();
    asWaiting();
    const mine = await call('mine', {}, got.json.session.access_token);
    expect(mine).toMatchObject({ status: 200, json: { state: 'new', proof: expect.any(String) } });
    expect((await form(mine.json.proof)).status).toBe(200);
    expect((await call('mine', {}, got.json.session.access_token)).json).toMatchObject({ state: 'waiting', key: expect.any(String) });
  });
  it('another way in, an ended session, somebody else\'s, view-as: a code first', async () => {
    const got = await typed();
    const t = got.json.session.access_token;
    asWaiting();
    const kept = db.tables.sign_in_sessions[0];
    for (const over of [{ way: 'apple' }, { ended_at: new Date().toISOString() }, { athlete_id: uuid() }]) {
      db.tables.sign_in_sessions = [{ ...kept, ...over }];
      expect(await call('mine', {}, t)).toMatchObject({ status: 401, json: { error: 'proof' } });
    }
    db.tables.sign_in_sessions = [kept];
    user.viewingAsBy = 'x@example.test';
    expect((await call('mine', {}, t)).status).toBe(403);
    user = null;
    expect((await call('mine', {}, t)).status).toBe(401);
  });
  it('the request does not move to another address', async () => {
    const sent = await form((await typed()).json.proof);
    const other = (await typed('noa.two@example.test')).json.proof;
    expect(await call('correct', { key: sent.json.key, proof: other, ...FORM })).toMatchObject({ status: 409, json: { error: 'address-taken' } });
    expect(db.tables.signup_requests[0].email).toBe(NOA);
  });
});

describe('the approval', () => {
  const decide = (action: string) => { asAdmin(); return call('approve', { id: db.tables.signup_requests[0].id, action, groupId: GROUP }); };
  it('opens the same account at once, with the name from the form', async () => {
    const got = await typed();
    await form(got.json.proof);
    expect((await decide('approve')).status).toBe(200);
    expect(people()).toMatchObject([{ id: got.json.athleteId, email: NOA, name: 'Noa Barak', status: 'active', approved: true, group_id: GROUP }]);
  });
  it('a request whose address was not proven opens no account by itself, and brings no Apple ID', async () => {
    await typed();
    db.tables.signup_requests.push({ id: uuid(), email: NOA, full_name: 'Some One', status: 'pending', source: 'club', intake: null, athlete_id: null, apple_sub: 'sub-x', created_at: new Date().toISOString() });
    expect((await decide('approve')).status).toBe(200);
    expect(people()).toMatchObject([{ status: 'invited', apple_sub: null }]);
  });
  it('a "no" erases the password that was chosen while waiting, and only that', async () => {
    const got = await typed();
    await form(got.json.proof);
    db.tables.member_passwords.push({ athlete_id: got.json.athleteId, scrambled: 'x' }, { athlete_id: 'other', scrambled: 'y' });
    expect((await decide('reject')).status).toBe(200);
    expect(db.tables.member_passwords.map((p) => p.athlete_id)).toEqual(['other']);
    expect(people()).toHaveLength(1);
  });
});

describe('a password while waiting', () => {
  const choose = (proof: string, password = 'ten letters or more') => call('password', { proof, password });
  beforeEach(() => flag('signin_password'));
  it('after the form, for somebody of 21 or more, up to ten minutes after the code', async () => {
    const { proof } = (await typed()).json;
    expect(await choose(proof)).toMatchObject({ status: 403, json: { error: 'not_available' } });
    await form(proof);
    expect(await choose(proof, 'short')).toMatchObject({ status: 400, json: { error: 'too_short' } });
    expect(await choose(proof)).toEqual({ status: 200, json: { ok: true } });
    expect(db.tables.member_passwords).toMatchObject([{ athlete_id: people()[0].id }]);
    const later = Date.now() + 11 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(await choose(proof)).toMatchObject({ status: 401, json: { error: 'proof' } });
    vi.mocked(Date.now).mockRestore();
  });
  it('not under 21, not with a made-up proof, not for a member, not while passwords are off', async () => {
    const { proof } = (await typed()).json;
    await form(proof, { birthDate: `${new Date().getFullYear() - 19}-01-01` });
    expect((await choose(proof)).status).toBe(403);
    expect((await choose('made.up')).status).toBe(401);
    Object.assign(people()[0], { status: 'active', approved: true });
    expect((await choose(proof)).status).toBe(403);
    flag('signin_password', false);
    expect((await choose(proof)).status).toBe(404);
    expect(db.tables.member_passwords).toEqual([]);
  });
});

describe('Apple', () => {
  const match = (email: string) => matchAppleIdentity(db.client as Any, { sub: 'new-sub', email, emailVerified: true } as Any, true);
  it('a row with rights is never found by the address alone; a member\'s is, as before', async () => {
    const boss = row('boss@example.test', { role: 'admin' });
    expect((await match(boss.email)).kind).toBe('not-linked');
    expect(boss.apple_sub).toBeNull();
    row(NOA);
    expect((await match(NOA)).kind).toBe('member');
    expect((await match(boss.email)).kind).toBe('member');   // by their own Apple ID now, whatever address it shows
  });
  it('at the route too, with the switch read once, and a read that failed is Apple off', async () => {
    row('boss@example.test', { role: 'admin' });
    apple = { sub: 'new-sub', email: 'boss@example.test', emailVerified: true };
    db.log.length = 0;
    expect(await call('apple', { identityToken: 'x' })).toEqual({ status: 403, json: { error: 'not-linked' } });
    expect(db.log.filter((q) => q.table === 'feature_enablements')).toHaveLength(1);
    const me = row(NOA);
    user = { athleteId: me.id };
    unread = 'feature_enablements';
    expect((await call('apple', { action: 'link', identityToken: 'x' })).status).toBe(404);
    expect(me.apple_sub).toBeNull();
  });
  it('a code to connect, mailed to an address that changed since, connects nothing', async () => {
    const me = row(NOA);
    user = { athleteId: me.id }; apple = { sub: 'mine' };
    await call('apple', { action: 'link-code' });
    me.email = 'noa.new@example.test';
    expect(await call('apple', { action: 'link', identityToken: 'x', code: codeOf(NOA) })).toEqual({ status: 403, json: { error: 'needs-code' } });
  });
  it('from a request, onto a row the approval just made too: only when the address was proven, and not while the switch is not read', async () => {
    const carry = async (intake: unknown) => {
      const p = row(`p${people().length}@example.test`);
      const id = uuid();
      db.tables.signup_requests.push({ id, email: p.email, apple_sub: `sub-${id}`, status: 'approved', intake: intake && { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail(p.email) } } });
      return carryAppleSubToAthlete(db.client as Any, id, p.id);
    };
    expect([await carry(null), await carry(true)]).toEqual(['not-allowed', 'linked']);
    unread = 'feature_enablements';
    expect(await carry(null)).toBe('not-allowed');
  });
  it('connecting asks for a code from their own mailbox, used once', async () => {
    const me = row(NOA);
    user = { athleteId: me.id }; apple = { sub: 'mine' };
    const link = (code?: string) => call('apple', { action: 'link', identityToken: 'x', code });
    expect(await link()).toEqual({ status: 403, json: { error: 'needs-code' } });
    expect(await call('apple', { action: 'link-code' })).toEqual({ status: 200, json: { ok: true } });
    const code = codeOf(NOA);
    expect((await link(code === '123456' ? '654321' : '123456')).status).toBe(403);
    // It opens no sign-in.
    expect((await call('verify', { email: NOA, code })).status).toBe(401);
    expect(await link(code)).toEqual({ status: 200, json: { ok: true, linked: true } });
    expect(me.apple_sub).toBe('mine');
    expect((await link(code)).status).toBe(403);
    expect(mails.filter((m) => m.template !== 'login_code')).toHaveLength(1);
  });
});
