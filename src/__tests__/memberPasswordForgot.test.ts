// N-SIGNIN-PWD, steps 4 and 7: "forgot" (`signin_password`) and the link an admin sends (`staff_password_reset`). Real routes on an
// in-memory DB; the session, the mail, the push and the list of leaked passwords are stubs. FIXTURE people only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ME = '11111111-1111-4111-8111-111111111111';
const BOSS = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const MAIL = 'runner_one@example.test';
const PASS = 'ten letters or more';
const NEXT = 'another password';
let db = createMemoryDb({ schema: {} });
let caller: Any = null;
let mails: Any[] = [];
let pushed: Any[] = [];
let asked: string[] = [];
let list = '';
let listOk = true;
const later: Array<() => unknown> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (f: () => unknown) => { later.push(f); } }));
vi.mock('@/lib/email', () => {
  const keep = (kind: string) => async (m: object) => { mails.push({ kind, ...m }); return { ok: true, status: 'sent' }; };
  return { notifyLoginCode: keep('code'), notifySignInChanged: keep('changed'), notifyPasswordLink: keep('link'), notifyAdminJoinCodeLoad: keep('load') };
});
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: Any) => { pushed.push({ to: o.athleteId, kind: o.kind, ...o.copy('he') }); return { subscriptions: 1, delivered: 1 }; } }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => (caller ? { denied: null, caller } : { denied: Response.json({ error: 'no' }, { status: 401 }), caller: {} }) }));
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), grantsToChange: async () => ({}) }));
vi.mock('@/lib/club-numbers/access', async (orig) => ({ ...(await orig<object>()), clubManagersToChange: async () => [] }));

const forgot = await import('@/app/api/auth/password/forgot/route');
const door = await import('@/app/api/auth/password/route');
const linkUse = await import('@/app/api/auth/password/link/route');
const linkMake = await import('@/app/api/admin/people/password-reset/route');
const { isPassword, scramble } = await import('@/lib/auth/password-hash');
const { linkPage } = await import('@/lib/auth/password-link');
const { FEATURES, SERVER_READ_FEATURES, isAdminOnlyFeature } = await import('@/lib/features/flags');
const { GET: unknown } = await import('@/app/api/[[...unknown]]/route');

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'is_super_user', 'is_approver', 'is_academy', 'is_story_editor', 'birth_date', 'is_youth'],
  signup_requests: ['id', 'email', 'status', 'athlete_id', 'intake'],
  coaches: ['id', 'email', 'name', 'role'], login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  onboarding_events: ['id', 'step', 'athlete_id', 'app_version', 'meta', 'created_at'],
  member_passwords: ['athlete_id', 'scrambled', 'changed_at'], member_password_tries: ['id', 'who', 'place', 'created_at'],
  member_password_links: ['id', 'athlete_id', 'sent_by', 'link_hash', 'address_hash', 'created_at', 'expires_at', 'used_at'],
};
const now = () => ({ created_at: new Date().toISOString() });
const person = (id: string, email: string, over: object = {}) => ({ id, name: 'Test Person', email, role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: true, created_at: '2026-01-01', strava_athlete_id: null, is_super_user: false, is_approver: false, is_academy: false, is_story_editor: false, birth_date: '1990-01-01', is_youth: false, ...over });
const turnOn = (...features: string[]) => { db.tables.feature_enablements = features.map((feature) => ({ id: feature, feature, scope_type: 'club', scope_id: '*', enabled: true })); };
const start = (o: Partial<MemoryDbOptions> = {}) => {
  db = createMemoryDb({ schema: SCHEMA, defaults: { login_codes: () => ({ attempts: 0, ...now() }), onboarding_events: now, member_password_links: () => ({ used_at: null }) }, ...o });
  db.tables.athletes.push(person(ME, MAIL), person(BOSS, 'boss@example.test', { role: 'admin' }), person(OWNER, 'owner@example.test', { is_super_user: true }));
  turnOn('signin_password', 'staff_password_reset');
};
const settle = async (r: Response) => {
  const out = { status: r.status, body: (await r.json()) as Any };
  for (const f of later.splice(0)) await f();
  return out;
};
const post = async (route: { POST: (r: Request) => Promise<Response> }, body: object, ip = '192.0.2.1') => settle(await route.POST(new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) })));
const send = (email = MAIL, ip?: string) => post(forgot, { action: 'send', email }, ip);
const save = (code: string, password = NEXT, email = MAIL, ip?: string) => post(forgot, { action: 'save', email, password, code }, ip);
const code = (c: string) => ({ error: c, code: c });
const wrong = (than = last()) => (than === '123456' ? '654321' : '123456');
const last = () => String(mails.filter((m) => m.kind === 'code').at(-1)?.code);
const kept = async (password: string) => isPassword(password, (db.tables.member_passwords.find((p) => p.athlete_id === ME)?.scrambled as string) ?? null);
const reset = (athleteId = ME) => post(linkMake, { athleteId });
const tokenOf = () => String(mails.filter((m) => m.kind === 'link').at(-1)?.link).split('#t=')[1];

