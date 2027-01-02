// The new way in (task 16, lib/join-flow), flag native_join_flow. The real routes on an in-memory
// database; synthetic people only, no mail and no push leaves.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID as uuid } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { onMovedClock } from './helpers/moved-clock';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let broken = '';
/** A table that cannot be read at all. */
let unread = '';
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'status_grant_used_at', 'notify_opt_in_at', 'notify_email', 'apple_sub', 'athlete_id', 'approved_by', 'approved_at', 'rejected_at', 'rejected_by', 'created_at'],
    athletes: ['id', 'email', 'name', 'status', 'approved', 'group_id', 'role', 'extra_roles', 'is_super_user', 'is_approver', 'is_academy', 'apple_sub', 'invite_token_used_at', 'created_at'],
    groups: ['id', 'name', 'coach_id'],
    login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
    onboarding_events: ['id', 'step', 'app_version', 'meta', 'signup_request_id', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  defaults: { login_codes: () => ({ id: uuid(), attempts: 0 }), signup_requests: () => ({ id: uuid(), athlete_id: null }), onboarding_events: () => ({ id: uuid() }) },
  fail: (q) => (q.table === unread ? { code: '57014', message: 'timeout' } : clash(q as Any) ? { code: '23505', message: 'duplicate' } : `${q.table}:${q.op}` === broken ? { code: 'XX000', message: 'Failing row contains (1994-03-14)' } : null),
});
/** 083: one waiting request for an address. */
const clash = (q: Any): boolean => q.table === 'signup_requests' && !!q.payload?.email && (q.op === 'insert' ? q.payload.status === 'pending' : q.op === 'update')
  && db.tables.signup_requests.some((r) => r.status === 'pending' && r.email === q.payload.email && !q.filters.includes(`id=eq.${r.id}`));
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t) }) }));
const jobs: Array<Promise<unknown>> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { jobs.push(f()); } }));
const sent = vi.hoisted(() => [] as Array<Any>);
let mail: Any = { ok: true, status: 'sent' };
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Any) => { sent.push(m); return mail; } }));
const pushed = vi.hoisted(() => [] as Array<Any>);
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (m: Any) => { pushed.push(m); } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
const minted = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: async (_d: unknown, m: Any) => { minted.push(m.id); return { ok: true, body: { ok: true, email: m.email, athleteId: m.id, session: { access_token: 'a' } } }; } }));
vi.mock('@/lib/auth/invite-token', async (orig) => ({ ...(await orig<object>()), inviteTokenSpent: async () => false, stampSignedIn: async () => {} }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => true, deviceFromUa: () => 'test' }));
const reported = vi.hoisted(() => [] as unknown[]);
vi.mock('@/lib/sentry/report-route-error', () => ({ reportRouteError: (_r: string, e: unknown) => { reported.push(e); } }));
let apple: Any = null;
vi.mock('@/lib/auth/apple-identity', async (orig) => ({ ...(await orig<object>()), verifyAppleIdentityToken: async () => apple }));
let user: Any = null;
/** Every time a typed code is compared with a live one. */
const compared = vi.hoisted(() => ({ n: 0 }));
vi.mock('@/lib/auth/email-code', async (orig) => { const real = await orig<typeof import('@/lib/auth/email-code')>(); return { ...real, codeMatches: (...a: Parameters<typeof real.codeMatches>) => { compared.n++; return real.codeMatches(...a); } }; });
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'no' }) }));

const R = {
  code: (await import('@/app/api/public/join/code/route')).POST,
  verify: (await import('@/app/api/public/join/verify/route')).POST,
  request: (await import('@/app/api/public/join/request/route')).POST,
  status: (await import('@/app/api/public/join/status/route')).POST,
  correct: (await import('@/app/api/public/join/correct/route')).POST,
  heard: (await import('@/app/api/onboarding/heard/route')).POST,
  oldForm: (await import('@/app/api/public/signup/route')).POST,
  emailCode: (await import('@/app/api/auth/email-code/route')).POST,
  oldStatus: (await import('@/app/api/public/signup/status/route')).POST,
};
const { addressProven, readJoiner, staffJoiner } = await import('@/lib/join-flow/joiner');
const { cleanIntake } = await import('@/lib/join/intake');
const { resolveClubScope, FEATURES } = await import('@/lib/features/flags');
const { __resetRateLimit } = await import('@/lib/onboarding/signup-status');
const { eraseJoinAnswers } = await import('@/lib/join-flow/erase');

let ip = '10.0.0.1';
const call = async (r: keyof typeof R, body: object) => {
  const res = await R[r](new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) }));
  await Promise.all(jobs.splice(0));
  return { status: res.status, json: (await res.json()) as Any, res };
};
const codeOf = (to: string) => String(sent.filter((m) => m.template === 'login_code' && m.to === to).at(-1)?.subject).slice(-6);
const NOA = 'noa@example.test';
const verified = async (email = NOA) => { await call('code', { email }); return (await call('verify', { email, code: codeOf(email) })).json; };
const FORM = { fullName: 'Noa Barak', birthDate: '1994-03-14', channel: 'app_ios' };
const sendForm = async (email = NOA, more: object = {}) => (await call('request', { proof: (await verified(email)).proof, ...FORM, ...more })).json;
const rows = () => db.tables.signup_requests;
const flag = (feature: string, enabled = true) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled });
interface Person { id: string; email: string; name: string; status: string; approved: boolean; role: string; created_at: string; group_id?: string; is_academy?: boolean }
const person = (email: string, more: object = {}) => { const p: Person = { id: uuid(), email, name: 'Dana Levi', status: 'active', approved: true, role: 'runner', created_at: new Date().toISOString(), ...more }; db.tables.athletes.push(p as unknown as Record<string, unknown>); return p; };
const approve = (row: Any) => { const p = person(row.email, { status: 'invited' }); Object.assign(row, { status: 'approved', approved_at: new Date().toISOString(), athlete_id: p.id }); return p; };

