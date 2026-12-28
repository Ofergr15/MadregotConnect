// Item 166 (d): the same answers give the same request from the website and from the app. The real routes on an in-memory database;
// synthetic people only, no mail and no push leaves. A difference that stays is written in KNOWN with its reason: a new one is red.
import { readFileSync } from 'node:fs';
import { randomUUID as uuid } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'status_grant_used_at', 'notify_opt_in_at', 'notify_email', 'apple_sub', 'athlete_id', 'created_at'],
    athletes: ['id', 'email', 'name', 'status', 'approved', 'group_id', 'role', 'extra_roles', 'is_academy', 'apple_sub', 'invite_token', 'created_at'],
    groups: ['id', 'name', 'coach_id'],
    login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
    onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'channel', 'meta', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  defaults: { login_codes: () => ({ id: uuid(), attempts: 0 }), signup_requests: () => ({ id: uuid(), athlete_id: null, created_at: new Date().toISOString() }) },
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t) }) }));
const jobs: Array<Promise<unknown>> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { jobs.push(f()); } }));
const sent = vi.hoisted(() => [] as Array<Any>);
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Any) => { sent.push(m); return { ok: true, status: 'sent' }; } }));
const pushed = vi.hoisted(() => [] as Array<Any>);
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (m: Any) => { pushed.push(m); } }));

const R = {
  form: (await import('@/app/api/public/signup/route')).POST,
  code: (await import('@/app/api/public/join/code/route')).POST,
  verify: (await import('@/app/api/public/join/verify/route')).POST,
  request: (await import('@/app/api/public/join/request/route')).POST,
  event: (await import('@/app/api/onboarding/event/route')).POST,
};
const { COACH_ID } = await import('@/lib/constants');
const { readJoiner, withJoiner } = await import('@/lib/join-flow/joiner');
const { hashOfEmail } = await import('@/lib/join-flow/tokens');

const APP = 'Madregot/48 CFNetwork/3860.1 Darwin/25.6.0';
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';
let ip = 0;
const call = async (r: keyof typeof R, body: object, ua = SAFARI) => {
  const res = await R[r](new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': `10.1.0.${ip++}`, 'user-agent': ua }, body: JSON.stringify(body) }));
  await Promise.all(jobs.splice(0));
  return { status: res.status, json: (await res.json()) as Any };
};

const PACK = 'pack-2';
/** One person's answers. Everything today's two forms both ask. */
const ONE = { fullName: 'Noa Barak', phone: '050-1234567', groupId: PACK, heardFrom: 'club-member', heardWho: 'Dana', academyInterest: true };
/** As src/components/join/JoinFlow.tsx posts it. */
const webBody = (email: string, more: object = {}) => ({
  email, groupId: ONE.groupId, fullName: ONE.fullName, phone: ONE.phone, onb: 'v2',
  intake: { bestDistance: null, bestSeconds: null, race: '', year: null, noRace: false, heardFrom: ONE.heardFrom, heardWho: ONE.heardWho, academyInterest: ONE.academyInterest, ...more },
});
/** As the app's RegistrationForm.requestBody posts it: only what was answered. Builds 47 and 48 send no `channel`. */
const appBody = (email: string) => ({
  email, groupId: ONE.groupId, fullName: ONE.fullName, phone: ONE.phone,
  intake: { academyInterest: ONE.academyInterest, heardFrom: ONE.heardFrom, heardWho: ONE.heardWho },
});

const rowOf = (email: string): Any => db.tables.signup_requests.find((r) => r.email === email);
/** What is different for every request: who, when, and the key. */
const shape = (row: Any) => { const { id: _i, email: _e, created_at: _c, status_secret_hash: _s, ...rest } = row; return rest; };
const different = (a: Any, b: Any): string[] => {
  const flat = (v: Any, at = ''): Record<string, unknown> => Object.entries(v ?? {}).reduce((o, [k, x]) => (
    x && typeof x === 'object' ? { ...o, ...flat(x, `${at}${k}.`) } : { ...o, [`${at}${k}`]: x ?? null }), {} as Record<string, unknown>);
  const [x, y] = [flat(a), flat(b)];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => (x[k] ?? null) !== (y[k] ?? null)).sort();
};

/** What stays different, and why. */
const KNOWN = {
  /** Today's two forms, the same answers. */
  form: { channel: 'staff see which path it came from' },
  /** The website asks for a race time and the app's form does not (Ofer decides, R8). */
  raceTime: { 'intake.bestDistance': 'asked on the website only', 'intake.bestSeconds': 'asked on the website only', 'intake.race': 'asked on the website only', 'intake.year': 'asked on the website only' },
  /** The new app form (`native_join_flow`, off): staff choose the pack, the rest is asked after the entry or not at all. */
  newForm: {
    group_id: 'staff choose the pack', 'intake.academyInterest': 'not asked', 'intake.heardFrom': 'asked after the entry', 'intake.heardWho': 'asked after the entry',
    'intake.noRace': 'no race question', 'intake.joiner.birthDate': 'for staff only', 'intake.joiner.proven': 'the address was proven by a code', 'intake.joiner.via': 'the proof that made it',
  },
};

const flag = (feature: string) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
const newForm = async (email: string, more: object = {}) => {
  await call('code', { email });
  const code = String(sent.filter((m) => m.template === 'login_code' && m.to === email).at(-1)?.subject).slice(-6);
  const { json } = await call('verify', { email, code });
  return call('request', { proof: json.proof, fullName: ONE.fullName, phone: ONE.phone, birthDate: '1994-03-14', channel: 'app_ios', ...more }, APP);
};

