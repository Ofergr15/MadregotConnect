// Item 166: what somebody who asked to join from the iPhone app is mailed, behind `signup_received_mail_app` and
// `signup_approved_mail_app`, both off. The real routes and mail texts on an in-memory database; synthetic people only, nothing is sent.
import { randomUUID as uuid } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, PUBLIC_FEATURE_KEYS, SERVER_READ_FEATURES } from '@/lib/features/flags';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let broken = '';
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'status_grant_used_at', 'notify_email', 'apple_sub', 'athlete_id', 'invite_token', 'approved_at', 'approved_by', 'created_at'],
    athletes: ['id', 'coach_id', 'name', 'email', 'status', 'invite_token', 'approved', 'approved_at', 'approved_by', 'group_id', 'strava_auth', 'apple_sub', 'is_academy', 'role', 'extra_roles', 'is_super_user'],
    groups: ['id', 'name', 'coach_id'],
    onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'channel', 'meta', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  unique: { athletes: [['email']] },
  defaults: { signup_requests: () => ({ id: uuid(), athlete_id: null, created_at: new Date().toISOString() }), athletes: () => ({ id: uuid() }) },
  fail: (q) => (`${q.table}:${q.op}` === broken ? { code: 'XX000', message: 'no' } : null),
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { email: 'coach@example.test', athleteId: 'c', role: 'admin', canApprove: true } }) }));
const sent = vi.hoisted(() => [] as Array<Any>);
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Any) => { sent.push(m); return { ok: true, status: 'sent' }; } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));
const apple = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/auth/apple-signup', async (orig) => ({
  ...(await orig<object>()),
  carryAppleSubToAthlete: async (d: Any, _r: string, a: string) => { if (apple.on) await d.from('athletes').update({ apple_sub: 'sub-1' }).eq('id', a); return 'linked'; },
}));
const signup = (await import('@/app/api/public/signup/route')).POST;
const approveRoute = (await import('@/app/api/admin/registrations/approve/route')).POST;
const { resendJoinLink } = await import('@/lib/admin/join-link-resend');

const APP = 'Madregot/48 CFNetwork/3860.1 Darwin/25.6.0';
const NOA = 'noa@example.test';
let ip = 0;
const ask = (from: 'app' | 'web', more: object = {}) => signup(new Request('https://x.test/', {
  method: 'POST', headers: { 'x-forwarded-for': `10.2.0.${ip++}`, 'user-agent': from === 'app' ? APP : 'Mozilla/5.0 (Macintosh)' },
  body: JSON.stringify({ email: NOA, fullName: 'Noa Barak', groupId: 'g1', ...(from === 'web' ? { onb: 'v2' } : {}), ...more }),
}));
const approve = () => approveRoute(new Request('https://x.test/', { method: 'POST', body: JSON.stringify({ id: db.tables.signup_requests[0].id, groupId: 'g1' }) }));
const flag = (feature: string) => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
const of = (template: string) => sent.filter((m) => m.template === template);
const text = (m: Any) => (m.html as string).replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const INSTALL = /Safari|מסך הבית|התקנה|להתקין|מתקינים|במחשב/;

beforeEach(() => {
  db = make(); sent.length = 0; broken = ''; apple.on = false;
  db.tables.groups.push({ id: 'g1', name: 'Group 2', coach_id: COACH_ID });
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

it.each(['signup_received_mail_app', 'signup_approved_mail_app'] as const)('%s: off, for an admin only, and not named to anybody signed out', (f) => {
  expect(FEATURES[f].defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature(f)).toBe(true);
  expect(SERVER_READ_FEATURES).toContain(f);
  expect(PUBLIC_FEATURE_KEYS).not.toContain(f);
});

describe('"we got it"', () => {
  it('off: none from the app, and the website\'s as before', async () => {
    await ask('app'); expect(of('registration_received')).toEqual([]);
    db.tables.signup_requests.length = 0;
    await ask('web'); expect(of('registration_received')).toHaveLength(1);
    expect(of('registration_received')[0]).not.toHaveProperty('idempotencyKey');
  });
  it('on: one from the app, with nothing to install and no link', async () => {
    flag('signup_received_mail_app');
    await ask('app');
    const [m, ...rest] = of('registration_received');
    expect(rest).toEqual([]);
    expect([m.to, m.subject, m.idempotencyKey]).toEqual([NOA, 'קיבלנו את הבקשה שלכם, Noa 🏃', `registration-received-${db.tables.signup_requests[0].id}`]);
    expect(text(m)).toContain('הבקשה שנשלחה מהאפליקציה הגיעה אלינו.');
    expect(text(m)).not.toMatch(INSTALL);
    expect(text(m)).not.toContain('קישור אישי');
  });
  it('on: the website\'s mail does not change', async () => {
    await ask('web'); const before = of('registration_received')[0];
    db.tables.signup_requests.length = 0; sent.length = 0; flag('signup_received_mail_app');
    await ask('web');
    expect({ ...of('registration_received')[0], signupRequestId: 0 }).toEqual({ ...before, signupRequestId: 0 });
  });
  it('on: the same request again sends nothing more, and a request that was not saved sends nothing', async () => {
    flag('signup_received_mail_app');
    await ask('app'); await ask('app'); await ask('web');
    expect(of('registration_received')).toHaveLength(1);
    db.tables.signup_requests.length = 0; sent.length = 0; broken = 'signup_requests:insert';
    expect((await ask('app')).status).toBe(500);
    expect(sent).toEqual([]);
    broken = ''; expect((await ask('app')).status).toBe(200);
    expect(of('registration_received')).toHaveLength(1);
  });
  it('a switch that cannot be read is off', async () => {
    flag('signup_received_mail_app'); broken = 'feature_enablements:select';
    expect((await ask('app')).status).toBe(200);
    expect(of('registration_received')).toEqual([]);
  });
});

describe('the approval', () => {
  it('off: the same mail for both', async () => {
    await ask('app'); await approve();
    expect(text(of('registration_approved')[0])).toMatch(INSTALL);
  });
  it('on: whoever asked from the app is told to open it; the link stays for a code', async () => {
    flag('signup_approved_mail_app');
    await ask('app'); await Promise.all([approve(), approve()]); await approve();
    const [m, ...rest] = of('registration_approved');
    expect(rest).toEqual([]);
    expect(m.subject).toBe('✅ ההרשמה אושרה! נכנסים באפליקציה של מדרגות');
    expect(text(m)).toContain('שובצתם לדבוקה 2.');
    expect(text(m)).toContain('נכנסים עם קוד במייל');
    expect(text(m)).not.toMatch(INSTALL);
    expect(m.html).toContain(`/join/${db.tables.athletes[0].invite_token}"`);
  });
  it('on, with Apple: Apple, and no link that offers a code', async () => {
    flag('signup_approved_mail_app'); apple.on = true;
    await ask('app'); await approve();
    const [m] = of('registration_approved');
    expect(text(m)).toContain('נכנסים עם Apple');
    expect(m.html).not.toContain('/join/');
    expect(text(m)).not.toContain('קוד');
  });
  it('on: a request from the website is mailed as before', async () => {
    flag('signup_approved_mail_app');
    await ask('web'); await approve();
    expect(text(of('registration_approved')[0])).toMatch(INSTALL);
  });
  it('on: the link sent again by staff says the same as the first', async () => {
    flag('signup_approved_mail_app');
    await ask('app'); await approve();
    await resendJoinLink(db.client as never, db.tables.signup_requests[0].id as string, false);
    const [a, b] = of('registration_approved');
    expect(b.html).toBe(a.html);
  });
});