beforeEach(() => {
  vi.unstubAllEnvs(); vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  db = make(); broken = ''; unread = ''; mail = { ok: true, status: 'sent' }; apple = null; user = null; ip = '10.0.0.1';
  sent.length = pushed.length = minted.length = reported.length = 0;
  __resetRateLimit();
  flag('native_join_flow'); flag('signup_rejection_mail');
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('the switch', () => {
  it('is off by default, and counts as off while the mail after a "no" is off', () => {
    expect(FEATURES.native_join_flow.defaultEnabled).toBe(false);
    const on = (f: string) => ({ feature: f, scope_type: 'club' as const, scope_id: '*', enabled: true });
    expect(resolveClubScope('native_join_flow', [on('native_join_flow')])).toBe(false);
    expect(resolveClubScope('native_join_flow', [on('native_join_flow'), on('signup_rejection_mail')])).toBe(true);
  });
  it.each(['native_join_flow', 'signup_rejection_mail'])('%s off: every route says off, reads nothing else, writes and mails nothing', async (f) => {
    db.tables.feature_enablements.find((r) => r.feature === f)!.enabled = false;
    user = { athleteId: 'a' };
    for (const r of ['code', 'verify', 'request', 'status', 'correct', 'heard'] as const) expect(await call(r, { email: NOA })).toMatchObject({ status: 404, json: { error: 'off', code: 'off' } });
    expect(new Set(db.log.map((q) => q.table))).toEqual(new Set(['feature_enablements']));
    expect(sent).toEqual([]);
  });
});

describe('asking for a code', () => {
  it('the same answer and the same mail for a member, somebody removed, somebody waiting and a stranger', async () => {
    person('member@example.test'); person('removed@example.test', { status: 'removed' });
    rows().push({ id: uuid(), email: 'waiting@example.test', status: 'pending', intake: null, created_at: new Date().toISOString() });
    const all = [];
    for (const who of ['member', 'removed', 'waiting', 'nobody']) all.push(await call('code', { email: `${who}@example.test` }));
    for (const a of all) expect([a.status, a.json, a.res.headers.get('cache-control')]).toEqual([200, { ok: true, expiresInSeconds: 600, resendAfterSeconds: 30 }, 'no-store']);
    const words = sent.map((m) => (m.html as string).replace(/\d{3} ?\d{3}/g, '#'));
    expect(sent.map((m) => m.to)).toHaveLength(4);
    expect(new Set(words).size).toBe(1);
    // Only the log knows the difference, and it does not keep a stranger's address.
    expect(sent.map((m) => !!m.logNoAddress)).toEqual([false, false, true, true]);
  });
  it('answers before anybody is looked up, and a mail that fails is not told', async () => {
    mail = { ok: false, status: 'failed', code: 'x' };
    db.log.length = 0;
    const res = await R.code(new Request('https://x.test/', { method: 'POST', body: JSON.stringify({ email: NOA }) }));
    expect(res.status).toBe(200);
    await Promise.all(jobs.splice(0));
    const src = readFileSync('src/app/api/public/join/code/route.ts', 'utf8');
    expect(src).not.toMatch(/athletes|signup_requests/);
  });
  it.each(['', 'x', 'a*b@example.test', '*@example.test', 'a b@example.test', 'strava_1@strava.madregot.local', 'x@invalid', 'a,b@example.test'])('refuses %j', async (email) => {
    expect(await call('code', { email })).toMatchObject({ status: 400, json: { error: 'invalid-email' } });
    expect(sent).toEqual([]);
  });
  it('three in a quarter of an hour from one network; another network still gets one', async () => {
    person(NOA);
    for (let i = 0; i < 3; i++) expect((await call('code', { email: NOA })).status).toBe(200);
    expect(await call('code', { email: NOA })).toMatchObject({ status: 429, json: { error: 'too-many' } });
    ip = '10.0.0.2';
    expect((await call('code', { email: NOA })).status).toBe(200);
    expect(sent).toHaveLength(4);
  });
  it('a flood at a member\'s address from many networks ends with its quarter of an hour, not with the day', async () => {
    db.tables.athletes.push({ id: 'm', email: NOA, name: 'Noa', status: 'active', approved: true });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let hour = 0; hour < 3; hour++) {
        for (let n = 0; n < 24; n++) { ip = `10.${hour}.1.${n}`; await call('code', { email: NOA }); }
        expect((await call('code', { email: NOA })).status).toBe(429);
        vi.setSystemTime(Date.now() + 3_600_000);
      }
      ip = '10.9.9.9';
      expect((await call('code', { email: NOA })).status).toBe(200);
    } finally { vi.useRealTimers(); }
  });
  it('many at once do not pass together', async () => {
    person(NOA);
    await Promise.all(Array.from({ length: 12 }, () => call('code', { email: NOA })));
    expect(sent.length).toBeLessThanOrEqual(3);
  });
  it('one stranger gets three a day whatever the network, a member goes on', async () => {
    person('member@example.test');
    for (let i = 0; i < 5; i++) { ip = `10.1.0.${i}`; expect((await call('code', { email: NOA })).status).toBe(200); await call('code', { email: 'member@example.test' }); }
    expect(sent.filter((m) => m.to === NOA)).toHaveLength(3);
    expect(sent.filter((m) => m.to === 'member@example.test')).toHaveLength(5);
  });
  it('a flood of strangers stops at the total, tells staff once at half, and members still get codes', async () => {
    vi.stubEnv('JOIN_CODES_NEW_HOUR', '6'); person('member@example.test');
    for (let i = 0; i < 10; i++) { ip = `10.2.0.${i}`; expect((await call('code', { email: `s${i}@example.test` })).status).toBe(200); }
    expect(sent.filter((m) => m.template === 'login_code')).toHaveLength(6);
    expect(sent.filter((m) => m.template === 'admin_join_code_load')).toHaveLength(1);
    expect(JSON.stringify(sent.find((m) => m.template === 'admin_join_code_load'))).not.toMatch(/s\d@example/);
    await call('code', { email: 'member@example.test' });
    expect(sent.at(-1).to).toBe('member@example.test');
  });
  it('one home on IPv6 is one network', async () => {
    const { networkOf } = await import('@/lib/join-flow/limits');
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe(networkOf('2001:0db8:0001:0002:bbbb:1:2:3'));
    expect(networkOf('2001:db8:1:3::1')).not.toBe(networkOf('2001:db8:1:2::1'));
    expect(networkOf('::ffff:10.0.0.1')).toBe('10.0.0.1');
  });
  it('the counting rows hold no address and no network', async () => {
    await call('code', { email: NOA });
    expect(JSON.stringify(db.tables.onboarding_events)).not.toMatch(/example\.test|10\.0\.0/);
  });
  it('cannot count: nobody unknown gets a mail', async () => {
    broken = 'onboarding_events:insert';
    expect((await call('code', { email: NOA })).status).toBe(500);
    expect(sent).toEqual([]);
  });
});