beforeEach(() => {
  mails = []; pushed = []; asked = []; list = ''; listOk = true; later.length = 0;
  caller = { athleteId: BOSS, isSuperUser: false, canApprove: false, isStaff: true, role: 'admin', roles: ['admin'] };
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40)); vi.stubEnv('PASSWORD_LINK_PAGE', '/choose-password');
  vi.stubGlobal('fetch', async (url: string) => { asked.push(String(url)); return new Response(list, { status: listOk ? 200 : 503 }); });
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  start();
});

describe('off', () => {
  it('is off by default, for the owner to open, and every route is a path that does not exist', async () => {
    expect(FEATURES.staff_password_reset.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('staff_password_reset')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('staff_password_reset');
    const none = { status: 404, body: await unknown().json() };
    for (const on of [[], ['staff_password_reset'], ['signin_password']]) {
      turnOn(...on);
      db.log.length = 0;
      if (!on.includes('signin_password')) expect([await send(), await save('123456')]).toEqual([none, none]);
      caller = null;   // off is said before anybody is asked who they are
      expect([await reset(), await post(linkUse, { token: 'x', password: PASS })]).toEqual([none, none]);
      expect([...new Set(db.log.map((q) => q.table))]).toEqual(['feature_enablements']);
    }
    expect([mails, pushed, asked]).toEqual([[], [], []]);
  });
});

describe('"forgot"', () => {
  it('a code to their own address, a new password, a notice, and no session', async () => {
    db.tables.member_passwords.push({ athlete_id: ME, scrambled: await scramble(PASS), changed_at: '2026-01-01' });
    expect(await send(' Runner_One@Example.test ')).toEqual({ status: 200, body: { ok: true } });
    expect(mails).toMatchObject([{ kind: 'code', email: MAIL, toConfirm: 'password' }]);
    expect(db.tables.login_codes.map((c) => c.email)).toEqual([expect.stringMatching(new RegExp(`^forgot-password:${ME}:[\\w-]{43}:[\\w-]{43}$`))]);
    expect(await save(last())).toEqual({ status: 200, body: { ok: true } });
    expect([await kept(PASS), await kept(NEXT)]).toEqual([false, true]);
    expect(mails.at(-1)).toMatchObject({ kind: 'changed', email: MAIL, change: 'password' });
    expect(pushed).toMatchObject([{ to: ME, kind: 'sign_in_changed' }]);
    // Used once, and the way in is still the password and then a code.
    expect(await save(last(), PASS)).toEqual({ status: 400, body: code('wrong_code') });
    expect(await post(door, { email: MAIL, password: NEXT })).toEqual({ status: 200, body: { ok: true } });
  });
  it('one answer for a member, a removed one, somebody under 21, one it is not on for and an unknown address, and a mail to the first only', async () => {
    const answers = [await send()];
    db.tables.athletes[0].status = 'removed'; answers.push(await send(MAIL, '192.0.2.2'));
    Object.assign(db.tables.athletes[0], { status: 'active', birth_date: '2010-01-01' }); answers.push(await send(MAIL, '192.0.2.3'));
    db.tables.athletes[0].birth_date = '1990-01-01';
    db.tables.feature_enablements[0] = { id: 'x', feature: 'signin_password', scope_type: 'athlete', scope_id: BOSS, enabled: true };
    answers.push(await send(MAIL, '192.0.2.4'), await send('nobody@example.test'));
    expect(new Set(answers.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify({ status: 200, body: { ok: true } })]));
    expect(mails).toHaveLength(1);
  });
  it('answers before anybody is looked up', async () => {
    await forgot.POST(new Request('https://x.test/', { method: 'POST', body: JSON.stringify({ action: 'send', email: MAIL }) }));
    expect(db.log.some((q) => q.table === 'athletes')).toBe(false);
    expect(later).toHaveLength(1);
  });
  it('a wrong code, a sign-in code and an unknown address are one answer, and nothing is saved', async () => {
    const wrong = { status: 400, body: code('wrong_code') };
    await send();
    const other = last() === '123456' ? '654321' : '123456';
    expect(await save(other)).toEqual(wrong);
    expect(await save('12')).toEqual(wrong);
    expect(await save(last(), NEXT, 'nobody@example.test')).toEqual(wrong);
    db.tables.login_codes.forEach((c) => { c.email = MAIL; });
    expect(await save(last())).toEqual(wrong);
    expect(db.tables.member_passwords).toEqual([]);
  });
  it('makes the same reads for a member with no code and for an unknown address', async () => {
    const reads = async (email: string) => {
      const from = db.log.length;
      await save('123456', NEXT, email);
      return db.log.slice(from).map((q) => `${q.op} ${q.table} ${q.columns ?? ''} ${q.filters.map((f) => f.split('=')[0]).join()}`);
    };
    expect(await reads('nobody@example.test')).toEqual(await reads(MAIL));
  });
  it('five tries from one place; another place still gets in, however many tried', async () => {
    await send();
    for (let i = 0; i < 5; i++) await save(wrong(), NEXT, MAIL, '192.0.2.9');
    expect(await save(wrong(), NEXT, MAIL, '192.0.2.9')).toEqual({ status: 429, body: code('too_many') });
    await send(MAIL, '198.51.100.7');
    expect((await save(last(), NEXT, MAIL, '198.51.100.7')).status).toBe(200);
  });
  it('tries and requests from other networks never use up a code, or the next one, of the network that asked', async () => {
    await send();
    const mine = last();
    for (let net = 20; net < 23; net++) for (let i = 0; i < 5; i++) await save(wrong(mine), NEXT, MAIL, `192.0.2.${net}`);
    expect(db.tables.login_codes[0].attempts).toBe(0);
    for (let i = 0; i < 3; i++) await send(MAIL, '192.0.2.30');
    expect(mails).toHaveLength(4);
    await send();
    expect(mails).toHaveLength(5);
    expect((await save(mine)).status).toBe(200);
    // Every other code of theirs went with it.
    expect(db.tables.login_codes).toEqual([]);
  }, 30_000);
  it('a code read on another network works too, and the tries at it from all of them together have an end', async () => {
    await send();
    expect((await save(last(), NEXT, MAIL, '192.0.2.40')).status).toBe(200);
    db.tables.member_password_tries = [];
    await send();
    const answers: number[] = [];
    for (let net = 50; net < 53; net++) for (let i = 0; i < 4; i++) answers.push((await save(wrong(), NEXT, MAIL, `192.0.2.${net}`)).status);
    expect(answers).toEqual([...Array(10).fill(400), 429, 429]);
    expect((await save(last(), NEXT, MAIL, '192.0.2.60')).status).toBe(429);
    // The same for an address the club does not know.
    const unknown: number[] = [];
    for (let net = 50; net < 53; net++) for (let i = 0; i < 4; i++) unknown.push((await save(wrong(), NEXT, 'nobody@example.test', `192.0.2.${net}`)).status);
    expect(unknown).toEqual(answers);
    expect((await save(last())).status).toBe(200);
  }, 30_000);
  it('a code mailed to the old address is worth nothing once the address changed', async () => {
    await send();
    db.tables.athletes[0].email = 'new@example.test';
    for (const email of [MAIL, 'new@example.test']) expect(await save(last(), NEXT, email)).toEqual({ status: 400, body: code('wrong_code') });
    expect(db.tables.member_passwords).toEqual([]);
  });
  it('nor under 21 by the date on the request alone, nor with no date', async () => {
    db.tables.athletes[0].birth_date = null;
    await send();
    expect(mails).toEqual([]);
    db.tables.signup_requests.push({ id: 'r', email: 'old@example.test', status: 'approved', athlete_id: ME, intake: { joiner: { birthDate: '2010-01-01', guardianPhone: null, proven: 'x' } } });
    await send();
    expect(mails).toEqual([]);
    expect(await reset()).toEqual({ status: 403, body: code('not_available') });
  });
  it('of two at once with one code, one goes on; a save that failed gives the code back', async () => {
    await send();
    const both = await Promise.all([save(last()), save(last(), PASS)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    let broken = true;
    start({ fail: (q) => (broken && q.table === 'member_passwords' && q.op === 'upsert' ? { code: '57014', message: 'timeout' } : null) });
    await send();
    expect(await save(last())).toEqual({ status: 503, body: code('unavailable') });
    broken = false;
    expect((await save(last())).status).toBe(200);
  });
});

describe('a known password', () => {
  const sha = (p: string) => createHash('sha1').update(p).digest('hex').toUpperCase();
  it('is refused, the code still works, and only five characters of its hash go out', async () => {
    await send();
    list = `${'0'.repeat(35)}:3\r\n${sha(NEXT).slice(5)}:12\r\n`;
    expect(await save(last())).toEqual({ status: 400, body: code('known_password') });
    expect(asked).toEqual([`https://api.pwnedpasswords.com/range/${sha(NEXT).slice(0, 5)}`]);
    list = `${sha(NEXT).slice(5)}:0`;   // a line that only fills up the answer
    expect((await save(last())).status).toBe(200);
  });
  it('the list does not answer: try again, and nothing is saved', async () => {
    await send();
    listOk = false;
    expect(await save(last())).toEqual({ status: 503, body: code('unavailable') });
    expect(db.tables.member_passwords).toEqual([]);
  });
});

describe('a link from an admin', () => {
  it('goes to the address on the account, is told to the member, and works once', async () => {
    expect(await reset()).toEqual({ status: 200, body: { ok: true, sent: true } });
    expect(mails.map((m) => [m.kind, m.email, m.change])).toEqual([['link', MAIL, undefined], ['changed', MAIL, 'link']]);
    expect(mails[0].link).toMatch(/^https:\/\/[^/]+\/choose-password#t=[\w-]{43}$/);
    expect(db.tables.member_password_links).toMatchObject([{ athlete_id: ME, sent_by: BOSS, used_at: null }]);
    expect(JSON.stringify(db.tables.member_password_links)).not.toMatch(new RegExp(`${tokenOf()}|example`));
    expect(await post(linkUse, { token: tokenOf(), password: NEXT })).toEqual({ status: 200, body: { ok: true } });
    expect(await kept(NEXT)).toBe(true);
    expect(db.tables.member_password_links[0].used_at).toEqual(expect.any(String));
    expect(await post(linkUse, { token: tokenOf(), password: PASS })).toEqual({ status: 400, body: code('bad_link') });
  });
  it('not after an hour, not after the address changed, not after a newer one, and not a made-up one', async () => {
    const bad = { status: 400, body: code('bad_link') };
    await reset();
    db.tables.member_password_links[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect(await post(linkUse, { token: tokenOf(), password: NEXT })).toEqual(bad);
    await reset();
    const older = tokenOf();
    await reset();
    expect(await post(linkUse, { token: older, password: NEXT })).toEqual(bad);
    db.tables.athletes[0].email = 'new@example.test';
    expect(await post(linkUse, { token: tokenOf(), password: NEXT })).toEqual(bad);
    for (const token of ['x', null, 'a'.repeat(43)]) expect(await post(linkUse, { token, password: NEXT })).toEqual(bad);
    expect(db.tables.member_passwords).toEqual([]);
  });
  it('only an admin, as themselves, for somebody else, and never for more rights than their own', async () => {
    const boss = caller;
    for (const over of [{ role: 'coach', roles: ['coach'] }, { viewingAsBy: 'x@example.test' }, { athleteId: null }]) {
      caller = { ...boss, ...over };
      expect(await reset()).toEqual({ status: 403, body: code('admin_required') });
    }
    caller = boss;
    expect(await reset(BOSS)).toEqual({ status: 409, body: code('not_yourself') });
    expect(await reset(OWNER)).toEqual({ status: 403, body: code('more_rights') });
    // The role was taken away, and the session does not know yet.
    db.tables.athletes[1].role = 'runner'; db.tables.athletes[0].role = 'coach';
    expect(await reset()).toEqual({ status: 403, body: code('more_rights') });
    expect(mails).toEqual([]);
  });
  it('not to an address of the last seven days, not under 21, three a day, and not before there is a page', async () => {
    db.tables.onboarding_events.push({ id: 'e', step: 'email_added', athlete_id: ME, ...now() });
    expect(await reset()).toEqual({ status: 409, body: code('address_new') });
    db.tables.onboarding_events[0].created_at = new Date(Date.now() - 8 * 86_400_000).toISOString();
    for (let i = 0; i < 3; i++) expect((await reset()).status).toBe(200);
    expect(await reset()).toEqual({ status: 429, body: code('too_many') });
    expect(db.tables.member_password_links).toHaveLength(3);
    db.tables.athletes[0].is_youth = true;
    expect(await reset()).toEqual({ status: 403, body: code('not_available') });
    vi.stubEnv('PASSWORD_LINK_PAGE', '');
    expect(await reset()).toEqual({ status: 503, body: code('no_page') });
    expect(['//evil.example', 'https://evil.example', '/a?b', ' /ok/page '].map((p) => linkPage(p))).toEqual([null, null, null, '/ok/page']);
  });
  it('before its table: not available for now', async () => {
    const { member_password_links: _l, ...rest } = SCHEMA;
    start({ schema: rest });
    expect(await reset()).toEqual({ status: 503, body: code('unavailable') });
  });
  it('the draft: no foreign key leads to it, and its rows go with the athlete', () => {
    const sql = readFileSync('supabase/drafts/member_password_links.NOT-RUN.sql', 'utf8');
    expect(sql).toMatch(/^-- DRAFT, NOT RUN/);
    expect(sql.replace(/--[^\n]*/g, '')).not.toMatch(/REFERENCES|FOREIGN KEY/i);
    expect(sql).toContain('DELETE FROM public.member_password_links WHERE athlete_id = OLD.id;');
  });
});