beforeEach(() => {
  vi.unstubAllEnvs(); vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  db = make(); sent.length = pushed.length = 0;
  db.tables.groups.push({ id: PACK, name: 'Group 2', coach_id: COACH_ID });
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('the same answers, the same request', () => {
  it('today\'s two forms differ in the channel only', async () => {
    expect((await call('form', webBody('web@example.test'))).json.state).toBe('new');
    expect((await call('form', appBody('app@example.test'), APP)).json.state).toBe('new');
    const [web, app] = [rowOf('web@example.test'), rowOf('app@example.test')];
    expect(web).toMatchObject({ status: 'pending', source: 'public-form', group_id: PACK, full_name: ONE.fullName, phone: ONE.phone });
    expect(different(shape(web), shape(app))).toEqual(Object.keys(KNOWN.form));
    expect([web.channel, app.channel]).toEqual(['web', 'app_ios']);
  });
  it('a race time is the website\'s alone', async () => {
    await call('form', webBody('web@example.test', { bestDistance: 'half', bestSeconds: 4720, race: 'Tel Aviv', year: 2026 }));
    await call('form', appBody('app@example.test'), APP);
    expect(different(shape(rowOf('web@example.test')), shape(rowOf('app@example.test')))).toEqual([...Object.keys(KNOWN.form), ...Object.keys(KNOWN.raceTime)].sort());
  });
  it('the approvers are told the same', async () => {
    await call('form', webBody('web@example.test')); await call('form', appBody('app@example.test'), APP);
    const mails = sent.filter((m) => m.template === 'admin_new_signup_request');
    expect(mails).toHaveLength(2);
    expect(mails[0].subject).toBe(mails[1].subject);
    expect(pushed.map((p) => [p.kind, p.approversOnly])).toEqual([['signup_request', true], ['signup_request', true]]);
  });
  it('the new app form (off) differs where it is meant to, and nowhere else', async () => {
    flag('native_join_flow'); flag('signup_rejection_mail');
    await call('form', appBody('app@example.test'), APP);
    expect((await newForm('new@example.test')).json.state).toBe('waiting');
    expect(different(shape(rowOf('app@example.test')), shape(rowOf('new@example.test')))).toEqual(Object.keys(KNOWN.newForm).sort());
  });
  it('the website still posts the fields this file posts', () => {
    const src = readFileSync('src/components/join/JoinFlow.tsx', 'utf8');
    const body = src.slice(src.indexOf("fetch('/api/public/signup'"), src.indexOf('const data = await res.json()'));
    expect(body.length).toBeGreaterThan(100);
    for (const k of [...Object.keys(webBody('x')), ...Object.keys(webBody('x').intake)]) expect(body, k).toMatch(new RegExp(`\\b${k}\\b`));
  });
});

describe('which path a request came from', () => {
  it.each([
    ['the app, with no word of it', undefined, APP, 'app_ios'],
    ['the app, by name', 'app_ios', APP, 'app_ios'],
    ['the website on an iPhone', undefined, SAFARI, 'web'],
    ['another app of the phone', undefined, 'Other/9 CFNetwork/3860.1 Darwin/25.6.0', 'web'],
    ['a word nobody knows', 'android', SAFARI, 'web'],
    ['what the form names wins', 'invite', APP, 'invite'],
  ])('%s', async (_n, channel, ua, kept) => {
    await call('form', { ...appBody('a@example.test'), ...(channel ? { channel } : {}) }, ua);
    expect(rowOf('a@example.test').channel).toBe(kept);
    expect(db.tables.onboarding_events.filter((e) => e.step === 'register_submitted').map((e) => e.channel)).toEqual([kept]);
  });
  it('opening the form is counted for the app too, signed out and with nobody\'s name on it', async () => {
    expect((await call('event', { step: 'register_view', platform: 'ios-native' }, APP)).status).toBe(200);
    expect((await call('event', { step: 'register_view' })).status).toBe(200);
    expect(db.tables.onboarding_events.map((e) => [e.step, e.channel ?? null, e.device, e.athlete_id])).toEqual([['register_view', 'app_ios', 'iphone', null], ['register_view', null, 'iphone', null]]);
  });
});

// R5: the website proves no address, so nothing typed there is shown or joined to the request of the address's owner.
describe('a request that waits, and the new form at the same address', () => {
  beforeEach(() => { flag('native_join_flow'); flag('signup_rejection_mail'); });
  it('not proven: the new request takes its place and keeps none of its answers', async () => {
    await call('form', webBody('noa@example.test', { bestDistance: 'half', bestSeconds: 4720 }));
    await newForm('noa@example.test');
    expect(db.tables.signup_requests).toHaveLength(1);
    const row = rowOf('noa@example.test');
    expect(Object.keys(row.intake)).toEqual(['joiner']);
    expect(row.group_id).toBeNull();
    expect(readJoiner(row.intake)?.replaced).toBe(true);
  });
  it('proven: it stays as it was, with every answer, and nobody is told again', async () => {
    await call('form', webBody('noa@example.test', { bestDistance: 'half', bestSeconds: 4720 }));
    const row = rowOf('noa@example.test');
    row.intake = withJoiner(row.intake, { birthDate: null, guardianPhone: null, proven: hashOfEmail('noa@example.test'), todaysForm: true });
    const before = structuredClone(row); const told = pushed.length;
    await call('code', { email: 'noa@example.test' });
    const code = String(sent.filter((m) => m.template === 'login_code').at(-1)?.subject).slice(-6);
    expect((await call('verify', { email: 'noa@example.test', code })).json.state).toBe('waiting');
    expect(rowOf('noa@example.test')).toEqual(before);
    expect(pushed).toHaveLength(told);
  });
});