describe('checking the code', () => {
  it('one error for wrong, missing, old and used up; the right one after five is too late', async () => {
    const bad = { status: 401, json: { error: 'bad-code' } };
    expect(await call('verify', { email: NOA, code: '123456' })).toMatchObject(bad);
    await call('code', { email: NOA });
    const right = codeOf(NOA); const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect(await call('verify', { email: NOA, code: wrong })).toMatchObject(bad);
    expect(await call('verify', { email: NOA, code: right })).toMatchObject(bad);
    await call('code', { email: NOA });
    db.tables.login_codes.at(-1)!.expires_at = new Date(Date.now() - 1).toISOString();
    expect(await call('verify', { email: NOA, code: codeOf(NOA) })).toMatchObject(bad);
  });
  // 30 in a million a quarter of an hour is about 0.3% a day for one chosen member: the level of today's email code.
  // A larger limit for an address, more tries for a code, or a try that is not charged to every code it meets raises it.
  it.each([['one code at a time', 1], ['all codes first', 99]])('a quarter of an hour allows 30 guesses at one member at most: %s', async (_n, batch) => {
    person(NOA); compared.n = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const wrong = () => { const real = sent.map((m) => String(m.subject).slice(-6)); let c = 0; while (real.includes(String(c).padStart(6, '0'))) c++; return String(c).padStart(6, '0'); };
      const guess = async () => { for (let i = 0; i < 12; i++) await Promise.all([1, 2, 3].map(() => call('verify', { email: NOA, code: wrong() }))); };
      let codes = 0;
      for (let n = 0; n < 40; n++) {
        ip = `10.77.0.${n}`;
        if ((await call('code', { email: NOA })).status === 200) codes++;
        if ((n + 1) % batch === 0) await guess();
      }
      await guess();
      expect(codes).toBe(6);
      expect(compared.n).toBeGreaterThan(0);
      expect(compared.n).toBeLessThanOrEqual(30);
    } finally { vi.useRealTimers(); }
  });
  it('a wrong try counts on every live code; the right one still works after four', async () => {
    person(NOA);
    await call('code', { email: NOA }); const first = codeOf(NOA);
    await call('code', { email: NOA });
    const wrong = ['000000', '111111', '222222'].find((c) => c !== first && c !== codeOf(NOA))!;
    for (let i = 0; i < 4; i++) await call('verify', { email: NOA, code: wrong });
    expect(db.tables.login_codes.map((c) => c.attempts)).toEqual([4, 4]);
    expect((await call('verify', { email: NOA, code: first })).json.state).toBe('member');
  });
  it('twenty tries at once compare at most once for a count', async () => {
    await call('code', { email: NOA });
    await Promise.all(Array.from({ length: 20 }, () => call('verify', { email: NOA, code: 'abc123456' })));
    expect(db.tables.login_codes[0].attempts).toBeLessThanOrEqual(5);
  });
  it('a member gets today\'s session, once for a code', async () => {
    const p = person(NOA);
    expect(await verified()).toMatchObject({ ok: true, state: 'member', athleteId: p.id, session: { access_token: 'a' } });
    expect(await call('verify', { email: NOA, code: codeOf(NOA) })).toMatchObject({ status: 401 });
    expect(minted).toEqual([p.id]);
  });
  it.each([
    ['removed', { status: 'removed' }, 'closed'], ['disconnected', { status: 'disconnected' }, 'closed'],
    ['never approved', { approved: false, status: 'invited' }, 'new'], ['never approved, in the academy', { approved: false, status: 'invited', is_academy: true }, 'waiting'], ['active and not approved', { approved: false }, 'waiting'], ['declined and removed', { approved: false, status: 'removed' }, 'declined'],
    ['a pause', { status: 'paused' }, 'member'],
  ])('%s', async (_n, more, state) => {
    person(NOA, more);
    expect((await verified()).state).toBe(state);
    expect(minted).toHaveLength(state === 'member' ? 1 : 0);
  });
  it('a stranger: "new", with a proof and nothing else', async () => {
    expect(await verified()).toEqual({ ok: true, state: 'new', proof: expect.stringMatching(/^p1\./) });
  });
  it.each(['athletes:select', 'signup_requests:select'])('could not read %s: failed, never "new", and the code is not used up', async (what) => {
    await call('code', { email: NOA });
    broken = what;
    expect(await call('verify', { email: NOA, code: codeOf(NOA) })).toMatchObject({ status: 500, json: { error: 'failed' } });
    broken = '';
    expect((await call('verify', { email: NOA, code: codeOf(NOA) })).json.state).toBe('new');
  });
  it('an address kept in capitals is not "new"', async () => {
    person('Noa@Example.test');
    await call('code', { email: NOA });
    expect((await call('verify', { email: NOA, code: codeOf(NOA) })).status).toBe(500);
    expect(minted).toEqual([]);
  });
});

describe('today\'s email code next to the new flow', () => {
  const send = () => call('emailCode', { action: 'send', email: NOA });
  const typed = (code: string) => call('emailCode', { action: 'verify', email: NOA, code });
  const wrong = () => { const real = sent.map((m) => String(m.subject).slice(-6)); return Array.from({ length: 99 }, (_, i) => String(i).padStart(6, '0')).find((c) => !real.includes(c))!; };
  const tries = () => db.tables.login_codes.map((c) => c.attempts);
  const off: Array<[string, () => void]> = [
    ['off', () => { db.tables.feature_enablements = []; }],
    ['on without the mail after a "no"', () => { db.tables.feature_enablements.pop(); }],
    ['cannot be read', () => { broken = 'feature_enablements:select'; }],
    ['answers nothing', () => { const from = db.client.from.bind(db.client); (db.client as Any).from = (t: string) => { if (t !== 'feature_enablements') return from(t); const q: Any = new Proxy({}, { get: (_o, k) => (k === 'then' ? () => {} : () => q) }); return q; }; }],
  ];
  it.each(off)('switch %s: exactly as today: only the newest code is charged, and older ones still open', async (name, set) => {
    // A switch that answers nothing holds up every one of these for 300 ms, and no longer; any other holds up none.
    const typedNow = async (code: string) => { const { value, ms } = await onMovedClock(() => typed(code)); expect(ms).toBe(name === 'answers nothing' ? 300 : 0); return value; };
    const p = person(NOA); await send(); const first = codeOf(NOA); db.tables.login_codes[0].created_at = new Date(Date.now() - 60_000).toISOString(); await send(); set();
    for (let i = 0; i < 4; i++) expect(await typedNow(wrong())).toMatchObject({ status: 401, json: { error: 'wrong-code', left: 4 - i } });
    expect(tries()).toEqual([0, 4]);
    expect(await typedNow(first)).toMatchObject({ status: 200, json: { athleteId: p.id, session: { access_token: 'a' } } });
    expect(tries()).toEqual([]);
    await send(); for (let i = 0; i < 5; i++) await typedNow(wrong());
    expect(await typedNow(codeOf(NOA))).toMatchObject({ status: 401, json: { error: 'expired' } });
  });
  it('on: the same answers, a wrong try is charged to every live code, and an older code still opens', async () => {
    const p = person(NOA); await send(); const first = codeOf(NOA); db.tables.login_codes[0].created_at = new Date(Date.now() - 60_000).toISOString(); await send();
    for (let i = 0; i < 4; i++) expect(await typed(wrong())).toMatchObject({ status: 401, json: { error: 'wrong-code', left: 4 - i } });
    expect(tries()).toEqual([4, 4]);
    expect(await typed(first)).toMatchObject({ status: 200, json: { athleteId: p.id, session: { access_token: 'a' } } });
    await send(); for (let i = 0; i < 5; i++) await typed(wrong());
    expect(await typed(codeOf(NOA))).toMatchObject({ status: 401, json: { error: 'expired' } });
  });
  it.each([['a code at a time', 1], ['all codes first', 99]])('on: both routes together allow 30 guesses in a quarter of an hour at most: %s', async (_n, batch) => {
    person(NOA); compared.n = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const guess = async () => { for (let i = 0; i < 12; i++) await Promise.all([typed(wrong()), call('verify', { email: NOA, code: wrong() }), typed(wrong())]); };
      // Today's route first, many at once: its own limit is counted before it writes, so these can pass together.
      await Promise.all(Array.from({ length: 5 }, send));
      if (batch === 1) await guess();
      for (let n = 0; n < 12; n++) {
        ip = `10.78.0.${n}`; await call('code', { email: NOA });
        if ((n + 1) % batch === 0) await guess();
      }
      await guess();
      expect(db.tables.login_codes.length).toBeGreaterThan(6);
      expect(compared.n).toBeGreaterThan(20);
      if (batch === 1) {
        // Used up, with a new code that lives: said as it is, and logged without the address.
        const log = vi.mocked(console.warn); log.mockClear();
        db.tables.login_codes.push({ id: 'new', email: NOA, code_hash: 'x', attempts: 0, expires_at: new Date(Date.now() + 600_000).toISOString(), created_at: new Date(Date.now() + 1).toISOString() });
        expect(await typed(wrong())).toMatchObject({ status: 429, json: { error: 'too-many' } });
        expect(log.mock.calls).toEqual([['[login-code] the guesses of a quarter of an hour are used up for one address']]);
        expect(await call('verify', { email: NOA, code: wrong() })).toMatchObject({ status: 401, json: { error: 'bad-code' } });
        db.tables.login_codes.pop();
      }
      expect(compared.n).toBeLessThanOrEqual(30);
      vi.setSystemTime(Date.now() + 16 * 60_000); ip = '10.78.1.1';
      await call('code', { email: NOA });
      expect((await call('verify', { email: NOA, code: codeOf(NOA) })).json.state).toBe('member');
    } finally { vi.useRealTimers(); }
  });
});

