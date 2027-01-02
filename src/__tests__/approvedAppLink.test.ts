// Item 170, `approved_app_link`: where the iPhone app is, said to an approved adult in the approval mail and to their own /join page.
// The real routes and mail texts on an in-memory database; synthetic people and made-up links only, nothing is sent.
import { randomUUID as uuid } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { FEATURES, isAdminOnlyFeature, PUBLIC_FEATURE_KEYS, SERVER_READ_FEATURES } from '@/lib/features/flags';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let broken = '';
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'status_grant_used_at', 'notify_email', 'apple_sub', 'athlete_id', 'invite_token', 'approved_at', 'approved_by', 'rejected_at', 'rejected_by', 'decision_reason', 'created_at'],
    athletes: ['id', 'coach_id', 'name', 'email', 'status', 'invite_token', 'approved', 'approved_at', 'approved_by', 'group_id', 'strava_auth', 'apple_sub', 'is_academy', 'role', 'extra_roles', 'is_super_user', 'is_youth', 'birth_date', 'has_garmin', 'garmin_auth', 'onboarding_status', 'first_seen_at', 'last_seen_at', 'created_at', 'is_test_account', 'leaving_date'],
    academy_candidates: ['id', 'athlete_id', 'intake'],
    groups: ['id', 'name', 'coach_id', 'pace_profile'],
    app_settings: ['key', 'value'],
    email_log: ['id', 'template', 'athlete_id'],
    onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'channel', 'meta', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  },
  unique: { athletes: [['email']] },
  defaults: { signup_requests: () => ({ id: uuid(), athlete_id: null, created_at: new Date().toISOString() }), athletes: () => ({ id: uuid(), is_youth: false }) },
  counts: true,
  fail: (q) => (`${q.table}:${q.op}` === broken ? { code: 'XX000', message: 'no' } : null),
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { email: 'coach@example.test', athleteId: 'c', role: 'admin', canApprove: true, isSuperUser: true } }) }));
const sent = vi.hoisted(() => [] as Array<Any>);
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: Any) => { sent.push(m); return { ok: true, status: 'sent' }; } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {} }));
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async () => ({ released: false, on: false }) }));
vi.mock('@/lib/watch/after-approval', () => ({ sendWaitingAfterApproval: () => {} }));
const signup = (await import('@/app/api/public/signup/route')).POST;
const decide = (await import('@/app/api/admin/registrations/approve/route')).POST;
const approveAccount = (await import('@/app/api/admin/approve/route')).POST;
const joinGroups = (await import('@/app/api/join/groups/route')).GET;
const phoneLink = (await import('@/app/api/join/phone-link/route')).POST;
const { resendJoinLink } = await import('@/lib/admin/join-link-resend');
const { approvedAppLink, askedBirthDate } = await import('@/lib/onboarding/app-link');
const { syncApprovedJoiner } = await import('@/lib/onboarding/approval-sync');