describe('sending the form', () => {
  it('one waiting request; staff and the person are told; no age and no parent in the answer, a mail or a push', async () => {
    const r = await sendForm(NOA, { phone: '050-000-0000' });
    expect(r).toEqual({ ok: true, state: 'waiting', created: true, key: expect.stringMatching(/^k1\./), sentAt: expect.any(String), details: { email: NOA, fullName: 'Noa Barak', phone: '050-000-0000' }, request: { id: rows()[0].id, secret: expect.any(String), createdAt: expect.any(String) } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'pending', source: 'public-form', channel: 'app_ios' });
    expect(readJoiner(rows()[0].intake)).toMatchObject({ birthDate: '1994-03-14', guardianPhone: null });
    expect(sent.map((m) => m.template)).toEqual(['login_code', 'admin_new_signup_request', 'registration_received']);
    expect(pushed).toEqual([expect.objectContaining({ kind: 'signup_request', approversOnly: true })]);
    // The year on its own: a random six-digit sign-in code such as 199474 holds the same four digits.
    expect(JSON.stringify([r, sent, pushed.map((p) => p.copy('he'))])).not.toMatch(/(?<!\d)1994(?!\d)|birth|guardian/);
  });
  it('the proof makes one request: again gives the same one, and after the decision it is over', async () => {
    const { proof } = await verified();
    await call('request', { proof, ...FORM });
    const again = await call('request', { proof, ...FORM, fullName: 'Other Name' });
    expect(again.json).toMatchObject({ created: false, details: { fullName: 'Noa Barak' } });
    expect(again.json.request).toBeUndefined();
    expect(rows()).toHaveLength(1);
    rows()[0].status = 'rejected';
    expect(await call('request', { proof, ...FORM })).toMatchObject({ status: 401, json: { error: 'proof' } });
  });
  it.each([
    ['name', { fullName: 'נועה' }], ['name', { fullName: '' }], ['phone', { phone: '12' }],
    ['birth-date', { birthDate: undefined }], ['birth-date', { birthDate: '2001-02-30' }], ['birth-date', { birthDate: '1890-01-01' }],
    ['birth-date', { birthDate: `${new Date(Date.now() + 2 * 3_600_000).getUTCFullYear()}-01-01` }], ['birth-date', { birthDate: '2999-01-01' }],
  ])('%s', async (error, more) => {
    const { proof } = await verified();
    expect(await call('request', { proof, ...FORM, ...more })).toMatchObject({ status: 422, json: { error } });
    expect(rows()).toEqual([]);
  });
  it('16 and 17 need a parent\'s phone, 18 does not keep one, under 16 leaves nothing: by the date in Israel', async () => {
    // 23:30 UTC on 25.12 is already 26.12 in Israel.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-25T23:30:00Z') });
    try {
      const { proof } = await verified();
      const before = JSON.stringify(db.tables);
      const young = await call('request', { proof, ...FORM, birthDate: '2010-12-27', guardianPhone: '050-000-0001' });
      expect(young).toMatchObject({ status: 422, json: { error: 'no-program' } });
      expect(JSON.stringify(db.tables)).toBe(before);
      expect(await call('request', { proof, ...FORM, birthDate: '2010-12-26' })).toMatchObject({ status: 422, json: { error: 'guardian-phone' } });
      expect((await call('request', { proof, ...FORM, birthDate: '2008-12-26', guardianPhone: '050-000-0001' })).json.created).toBe(true);
      expect(readJoiner(rows()[0].intake)!.guardianPhone).toBeNull();
      await call('request', { proof: (await verified('gil@example.test')).proof, ...FORM, birthDate: '2008-12-27', guardianPhone: '050-000-0001' });
      expect(staffJoiner(rows()[1].intake, 'gil@example.test')).toEqual({ birthDate: '2008-12-27', guardianPhone: '050-000-0001', minor: true, addressProven: true, birthDateChanged: false, replaced: false, stravaWaiting: false });
    } finally { vi.useRealTimers(); }
  });
  it('a made-up proof, a key in its place, and an old proof are refused', async () => {
    const { key } = await sendForm();
    for (const proof of [undefined, 'p1.x.y', key, (key as string).replace(/^k1/, 'p1')]) expect(await call('request', { proof, ...FORM })).toMatchObject({ status: 401, json: { error: 'proof' } });
    const { proof } = await verified('gil@example.test');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 });
    try { expect((await call('request', { proof, ...FORM })).status).toBe(401); } finally { vi.useRealTimers(); }
  });
  it('three requests a day for an address', async () => {
    for (let i = 0; i < 3; i++) rows().push({ id: uuid(), email: NOA, status: 'rejected', intake: null, created_at: new Date().toISOString() });
    const { proof, state } = await verified();
    expect(state).toBe('declined');
    expect(await call('request', { proof, ...FORM })).toMatchObject({ status: 429, json: { error: 'too-many' } });
  });
});

describe('somebody else sent today\'s form with my address', () => {
  const stranger = async () => (await call('oldForm', { email: NOA, fullName: 'Not Noa', phone: '0529999999', onb: 'v2' })).json.request;
  it('I am never shown their details, my form takes its place, and their phone is out', async () => {
    const theirs = await stranger();
    rows()[0].apple_sub = 'theirs'; rows()[0].notify_email = 'other@example.test';
    const v = await verified();
    expect(v).toEqual({ ok: true, state: 'new', proof: expect.any(String) });
    const mine = (await call('request', { proof: v.proof, ...FORM })).json;
    expect(mine).toMatchObject({ created: true, details: { fullName: 'Noa Barak', phone: null } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ full_name: 'Noa Barak', apple_sub: null, notify_email: null });
    expect(staffJoiner(rows()[0].intake, NOA)).toMatchObject({ addressProven: true, replaced: true });
    approve(rows()[0]);
    expect((await call('oldStatus', theirs)).status).toBe(404);
    expect(minted).toEqual([]);
    expect((await call('oldStatus', mine.request)).json.session).toBeTruthy();
  });
  it('taken over while today\'s form is still being saved: their Apple ID is not written on my request', async () => {
    vi.stubEnv('APPLE_BUNDLE_ID', 'app.test'); ip = '10.0.7.1'; // today's form counts by network in memory, over all tests
    apple = { ok: true, claims: { sub: 'theirs', email: 'x@example.test', emailVerified: true } };
    const steps = { 'before their key': 1, 'after their key': 2 };
    for (const [when, turn] of Object.entries(steps)) {
      db = make(); flag('native_join_flow'); flag('signup_rejection_mail');
      let updates = 0; const from = db.client.from.bind(db.client);
      const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
        const q = from(t);
        return t !== 'signup_requests' ? q : new Proxy(q, { get: (o: Any, k) => (k === 'update' ? (v: unknown) => { if (++updates === turn) Object.assign(rows()[0], { status_secret_hash: 'mine', apple_sub: null, full_name: 'Noa Barak' }); return o.update(v); } : typeof o[k] === 'function' ? o[k].bind(o) : o[k]) });
      }) as never);
      await call('oldForm', { email: NOA, fullName: 'Some Body', appleIdentityToken: 't', appleNonce: 'n' });
      spy.mockRestore();
      expect(updates, when).toBe(2);
      expect(rows()[0], when).toMatchObject({ full_name: 'Noa Barak', status_secret_hash: 'mine', apple_sub: null });
    }
  });
  it('today\'s form alone keeps its Apple ID as before, also when its key could not be saved', async () => {
    vi.stubEnv('APPLE_BUNDLE_ID', 'app.test'); ip = '10.0.7.2';
    apple = { ok: true, claims: { sub: 'mine', email: 'x@example.test', emailVerified: true } };
    await call('oldForm', { email: NOA, fullName: 'Noa Barak', appleIdentityToken: 't', appleNonce: 'n' });
    expect(rows()[0]).toMatchObject({ apple_sub: 'mine', status_secret_hash: expect.any(String) });
    const { stampSignupAppleSub } = await import('@/lib/auth/apple-signup');
    Object.assign(rows()[0], { apple_sub: null, status_secret_hash: null });
    expect(await stampSignupAppleSub(db.client as never, rows()[0].id as string, 'mine', 'lost')).toBe(true);
    expect(rows()[0].apple_sub).toBe('mine');
    const old = createMemoryDb({ schema: { signup_requests: ['id', 'apple_sub'] } }); // before migration 189
    old.tables.signup_requests.push({ id: 'r', apple_sub: null });
    expect(await stampSignupAppleSub(old.client as never, 'r', 'mine', 'h')).toBe(true);
    expect(old.tables.signup_requests[0].apple_sub).toBe('mine');
  });
  it('staff are told that a waiting Strava sign-in left this address', async () => {
    user = { email: 'coach@example.test', athleteId: 'c', canApprove: true, isStaff: true };
    await sendForm();
    const { GET } = await import('@/app/api/admin/join-requests/route');
    const seen = async () => ((await (await GET(new Request('https://x.test/'))).json()) as Any).requests.find((r: Any) => r.email === NOA).joiner.stravaWaiting;
    db.tables.groups.push({ id: 'g1', name: 'Pack 1' });
    expect(await seen()).toBe(false);
    rows().push({ id: 's', email: 'strava_5@strava.madregot.local', notify_email: 'Noa@example.test', athlete_id: 'shell', status: 'pending', created_at: '2026-12-25T08:00:00Z' });
    expect(await seen()).toBe(true);
    rows()[1].status = 'rejected';
    expect(await seen()).toBe(false);
  });
  it('a waiting account (Strava) is not taken over', async () => {
    rows().push({ id: uuid(), email: NOA, status: 'pending', athlete_id: 'a9', intake: null, created_at: new Date().toISOString() });
    expect(await verified()).toMatchObject({ state: 'waiting', key: null });
  });
});

describe('today\'s routes and a request from the new form', () => {
  it.each([true, false])('the old correction cannot move the address or touch the private answers (switch on: %s)', async (on) => {
    const { request } = await sendForm();
    if (!on) db.tables.feature_enablements = [];
    const before = JSON.stringify(rows()[0].intake);
    expect(await call('oldForm', { email: 'victim@example.test', request })).toMatchObject({ status: 409, json: { error: 'proof-needed', code: 'proof-needed' } });
    expect(await call('oldForm', { email: NOA, fullName: 'Noa B', intake: { race: 'x', joiner: { proven: 'mine' } }, request })).toMatchObject({ status: 200 });
    expect(rows()[0]).toMatchObject({ email: NOA, full_name: 'Noa B' });
    expect(JSON.stringify(rows()[0].intake)).toBe(before);
  });
  it('an address changed behind the proof: no session, and staff see it is not proven', async () => {
    const { request } = await sendForm();
    rows()[0].email = 'victim@example.test';
    expect(staffJoiner(rows()[0].intake, 'victim@example.test')!.addressProven).toBe(false);
    approve(rows()[0]);
    const r = await call('oldStatus', request);
    expect(r.json).toMatchObject({ status: 'approved' });
    expect(r.json.session).toBeUndefined();
    expect(minted).toEqual([]);
  });
  it('the public form cannot send the private answers in', async () => {
    expect(JSON.stringify(cleanIntake({ race: 'x', joiner: { birthDate: '1990-01-01', proven: 'x' } }))).not.toContain('joiner');
  });
});