const LINK = 'https://testflight.apple.com/join/EXAMPLE';
const BLOCK = 'להתקנה באייפון';
const NOA = 'noa@example.test';
const ADULT = '1990-05-05';
const young = () => `${new Date().getFullYear() - 17}-01-02`;
let ip = 0;
const ask = (from: 'app' | 'web' = 'web') => signup(new Request('https://x.test/', {
  method: 'POST', headers: { 'x-forwarded-for': `10.3.0.${ip++}`, 'user-agent': from === 'app' ? 'Madregot/48 CFNetwork/3860.1 Darwin/25.6.0' : 'Mozilla/5.0 (Macintosh)' },
  body: JSON.stringify({ email: NOA, fullName: 'Noa Barak', groupId: 'g1', ...(from === 'web' ? { onb: 'v2' } : {}) }),
}));
const post = (body: object) => new NextRequest('https://x.test/', { method: 'POST', body: JSON.stringify(body) });
const request = () => db.tables.signup_requests[0];
const noa = () => db.tables.athletes.find((a) => a.email === NOA) as Any;
const flag = (feature = 'approved_app_link') => db.tables.feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true });
const setting = (updateUrl?: string, more: object = {}) => { db.tables.app_settings.length = 0; db.tables.app_settings.push({ key: 'native_min_version', value: JSON.stringify({ ...more, ...(updateUrl === undefined ? {} : { updateUrl }) }) }); };
const born = (birthDate: string | null) => { request().intake = { ...((request().intake as object | null) ?? {}), joiner: { birthDate, guardianPhone: null, proven: 'x' } }; };
/** The mail with the personal token out, so two mails can be compared whole. */
const whole = (m: Any) => ({ ...m, html: (m.html as string).replaceAll(String(noa()?.invite_token), 'TOKEN'), athleteId: 0, signupRequestId: 0 });
const page = async (token = noa().invite_token) => (await joinGroups(new NextRequest(`https://x.test/?token=${token}`))).text();
/** From the request to the mail and the page, in a fresh database. */
async function run(set: () => void, o: { from?: 'app' | 'web'; birth?: string | null } = {}) {
  db = make(); sent.length = 0; db.tables.groups.push({ id: 'g1', name: 'Group 2', coach_id: COACH_ID });
  set();
  await ask(o.from);
  born(o.birth === undefined ? ADULT : o.birth);
  await decide(post({ id: request().id, groupId: 'g1' }));
  const mails = sent.filter((m) => m.template === 'registration_approved');
  expect(mails).toHaveLength(1);
  return { mail: whole(mails[0]), page: (await page()).replaceAll(noa().id, 'ID') };
}
beforeEach(() => {
  db = make(); sent.length = 0; broken = '';
  db.tables.groups.push({ id: 'g1', name: 'Group 2', coach_id: COACH_ID });
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

it('the switch is off, for an admin only, and not named to anybody signed out', () => {
  expect(FEATURES.approved_app_link.defaultEnabled).toBe(false);
  expect(isAdminOnlyFeature('approved_app_link')).toBe(true);
  expect(SERVER_READ_FEATURES).toContain('approved_app_link');
  expect(PUBLIC_FEATURE_KEYS).not.toContain('approved_app_link');
});

describe('on, with a link', () => {
  it('an approved adult: one card for iPhone with the download, one for Android with the site; the page gets the link', async () => {
    const off = await run(() => setting(LINK));
    const on = await run(() => { setting(LINK); flag(); });
    expect(off.mail.html).not.toContain(BLOCK);
    expect(off.page).not.toContain('appLink');
    const html = on.mail.html as string;
    expect(html.split(BLOCK)).toHaveLength(2);
    expect(html.split(`href="${LINK}"`)).toHaveLength(2);
    // Whose each button is stands above it: iPhone, its download, Android, the personal link to the site.
    expect(html).toMatch(new RegExp(`יש לך אייפון\\?[\\s\\S]*href="${LINK}"[\\s\\S]*יש לך אנדרואיד\\?[\\s\\S]*/join/TOKEN"`));
    expect(html).not.toContain('Safari');
    expect({ ...on.mail, html: '' }).toEqual({ ...off.mail, html: '' });
    expect(JSON.parse(on.page)).toEqual({ ...JSON.parse(off.page), athlete: { ...JSON.parse(off.page).athlete, appLink: LINK } });
  });
  it('the App Store works the same', async () => {
    expect((await run(() => { setting('https://apps.apple.com/app/id0000000000'); flag(); })).mail.html).toContain('href="https://apps.apple.com/app/id0000000000"');
  });
  it.each([
    ['nothing in the setting', undefined], ['empty', ''], ['http', 'http://testflight.apple.com/join/EXAMPLE'], ['iTunes', 'https://itunes.apple.com/app/id0'],
    ['another host', 'https://example.test/join/EXAMPLE'], ['a host that only ends the same', 'https://eviltestflight.apple.com.example.test/x'],
    ['a name before the host', 'https://testflight.apple.com@example.test/x'], ['not an address', 'testflight'], ['a script', 'javascript:alert(1)'],
  ])('%s: the mail and the page of today', async (_n, url) => {
    const off = await run(() => setting(url));
    expect(await run(() => { setting(url, { min: '2.40.0' }); flag(); })).toEqual(off);
  });
  it('no row at all, or one that is not JSON', async () => {
    const off = await run(() => {});
    expect(await run(() => flag())).toEqual(off);
    expect(await run(() => { flag(); db.tables.app_settings.push({ key: 'native_min_version', value: LINK }); })).toEqual(off);
  });
});

describe('who', () => {
  const on = () => { setting(LINK); flag(); };
  const seen = async (row: object, birth: string | null = null) => {
    await ask(); born(birth);
    db.tables.athletes.push({ id: 'n', email: NOA, name: 'Noa Barak', coach_id: COACH_ID, status: 'invited', approved: true, is_youth: false, invite_token: 'tok-n', birth_date: null, role: null, extra_roles: [], ...row });
    request().athlete_id = 'n'; Object.assign(request(), { status: 'approved', invite_token: 'tok-n' });
    await resendJoinLink(db.client as never, request().id as string, true);
    const mail = sent.filter((m) => m.template === 'registration_approved').at(-1);
    return [!!mail?.html.includes(LINK), (await page('tok-n')).includes(LINK)];
  };
  beforeEach(on);
  it.each<[string, object, string | null, boolean]>([
    ['21 or more by the account', { birth_date: ADULT }, null, true],
    ['21 or more by the request', {}, ADULT, true],
    ['staff with a birth date', { birth_date: ADULT, role: 'coach' }, null, true],
    ['an academy trainee with a birth date', { birth_date: ADULT, is_academy: true }, null, true],
    ['no birth date anywhere', {}, null, true],
    ['under 21 by the account', { birth_date: young() }, null, false],
    ['under 21 by the request', {}, young(), false],
    ['the two dates disagree', { birth_date: ADULT }, young(), false],
    ['marked as youth', { birth_date: ADULT, is_youth: true }, null, false],
    ['the mark was never set', { birth_date: ADULT, is_youth: null }, null, false],
    ['the under-21 role', { birth_date: ADULT, role: 'u21' }, null, false],
    ['the under-21 role beside another', { birth_date: ADULT, role: 'athlete', extra_roles: ['u21'] }, null, false],
    ['not approved', { birth_date: ADULT, approved: false }, null, false],
    ['a member on a break', { birth_date: ADULT, status: 'paused' }, null, false],
  ])('%s', async (_n, row, birth, shown) => { expect(await seen(row, birth)).toEqual([shown, shown]); });
  it.each<[string, string, boolean]>([['under 21', young(), false], ['21 or more', ADULT, true], ['a date that is not one', '2010', true]])('on the academy form, %s', async (_n, birth, shown) => {
    db.tables.academy_candidates.push({ id: 'c1', athlete_id: 'n', intake: { birthDate: birth } });
    expect(await seen({ is_academy: true })).toEqual([shown, shown]);
    expect((await askedBirthDate(db.client as never, 'n')).under21).toBe(!shown);
  });
  it('a removed member, and a link nobody has: the page of today', async () => {
    db.tables.athletes.push({ id: 'n', email: NOA, status: 'removed', approved: true, is_youth: false, invite_token: 'tok-n', birth_date: ADULT });
    expect(await page('tok-n')).toBe('{"groups":[]}');
    expect(await approvedAppLink(db.client as never, 'n')).toBeUndefined();
    expect(await page('nobody')).toBe('{"groups":[]}');
  });
  it('somebody who waits or is refused: nothing, in any mail', async () => {
    await ask(); born(ADULT);
    await decide(post({ id: request().id, action: 'reject' }));
    expect(request().status).toBe('rejected');
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).not.toContain('apple.com');
  });
  it('whoever asked from the app has it: "open", and never "download" beside it', async () => {
    for (const both of [false, true]) {
      const set = () => { on(); if (both) flag('signup_approved_mail_app'); };
      const { mail, page: json } = await run(set, { from: 'app' });
      expect(mail.html).not.toContain(LINK);
      expect(mail.html).toContain('לפתיחת האפליקציה');
      expect(mail.html).not.toContain('מוסיפים למסך הבית');
      expect(json).not.toContain('appLink');
    }
  });
  it('from the website, with both mail switches on: the download, and no "open the app"', async () => {
    const { mail } = await run(() => { on(); flag('signup_approved_mail_app'); });
    expect(mail.html).toContain(LINK);
    expect(mail.html).not.toContain('לפתיחת האפליקציה');
  });
});

describe('the other ways an approval is mailed', () => {
  it.each([true, false])('"continue on the phone", asked on a computer (switch %s)', async (is) => {
    setting(LINK); if (is) flag(); row({ invite_token: 'tok-n-0123456789abcdef' });
    expect((await phoneLink(post({ token: 'tok-n-0123456789abcdef' }))).status).toBe(200);
    expect(sent.filter((m) => m.template === 'phone_link').map((m) => m.html.includes(LINK))).toEqual([is]);
  });
  const row = (more: object) => db.tables.athletes.push({ id: 'n', email: NOA, name: 'Noa Barak', coach_id: COACH_ID, group_id: 'g1', status: 'invited', approved: true, is_youth: false, invite_token: 'tok-n', birth_date: ADULT, role: null, extra_roles: [], ...more });
  it.each([true, false])('an approval from the members\' list, with somebody not signed in yet (switch %s)', async (is) => {
    setting(LINK); if (is) flag(); row({});
    await syncApprovedJoiner({ athleteId: 'n', approverEmail: null, approverIsSuperUser: true });
    expect(sent.filter((m) => m.template === 'registration_approved').map((m) => m.html.includes(LINK))).toEqual([is]);
  });
  it.each([true, false])('somebody who is signed in already and waits (switch %s)', async (is) => {
    setting(LINK); if (is) flag(); row({ approved: false, status: 'active', strava_auth: 'x' });
    expect((await approveAccount(post({ athleteId: 'n' }))).status).toBe(200);
    expect(sent.filter((m) => m.template === 'user_approved').map((m) => m.html.includes(LINK))).toEqual([is]);
  });
});

it.each(['feature_enablements', 'app_settings'])('%s cannot be read: approved and mailed as today', async (table) => {
  const off = await run(() => setting(LINK));
  expect(await run(() => { setting(LINK); flag(); broken = `${table}:select`; })).toEqual(off);
});

describe('the birth date of the form, inside', () => {
  const read = (id = 'n') => askedBirthDate(db.client as never, id);
  const asked = async (birth: string | null, more: object = {}) => { await ask(); born(birth); Object.assign(request(), { athlete_id: 'n', status: 'approved', ...more }); };
  it.each<[string, string | null, boolean]>([['under 21', young(), true], ['an adult', ADULT, false], ['no date given', null, false]])('%s', async (_n, birth, under21) => {
    await asked(birth);
    expect(await read()).toEqual({ date: birth, under21 });
    expect(await read('somebody-else')).toEqual({ date: null, under21: false });
  });
  it('a request nobody approved, and two that disagree: no date', async () => {
    await asked(ADULT, { status: 'pending' });
    expect((await read()).date).toBeNull();
    request().status = 'approved';
    db.tables.signup_requests.push({ ...request(), id: 'second', intake: { joiner: { birthDate: young(), guardianPhone: null, proven: 'x' } } });
    expect(await read()).toEqual({ date: null, under21: true });
  });
  it('the academy form fills it in too, and a disagreement does not', async () => {
    db.tables.academy_candidates.push({ id: 'c1', athlete_id: 'n', intake: { birthDate: ADULT } });
    expect((await read()).date).toBe(ADULT);
    await asked('1991-01-01');
    expect((await read()).date).toBeNull();
  });
  it.each(['signup_requests', 'academy_candidates'])('%s cannot be read: no date, and the website', async (table) => {
    await asked(ADULT); broken = `${table}:select`;
    expect(await read()).toEqual({ date: null, under21: true });
  });
});