describe('where does it stand', () => {
  it('waiting, then approved: one entry for the phone that sent it, none for a key alone', async () => {
    const { key, request } = await sendForm();
    const w = (await call('status', { key })).json;
    expect(w).toMatchObject({ state: 'waiting', details: { email: NOA } });
    expect('key' in w).toBe(false);
    db.tables.groups.push({ id: 'g2', name: 'Group 2' });
    approve(rows()[0]).group_id = 'g2';
    const other = (await call('status', { key })).json;
    expect(other).toMatchObject({ state: 'approved', group: { id: 'g2' } });
    expect(other.session).toBeUndefined();
    expect((await call('status', { key, request })).json.session.session).toEqual({ access_token: 'a' });
    expect((await call('status', { key, request })).json.session).toBeUndefined();
    expect(minted).toHaveLength(1);
  });
  it('the one-time entry cannot be checked now: 503, never "approved", and the next poll gets the session', async () => {
    const { key, request } = await sendForm();
    approve(rows()[0]);
    unread = 'coaches';
    expect(await call('status', { key, request })).toMatchObject({ status: 503, json: { error: 'failed', code: 'unavailable' } });
    expect((await call('status', { key })).json).toMatchObject({ state: 'approved' }); // a phone with no entry of its own waits for nothing
    unread = '';
    expect((await call('status', { key, request })).json.session.session).toEqual({ access_token: 'a' });
  });
  it('approved onto a row with a staff right: no session through the new door either, and the grant is unused', async () => {
    const { key, request } = await sendForm();
    Object.assign(approve(rows()[0]), { is_approver: true });
    const r = (await call('status', { key, request })).json;
    expect(r).toMatchObject({ state: 'approved' });
    expect(r.session).toBeUndefined();
    expect(minted).toEqual([]);
    expect(rows()[0].status_grant_used_at ?? null).toBeNull();
  });
  it('a second phone gets its own key with a code', async () => {
    await sendForm();
    ip = '10.0.0.9';
    const second = await verified();
    expect(second).toMatchObject({ state: 'waiting', details: { fullName: 'Noa Barak' } });
    expect((await call('status', { key: second.key })).json.state).toBe('waiting');
  });
  it('declined: a new request without a code for one day, then only with one', async () => {
    const { key } = await sendForm();
    Object.assign(rows()[0], { status: 'rejected', rejected_at: new Date().toISOString() });
    const d = (await call('status', { key })).json;
    expect(d).toMatchObject({ state: 'declined', proof: expect.any(String) });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 3_600_000 });
    try { expect((await call('status', { key })).json).toEqual({ ok: true, state: 'declined' }); } finally { vi.useRealTimers(); }
    expect((await call('request', { proof: d.proof, ...FORM })).json).toMatchObject({ created: true });
  });
  it('closed after a removal; a proof, a false key and a moved address open nothing', async () => {
    const { key } = await sendForm();
    const { proof } = await verified('gil@example.test');
    for (const k of [proof, 'k1.a.b', null]) expect(await call('status', { key: k })).toMatchObject({ status: 401, json: { error: 'key' } });
    approve(rows()[0]).status = 'removed';
    expect((await call('status', { key })).json).toEqual({ ok: true, state: 'closed' });
    rows()[0].email = 'deleted+1@invalid';
    expect((await call('status', { key })).status).toBe(401);
  });
});

describe('correcting', () => {
  const minor = { birthDate: `${new Date(Date.now() + 2 * 3_600_000).getUTCFullYear() - 17}-01-01`, guardianPhone: '050-000-0001' };
  it('only what is sent; nobody is alerted again; nothing private comes back', async () => {
    const { key } = await sendForm(NOA, { phone: '050-000-0000' });
    const told = sent.length;
    const r = await call('correct', { key, fullName: 'noa levi', phone: '' });
    expect(r.json).toMatchObject({ state: 'waiting', key: expect.any(String), details: { fullName: 'Noa Levi', phone: null } });
    expect(readJoiner(rows()[0].intake)!.birthDate).toBe('1994-03-14');
    expect([sent.length, pushed.length]).toEqual([told, 1]);
    expect(JSON.stringify(r.json)).not.toMatch(/1994|guardian/);
  });
  it('from 17 to 18 the parent\'s phone stays, and staff see the change', async () => {
    const { key } = await sendForm(NOA, minor);
    await call('correct', { key, birthDate: '1994-03-14' });
    await call('correct', { key, birthDate: '1994-03-15' });
    expect(staffJoiner(rows()[0].intake, NOA)).toMatchObject({ birthDate: '1994-03-15', guardianPhone: '050-000-0001', birthDateChanged: true, minor: false });
  });
  it('an error changes nothing', async () => {
    const { key } = await sendForm();
    const before = JSON.stringify(rows()[0]);
    for (const [error, more] of [['guardian-phone', { birthDate: minor.birthDate }], ['no-program', { birthDate: `${new Date(Date.now() + 2 * 3_600_000).getUTCFullYear() - 10}-01-01` }], ['name', { fullName: 'נועה' }], ['phone', { phone: '1' }]] as const) {
      expect(await call('correct', { key, ...more })).toMatchObject({ status: 422, json: { error } });
    }
    expect(await call('correct', { key, proof: 'x' })).toMatchObject({ status: 401, json: { error: 'proof' } });
    expect(JSON.stringify(rows()[0])).toBe(before);
  });
  it('another address only with its own code; the old key stops', async () => {
    const { key } = await sendForm();
    const { proof } = await verified('new@example.test');
    const r = await call('correct', { key, proof });
    expect(r.json.details.email).toBe('new@example.test');
    expect(addressProven(rows()[0].intake, 'new@example.test')).toBe(true);
    expect((await call('status', { key })).status).toBe(401);
    expect((await call('status', { key: r.json.key })).json.state).toBe('waiting');
    // The same proof does not open a second request.
    expect((await call('request', { proof, ...FORM })).json).toMatchObject({ created: false });
  });
  it('an address of a member, or one that waits, is taken; a stranger\'s unproven form gives way', async () => {
    const { key } = await sendForm();
    const { proof } = await verified('gil@example.test');
    const p = person('gil@example.test');
    expect(await call('correct', { key, proof })).toMatchObject({ status: 409, json: { error: 'address-taken' } });
    db.tables.athletes = db.tables.athletes.filter((a) => a.id !== p.id);
    await call('oldForm', { email: 'gil@example.test', fullName: 'Not Gil', onb: 'v2' });
    expect((await call('correct', { key, proof })).json.details.email).toBe('gil@example.test');
    expect(rows().filter((r) => r.email === 'gil@example.test').map((r) => [r.status, r.rejected_by ?? null])).toEqual([['pending', null], ['rejected', 'replaced']]);
  });
  it('decided: refused; and five an hour', async () => {
    const { key } = await sendForm();
    for (let i = 0; i < 5; i++) expect((await call('correct', { key, phone: `050-000-000${i}` })).status).toBe(200);
    expect(await call('correct', { key, phone: '050-000-0009' })).toMatchObject({ status: 429, json: { error: 'too-many' } });
    rows()[0].status = 'rejected';
    expect(await call('correct', { key, phone: '' })).toMatchObject({ status: 409, json: { error: 'decided' } });
  });
});

describe('with Apple', () => {
  const token = { apple: { identityToken: 't', nonce: 'n'.repeat(20), fullName: 'נועה ברק' } };
  const claims = (more: object = {}) => ({ ok: true, claims: { sub: 's1', email: NOA, emailVerified: true, isPrivateEmail: false, ...more } });
  beforeEach(() => { flag('apple_signin'); apple = claims(); });
  it('no code, the name as Apple gave it, and the Apple ID kept for the approval only', async () => {
    const r = (await call('request', { ...token, birthDate: '1994-03-14' })).json;
    expect(r).toMatchObject({ created: true, details: { email: NOA, fullName: 'נועה ברק' } });
    expect(rows()[0].apple_sub).toBe('s1');
    expect(addressProven(rows()[0].intake, NOA)).toBe(true);
    // A second phone: the Apple button alone is enough to see that it waits.
    expect((await call('request', token)).json).toMatchObject({ state: 'waiting', created: false, key: expect.any(String) });
  });
  it.each([['apple-email', { email: null }, 422], ['apple-email', { emailVerified: false }, 422]])('%s', async (error, more, status) => {
    apple = claims(more);
    expect(await call('request', { ...token, birthDate: '1994-03-14' })).toMatchObject({ status, json: { error } });
  });
  it('a bad token, or Apple switched off: refused; Apple not answering: failed', async () => {
    apple = { ok: false, error: 'expired' };
    expect(await call('request', token)).toMatchObject({ status: 401, json: { error: 'apple' } });
    apple = { ok: false, error: 'jwks-unavailable' };
    expect((await call('request', token)).status).toBe(500);
    apple = claims(); db.tables.feature_enablements.find((r) => r.feature === 'apple_signin')!.enabled = false;
    expect((await call('request', token)).status).toBe(401);
  });
  it('a member\'s Apple ID or address: told so, with no session', async () => {
    person('other@example.test', { apple_sub: 's1' });
    expect((await call('request', token)).json).toEqual({ ok: true, state: 'member' });
    expect(minted).toEqual([]);
  });
});

describe('"how did you hear"', () => {
  it('is kept with their own request, next to the private answers', async () => {
    await sendForm();
    const p = approve(rows()[0]); user = { athleteId: p.id };
    const before = readJoiner(rows()[0].intake);
    expect((await call('heard', { heardFrom: 'club-member', heardWho: ' Dana ' })).json).toEqual({ ok: true, saved: true });
    expect(rows()[0].intake).toMatchObject({ heardFrom: 'club-member', heardWho: 'Dana' });
    expect(readJoiner(rows()[0].intake)).toEqual(before);
    expect(await call('heard', { heardFrom: 'tv' })).toMatchObject({ status: 400, json: { error: 'bad-choice' } });
    user = { athleteId: 'nobody' };
    expect((await call('heard', { heardFrom: 'race' })).json).toEqual({ ok: true, saved: false });
    user = null;
    expect((await call('heard', { heardFrom: 'race' })).status).toBe(401);
  });
});

/** Every one of these picks its own fields (cleanIntake, suggestGroup, readJoiner) and never passes the answers on whole. */
const READERS = [
  'app/api/admin/entry-queue/route.ts',
  'app/api/admin/join-requests/[id]/decision/route.ts',
  'app/api/admin/join-requests/route.ts',
  'app/api/onboarding/heard/route.ts',
  'app/api/public/signup/status/route.ts',
  'lib/academy/from-request.ts', 'lib/academy/place-server.ts',
  'lib/account/leftovers.ts', 'lib/admin/account-join-server.ts', 'lib/admin/signup-twins-server.ts', 'lib/auth/apple-signup.ts', 'lib/auth/member-password.ts', 'lib/auth/one-account.ts',
  'lib/join-flow/erase.ts',
  'lib/join-flow/person.ts',
  'lib/join-flow/requests.ts', 'lib/join/copy-gender.ts', 'lib/lifecycle/sources.ts',
  'lib/onboarding/app-link.ts', 'lib/onboarding/signup-correction.ts', 'lib/u21/move-server.ts',
];

describe('what is private stays private', () => {
  it('staff\'s list of requests: the private answers only while the flow is on; refused without the right to approve', async () => {
    const { GET } = await import('@/app/api/admin/join-requests/route');
    const list = async () => { const r = await GET(new Request('https://x.test/')); return { status: r.status, text: await r.text() }; };
    await sendForm();
    user = { athleteId: 'a', canApprove: true };
    expect(JSON.parse((await list()).text).requests[0].joiner).toMatchObject({ birthDate: '1994-03-14', addressProven: true, minor: false });
    user = { athleteId: 'a', canApprove: false };
    expect(await list()).toMatchObject({ status: 403, text: expect.not.stringContaining('1994') });
    user = { athleteId: 'a', canApprove: true };
    db.tables.feature_enablements = [];
    expect((await list()).text).not.toMatch(/joiner|1994/);
  });
  it('a failure logs a code, never the row', async () => {
    const { proof } = await verified();
    broken = 'signup_requests:insert';
    expect((await call('request', { proof, ...FORM })).status).toBe(500);
    const logged = JSON.stringify([...vi.mocked(console.error).mock.calls, ...vi.mocked(console.log).mock.calls, ...reported.map(String)]);
    expect(logged).toContain('XX000');
    expect(logged).not.toMatch(/1994|Noa|example\.test/);
  });
  it('erased 30 days after a "no", 90 days without an answer, and with the account', async () => {
    const day = 86_400_000; const old = (d: number) => new Date(Date.now() - d * day).toISOString();
    const intake = () => ({ race: 'x', joiner: { birthDate: '2010-01-01', guardianPhone: '050', proven: 'h' } });
    const add = (id: string, r: object) => rows().push({ id, email: `${id}@example.test`, athlete_id: null, intake: intake(), created_at: old(1), ...r });
    add('no31', { status: 'rejected', rejected_at: old(31) }); add('no29', { status: 'rejected', rejected_at: old(29) });
    add('wait91', { status: 'pending', created_at: old(91) }); add('wait89', { status: 'pending', created_at: old(89) });
    add('in', { status: 'approved', athlete_id: 'a' }); add('deletedByStaff', { status: 'approved' });
    add('deleted', { status: 'approved', athlete_id: 'a', email: 'deleted+1@invalid' });
    db.tables.onboarding_events.push({ id: 'e1', step: 'join_code_asked', created_at: old(3) }, { id: 'e2', step: 'join_code_asked', created_at: old(1) }, { id: 'e3', step: 'approved', created_at: old(300) });
    expect(await eraseJoinAnswers(db.client)).toEqual({ erased: 4, failed: [] });
    const has = Object.fromEntries(rows().map((r) => [r.id, /2010/.test(JSON.stringify(r.intake))]));
    expect(has).toEqual({ no31: false, no29: true, wait91: false, wait89: true, in: true, deletedByStaff: false, deleted: false });
    expect(rows().every((r) => r.intake.race === 'x')).toBe(true);
    // The proof of the address stays while they wait.
    expect(readJoiner(rows().find((r) => r.id === 'wait91')!.intake)!.proven).toBe('h');
    expect(db.tables.onboarding_events.map((e) => e.id)).toEqual(['e2', 'e3']);
    expect((await eraseJoinAnswers(db.client)).erased).toBe(0);
  });
  it('no new place reads the answers of a join request without being on this list', () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__') walk(p); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const s = readFileSync(p, 'utf8');
        if (/from\('signup_requests'\)/.test(s) && /select\([^)]*\bintake\b|COLUMNS|cols/.test(s) && /\bintake\b/.test(s)) found.push(p.replace(/^src\//, ''));
      }
    };
    walk('src/app'); walk('src/lib');
    expect(found.sort()).toEqual(READERS);
  });
});

describe('an invited row that nobody approved, with no request behind it', () => {
  const invited = (more: object = {}) => person(NOA, { status: 'invited', approved: false, ...more });
  it.each([false, null])('approved %s: "new" as for a stranger, then one request, staff told, and the row untouched', async (approved) => {
    const p = invited({ approved });
    const before = { ...p };
    expect(await verified()).toEqual({ ok: true, state: 'new', proof: expect.stringMatching(/^p1\./) });
    ip = '10.0.0.2';
    sent.length = 0;
    const r = await sendForm();
    expect(r).toMatchObject({ state: 'waiting', created: true, key: expect.stringMatching(/^k1\./) });
    expect(rows()).toEqual([expect.objectContaining({ email: NOA, status: 'pending', athlete_id: null })]);
    expect(sent.map((m) => m.template)).toEqual(['login_code', 'admin_new_signup_request', 'registration_received']);
    expect(pushed).toHaveLength(1);
    expect(p).toEqual(before);
    expect(minted).toEqual([]);
    // Another phone, and the waiting screen, read that request.
    ip = '10.0.0.3';
    expect(await verified()).toMatchObject({ state: 'waiting', key: expect.stringMatching(/^k1\./), details: { fullName: 'Noa Barak' } });
    expect((await call('status', { key: r.key })).json.state).toBe('waiting');
  });
  it('approved after that: no session for the phone that sent it, they come in with a code', async () => {
    const p = invited({ created_at: '2026-01-01T00:00:00Z' });
    const { key, request } = await sendForm();
    Object.assign(p, { approved: true }); Object.assign(rows()[0], { status: 'approved', approved_at: new Date().toISOString(), athlete_id: p.id });
    const r = (await call('status', { key, request })).json;
    expect([r.state, r.session]).toEqual(['approved', undefined]);
    ip = '10.0.0.2';
    expect((await verified()).state).toBe('member');
  });
  it('the academy, another spelling, or a request that carries the row (a joined Strava sign-in): they wait, nothing new', async () => {
    const p = invited({ is_academy: true });
    expect(await verified()).toMatchObject({ state: 'waiting', key: null });
    Object.assign(p, { is_academy: false, email: 'Noa@example.test' });
    expect(await verified()).toMatchObject({ state: 'waiting', key: null });
    p.email = NOA;
    rows().push({ id: uuid(), email: 'strava_5@strava.madregot.local', status: 'pending', athlete_id: p.id, intake: null, created_at: new Date().toISOString() });
    ip = '10.0.0.2';
    expect(await verified()).toMatchObject({ state: 'waiting', key: null });
    expect(rows()).toHaveLength(1);
    expect(pushed).toEqual([]);
  });
  it('an unproven form of somebody else at this address is replaced, not shown', async () => {
    invited();
    await call('oldForm', { email: NOA, fullName: 'Not Me', phone: '0501111111' });
    expect((await verified()).state).toBe('new');
    ip = '10.0.0.2';
    await sendForm();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ full_name: 'Noa Barak', phone: null });
  });
  it('with Apple: a request, without the Apple ID; a stranger\'s keeps it', async () => {
    invited();
    const send = async (email: string) => {
      apple = { ok: true, claims: { sub: `sub-${email}`, email, emailVerified: true, isPrivateEmail: false } };
      return (await call('request', { apple: { identityToken: 't', nonce: 'n', fullName: 'Noa Barak' }, ...FORM })).json;
    };
    flag('apple_signin'); vi.stubEnv('APPLE_BUNDLE_ID', 'test.app');
    expect(await send(NOA)).toMatchObject({ state: 'waiting', created: true });
    expect(await send('new@example.test')).toMatchObject({ state: 'waiting', created: true });
    expect(rows().map((r) => r.apple_sub)).toEqual([null, 'sub-new@example.test']);
  });
  it('a request moves to this address, as in the form of today: no Apple ID, and no session without a code', async () => {
    const mine = await sendForm('other@example.test');
    rows()[0].apple_sub = 'sub-other';
    const p = invited();
    const before = { ...p };
    ip = '10.0.0.2';
    const { proof } = await verified();
    expect(await call('correct', { key: mine.key, proof })).toMatchObject({ status: 200, json: { state: 'waiting', details: { email: NOA } } });
    expect(rows()).toEqual([expect.objectContaining({ email: NOA, status: 'pending', athlete_id: null, apple_sub: null, status_grant_used_at: expect.any(String) })]);
    expect(p).toEqual(before);
  });
  it('an academy row: a request still cannot move to it', async () => {
    const mine = await sendForm('other@example.test');
    const p = invited();
    ip = '10.0.0.2';
    const { proof } = await verified();
    p.is_academy = true;
    expect(await call('correct', { key: mine.key, proof })).toMatchObject({ status: 409, json: { error: 'address-taken' } });
    expect(rows()[0].email).toBe('other@example.test');
  });
  it('a declined Strava request that carries the row: "declined", not "new"; one that waits still waits', async () => {
    const p = invited();
    const strava = (status: string) => rows().push({ id: uuid(), email: 'strava_5@strava.madregot.local', status, athlete_id: p.id, intake: null, created_at: new Date().toISOString() });
    strava('rejected');
    expect((await verified()).state).toBe('declined');
    strava('pending');
    ip = '10.0.0.2';
    expect(await verified()).toMatchObject({ state: 'waiting', key: null });
  });
  it('their requests cannot be read: failed, never "new"', async () => {
    invited();
    await call('code', { email: NOA });
    broken = 'signup_requests:select';
    expect((await call('verify', { email: NOA, code: codeOf(NOA) })).status).toBe(500);
  });
});
