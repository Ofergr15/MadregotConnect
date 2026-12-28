// A personal join link is a credential only until its member has signed in once
// (lib/auth/invite-token). The real routes on an in-memory DB; synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const TOKEN = 'ab12cd34'.repeat(4);
const CARD_TOKEN = 'cd34ab12'.repeat(4);
const ID = '11111111-1111-4111-8111-111111111111';
const CREATED = '2026-01-01T00:00:00+00:00';
const SEEN = '2026-11-02T08:00:00+00:00';
const EVIL = 'stranger@example.test';

const ATHLETE = ['id', 'name', 'email', 'phone', 'role', 'status', 'approved', 'created_at', 'first_seen_at', 'last_seen_at', 'invite_token',
  'group_id', 'week_start_day', 'garmin_auth', 'has_garmin', 'garmin_authed_at', 'garmin_auth_failed_at', 'strava_auth', 'has_strava', 'strava_athlete_id', 'strava_enabled', 'data_source', 'avatar_url',
  'onboarding_status', 'coach_id', 'is_academy', 'academy_intake'];
const SCHEMA = {
  athletes: ATHLETE,
  onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'channel', 'meta', 'created_at'],
  groups: ['id', 'name', 'pace_profile', 'coach_id'],
  signup_requests: ['id', 'athlete_id', 'email', 'full_name', 'created_at'],
  academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'invite_token', 'invited_at', 'archived_at', 'accepted_at', 'athlete_id', 'intake'],
  email_log: ['id', 'template', 'athlete_id', 'created_at', 'candidate_id'],
  login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));

const mail = vi.hoisted(() => ({ code: vi.fn(async (_: { email: string }) => ({ ok: true })), phone: vi.fn(async (_: { email: string }) => ({ ok: true })), admin: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/email', () => ({
  notifyLoginCode: mail.code, notifyPhoneLink: mail.phone, notifyAdminNewUser: mail.admin, notifyAccountClosed: async () => ({ ok: true }),
  notifyAdminNewAcademyRegistration: async () => ({ ok: true }), notifyAcademyFormReceived: async () => ({ ok: true }),
}));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => undefined }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false, testOnlyGroupIds: async () => new Set<string>() }));
vi.mock('@/lib/watch/reconnect', () => ({ sendWaitingAfterReconnect: async () => 0, withinMs: async () => 0 }));
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: vi.fn(async () => ({ merged: true })) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({ recipients: 0, sent: 0 }), academyManagerIds: async () => [] }));
vi.mock('@/lib/academy/link-server', () => ({ likelyClubMember: async () => null }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));
const recorded = vi.hoisted(() => vi.fn(async (_p: unknown) => 'card-1'));
vi.mock('@/lib/academy/intake-server', async (orig) => ({ ...(await orig<object>()), recordFormCandidate: (_s: unknown, p: unknown) => recorded(p) }));
const sessions: string[] = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async (_a: unknown, email: string) => {
    sessions.push(email);
    return { session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  },
}));
const exchanged = vi.hoisted(() => vi.fn(async () => ({ t: 1 })));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: { exchangeTicket: exchanged } }));

const me = () => db.tables.athletes.find((a) => a.id === ID)!;
const person = (over: Record<string, unknown> = {}) => {
  db.tables.athletes = [{
    id: ID, name: 'Noa Barak', email: 'noa@example.test', phone: '0500000000', role: 'runner', status: 'invited', approved: true,
    created_at: CREATED, first_seen_at: null, last_seen_at: null, invite_token: TOKEN, group_id: 'g1', week_start_day: 0,
    garmin_auth: null, strava_auth: null, strava_athlete_id: null, strava_enabled: false, data_source: null, avatar_url: null,
    onboarding_status: null, coach_id: COACH_ID, is_academy: false, academy_intake: null, ...over,
  }];
};
const post = (path: string, body: unknown) => new Request(`https://x.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as never;
const answer = async (r: Response) => ({ status: r.status, text: await r.clone().text(), json: await r.json() });

const connect = async (body: object) => answer(await (await import('@/app/api/athletes/connect/route')).POST(post('/api/athletes/connect', { inviteToken: TOKEN, ...body })));
const groups = async () => {
  const { NextRequest } = await import('next/server');
  return answer(await (await import('@/app/api/join/groups/route')).GET(new NextRequest(`https://x.test/api/join/groups?token=${TOKEN}`)));
};
const code = async (body: object) => answer(await (await import('@/app/api/auth/email-code/route')).POST(post('/api/auth/email-code', { token: TOKEN, ...body })));
const phoneLink = async () => answer(await (await import('@/app/api/join/phone-link/route')).POST(post('/api/join/phone-link', { token: TOKEN })));
const event = async () => answer(await (await import('@/app/api/onboarding/event/route')).POST(post('/api/onboarding/event', { step: 'join_open', token: TOKEN })));
const garmin = async () => answer(await (await import('@/app/api/garmin/ticket-auth/route')).POST(post('/api/garmin/ticket-auth', { inviteToken: TOKEN, ticket: 't' })));
const strava = async () => {
  const r = await (await import('@/app/api/strava/callback/route')).GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=join:${TOKEN}`));
  const l = new URL(r.headers.get('location')!);
  return l.pathname + l.search;
};
let ip = 0;
const academyForm = async (body: object) => answer(await (await import('@/app/api/academy/register/route')).POST(new Request('https://x.test/api/academy/register', {
  method: 'POST', headers: { 'x-forwarded-for': `10.8.0.${++ip}` }, body: JSON.stringify({ name: 'Stranger Name', email: EVIL, phone: '0509999999', inviteToken: CARD_TOKEN, ...body }),
})));
const academyPrefill = async () => answer(await (await import('@/app/api/academy/register/route')).GET(new Request(`https://x.test/api/academy/register?i=${CARD_TOKEN}`)));

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA, unique: { athletes: [['email'], ['strava_athlete_id']] } });
  db.tables.groups.push({ id: 'g1', name: 'Group 1', pace_profile: null, coach_id: COACH_ID }, { id: 'g2', name: 'Group 2', pace_profile: null, coach_id: COACH_ID });
  sessions.length = 0;
  vi.clearAllMocks();
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'c', STRAVA_CLIENT_SECRET: 's', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', SUPABASE_SERVICE_ROLE_KEY: 't', LOGIN_CODE_SECRET: 'x' })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, athlete: { id: 777, firstname: 'Stranger', lastname: 'Runner' } })));
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

/** Every way a row can say "this member has already been inside". */
const SIGNED_IN: Array<[string, () => void]> = [
  ['last_seen_at', () => person({ status: 'active', first_seen_at: SEEN, last_seen_at: SEEN })],
  ['last_seen_at while the row still says invited', () => person({ last_seen_at: SEEN })],
  ['a real first_seen_at', () => person({ status: 'active', first_seen_at: SEEN })],
  ['a code just verified, the app not open yet', () => { person({ status: 'active' }); db.tables.onboarding_events.push({ id: 'e', step: 'code_verified', athlete_id: ID }); }],
  ['a Strava sign-in just recorded', () => { person({ status: 'active' }); db.tables.onboarding_events.push({ id: 'e', step: 'strava_login', athlete_id: ID }); }],
  ['disconnected', () => person({ status: 'disconnected' })],
];

describe.each(SIGNED_IN)('already signed in (%s): the link opens nothing', (_n, prepare) => {
  let before = '';
  beforeEach(() => { prepare(); before = JSON.stringify(me()); });
  const untouched = () => expect(JSON.stringify(me())).toBe(before);

  it('connect: another email is refused with a code, nothing is written', async () => {
    const r = await connect({ email: EVIL, name: 'Evil', groupId: 'g2', weekStartDay: 1 });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('email-locked');
    expect(r.text).not.toMatch(/noa|Noa/);
    untouched();
  });

  it.each([['the same email', { email: ' NOA@example.test ' }], ['no email', {}]])('connect: %s goes on, but no other field moves and no details come back', async (_m, extra) => {
    const r = await connect({ name: 'Evil', groupId: 'g2', weekStartDay: 1, ...extra });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ success: true, alreadyJoined: true });
    expect(mail.admin).not.toHaveBeenCalled();
    untouched();
  });

  it('join/groups: no name, email, pack or watch state', async () => {
    const r = await groups();
    expect(r.json.groups).toEqual([]);
    expect(r.json.athlete).toMatchObject({ name: '', email: '', groupId: null, garminConnected: false, alreadyJoined: true });
    expect(r.text).not.toMatch(/noa|Noa|g1/);
  });

  it('strava callback: no Strava on the row and no session', async () => {
    expect(await strava()).toBe(`/join/${TOKEN}?strava=code`);
    expect(sessions).toEqual([]);
    untouched();
  });

  it('garmin: no watch account is written, and Garmin is not called', async () => {
    const r = await garmin();
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('invite-already-used');
    expect(exchanged).not.toHaveBeenCalled();
    untouched();
  });

  it('onboarding/event: the step is kept without their name on it', async () => {
    const had = db.tables.onboarding_events.length;
    expect((await event()).status).toBe(200);
    expect(db.tables.onboarding_events).toHaveLength(had + 1);
    expect(db.tables.onboarding_events[had].athlete_id).toBeNull();
  });
});

// Closed as well, and the member is told why instead of being sent on to a sign-in that would refuse them.
describe('removed by staff: the link opens nothing', () => {
  const REFUSED = { status: 403, json: { error: 'Account is not active', code: 'account_not_active' } };
  let before = '';
  beforeEach(() => { person({ status: 'removed' }); before = JSON.stringify(me()); });
  const untouched = () => expect(JSON.stringify(me())).toBe(before);

  it.each([['another email', { email: EVIL }], ['the same email', { email: ' NOA@example.test ' }], ['no email', {}]])('connect: %s is refused, nothing is written or sent', async (_m, extra) => {
    const r = await connect({ name: 'Evil', groupId: 'g2', weekStartDay: 1, ...extra });
    expect(r).toMatchObject(REFUSED);
    expect(r.text).not.toMatch(/noa|Noa/);
    expect(mail.admin).not.toHaveBeenCalled();
    untouched();
  });

  it('join/groups: a dead link, with nothing about them', async () => {
    expect((await groups()).json).toEqual({ groups: [] });
  });

  it('strava callback: no Strava on the row and no session', async () => {
    expect(await strava()).toBe(`/join/${TOKEN}?strava=invalid`);
    expect(sessions).toEqual([]);
    untouched();
  });

  it('garmin: no watch account is written, and Garmin is not called', async () => {
    expect(await garmin()).toMatchObject(REFUSED);
    expect(exchanged).not.toHaveBeenCalled();
    untouched();
  });

  it('onboarding/event: the step is kept without their name on it', async () => {
    const had = db.tables.onboarding_events.length;
    expect((await event()).status).toBe(200);
    expect(db.tables.onboarding_events).toHaveLength(had + 1);
    expect(db.tables.onboarding_events[had].athlete_id).toBeNull();
  });
});

describe('already signed in: what stays open is a code to the saved address', () => {
  beforeEach(() => person({ status: 'active', first_seen_at: SEEN, last_seen_at: SEEN }));

  it("'who' answers the masked address and no name", async () => {
    expect((await code({ action: 'who' })).json).toEqual({ firstName: null, maskedEmail: 'n•••@example.test' });
  });

  it("'send' mails the member's own address, whatever email the caller adds", async () => {
    expect((await code({ action: 'send', email: EVIL })).status).toBe(200);
    expect(mail.code).toHaveBeenCalledTimes(1);
    expect(mail.code.mock.calls[0][0].email).toBe('noa@example.test');
  });

  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const asked = (over: Record<string, unknown>) => ({ id: `e${over.created_at}`, step: 'phone_link_mailed', athlete_id: ID, meta: {}, ...over });
  const asks = () => db.tables.onboarding_events.filter((e) => String(e.step).startsWith('phone_link'));
  const freshDb = (over: object = {}) => { db = createMemoryDb({ schema: SCHEMA, unique: { onboarding_events: [['id']] }, ...over }); person(); };

  it('phone-link: five mails an hour whatever address is on the row, then it says so', async () => {
    freshDb();
    db.tables.onboarding_events = [5, 10, 15, 20, 25].map((m) => asked({ created_at: at(m) }));
    expect(await phoneLink()).toMatchObject({ status: 429, json: { error: 'too-many' } });
    expect(mail.phone).not.toHaveBeenCalled();
    expect(asks()).toHaveLength(5); // the refused ask leaves nothing behind
    db.tables.onboarding_events[0].created_at = at(61);
    expect((await phoneLink()).status).toBe(200);
    expect(mail.phone).toHaveBeenCalledTimes(1);
  });
  it('phone-link: ten at once are one mail and one record', async () => {
    freshDb();
    const all = await Promise.all(Array.from({ length: 10 }, () => phoneLink()));
    expect(mail.phone).toHaveBeenCalledTimes(1);
    expect(all.filter((r) => r.json.throttled)).toHaveLength(9);
    expect(asks().map((e) => e.step)).toEqual(['phone_link_mailed']);
  });
  it('phone-link: two at once on both sides of a two-minute mark are never two mails', async () => {
    freshDb();
    const { claimPhoneLink } = await import('@/lib/onboarding/phone-link-claim');
    const mark = Math.ceil(Date.now() / 120_000) * 120_000 - 120_000;
    const both = await Promise.all([mark - 5, mark + 5].map((now) => claimPhoneLink(db.client as never, ID, null, now)));
    expect(both.filter((c) => c.ok).length).toBeLessThanOrEqual(1);
  });
  it('phone-link: asked again within two minutes, also after the address was corrected: no mail, and the answer says so', async () => {
    freshDb();
    await phoneLink();
    me().email = 'noa.right@example.test';
    expect((await phoneLink()).json).toEqual({ ok: true, throttled: true });
    expect(mail.phone).toHaveBeenCalledTimes(1);
    db.tables.onboarding_events.forEach((e) => { e.created_at = at(3); e.id = 'earlier'; });
    await phoneLink();
    expect(mail.phone.mock.calls[1][0].email).toBe('noa.right@example.test');
  });
  it.each(['insert', 'select'] as const)('phone-link: the record could not be written or read (%s): nobody is mailed', async (op) => {
    freshDb({ fail: (q: { table: string; op: string }) => (q.table === 'onboarding_events' && q.op === op ? { message: 'down' } : null) });
    me().last_seen_at = SEEN;
    expect((await phoneLink()).status).toBe(503);
    expect(mail.phone).not.toHaveBeenCalled();
  });
  it('phone-link: a mail that was refused is not recorded as one, and can be asked for again', async () => {
    freshDb();
    mail.phone.mockResolvedValueOnce({ ok: false, status: 'refused' } as never);
    expect((await phoneLink()).status).toBe(502);
    expect(asks()).toEqual([]);
    expect((await phoneLink()).status).toBe(200);
  });
  it('phone-link: a send with no answer may have arrived: it counts, but never reads as mailed', async () => {
    freshDb();
    mail.phone.mockResolvedValueOnce({ ok: false, status: 'failed' } as never);
    expect((await phoneLink()).status).toBe(502);
    expect(asks().map((e) => e.step)).toEqual(['phone_link_asked']);
    expect((await phoneLink()).json).toMatchObject({ throttled: true });
    const { leadTimeline } = await import('@/lib/admin/leads');
    expect(leadTimeline({ athleteId: ID, signupIds: [], candidateIds: [], refs: [] } as never, { emails: [], touches: [], events: asks() as never })).toEqual([]);
  });
  it('phone-link mails the member and answers a masked address', async () => {
    const r = await phoneLink();
    expect(r.status).toBe(200);
    expect(mail.phone.mock.calls[0][0].email).toBe('noa@example.test');
    expect(r.text).not.toContain('noa@');
  });
});

/** Invited and never inside, in each shape such a row really has. */
const NOT_YET: Array<[string, Record<string, unknown>]> = [
  ['a fresh invite', {}],
  ['invited before migration 102, which backfilled first_seen_at = created_at', { first_seen_at: CREATED }],
  ['approved academy trainee: active before any sign-in', { status: 'active', is_academy: true }],
  ['saved the form once already: active, never inside', { status: 'active', onboarding_status: 'google_authed' }],
];

describe.each(NOT_YET)('not signed in yet (%s): joining works as before', (_n, over) => {
  beforeEach(() => person(over));

  it('the form is prefilled', async () => {
    expect((await groups()).json.athlete).toMatchObject({ name: 'Noa Barak', email: 'noa@example.test', groupId: 'g1' });
  });

  it('name, pack, week and ANOTHER email than the invitation went to are saved', async () => {
    const r = await connect({ name: 'Noa B', email: 'Noa.New@example.test', groupId: 'g2', weekStartDay: 1 });
    expect(r.status).toBe(200);
    expect(r.json.athlete).toMatchObject({ id: ID, email: 'noa.new@example.test' });
    expect(me()).toMatchObject({ name: 'Noa B', email: 'noa.new@example.test', group_id: 'g2', week_start_day: 1, status: 'active' });
  });

  it('save, correct the email, then Strava: signed in on the last address', async () => {
    await connect({ name: 'Noa B', email: 'typo@example.test' });
    await connect({ name: 'Noa B', email: 'right@example.test' });
    expect(await strava()).toMatch(/^\/auth\/resolve/);
    expect(sessions).toEqual(['right@example.test']);
    expect(me()).toMatchObject({ strava_athlete_id: 777, status: 'active' });
    // …and from that moment the same link is spent.
    expect(await strava()).toBe(`/join/${TOKEN}?strava=code`);
    expect((await connect({ email: EVIL })).json.error).toBe('email-locked');
  });

  it('Garmin, then the form', async () => {
    expect((await garmin()).json).toMatchObject({ connected: true });
    expect(me().garmin_auth).toBeTruthy();
    expect((await connect({ name: 'Noa B', email: 'noa@example.test' })).status).toBe(200);
  });

  it("'who' greets by name and the step is recorded on them", async () => {
    expect((await code({ action: 'who' })).json).toEqual({ firstName: 'Noa', maskedEmail: 'n•••@example.test' });
    await event();
    expect(db.tables.onboarding_events.at(-1)!.athlete_id).toBe(ID);
  });
});

describe('connect, not signed in yet: what is still refused', () => {
  it("an approver's address cannot be typed in: powers come with it and the Strava step proves no address", async () => {
    const { APPROVER_EMAILS } = await import('@/lib/constants');
    person();
    for (const email of APPROVER_EMAILS) {
      const r = await connect({ email: email.toUpperCase() });
      expect(r.status).toBe(409);
      expect(r.json.error).toBe('email-not-allowed');
    }
    expect(me().email).toBe('noa@example.test');
  });

  it('a member that cannot be checked is not treated as open', async () => {
    person();
    db = createMemoryDb({ schema: { ...SCHEMA, athletes: ATHLETE.filter((c) => c !== 'last_seen_at') } });
    person();
    expect((await connect({ email: EVIL })).status).toBe(500);
    expect(await strava()).toMatch(/^\/\?strava=error/);
    expect(sessions).toEqual([]);
    expect(me().email).toBe('noa@example.test');
  });

  it('an unknown token is still 404', async () => {
    person({ invite_token: 'ff'.repeat(16) });
    expect((await connect({ name: 'x' })).status).toBe(404);
  });
});

describe("academy form, by the card's own link", () => {
  const card = (over: object = {}) => db.tables.academy_candidates.push({
    id: 'card-1', name: 'Noa Barak', email: 'noa@example.test', phone: '0500000000', source: 'new', invite_token: CARD_TOKEN,
    invited_at: new Date().toISOString(), archived_at: null, accepted_at: null, athlete_id: ID, intake: null, ...over,
  });

  it.each([['approved', true], ['still waiting', false]])('signed in (%s): the row keeps its email, name and phone; the answers go to the card', async (_n, approved) => {
    person({ onboarding_status: 'academy_pending', is_academy: true, approved, last_seen_at: SEEN });
    card({ accepted_at: approved ? SEEN : null });
    const before = JSON.stringify(me());
    expect((await academyForm({})).status).toBe(200);
    expect(JSON.stringify(me())).toBe(before);
    expect(db.tables.athletes).toHaveLength(1);
    expect(recorded).toHaveBeenCalledTimes(1);
  });

  it('not signed in: a corrected email is saved on the pending row, as before', async () => {
    person({ onboarding_status: 'academy_pending', is_academy: true, approved: false });
    card();
    expect((await academyForm({ name: 'Noa Barak', email: 'noa.new@example.test' })).status).toBe(200);
    expect(me()).toMatchObject({ email: 'noa.new@example.test', status: 'invited', approved: false });
  });

  it('prefill: open while the invitation is live, empty once accepted and signed in', async () => {
    person({ last_seen_at: SEEN });
    card();
    expect((await academyPrefill()).json.prefill).toMatchObject({ email: 'noa@example.test' });
    db.tables.academy_candidates[0].accepted_at = SEEN;
    expect((await academyPrefill()).json).toEqual({ prefill: null });
    person();
    expect((await academyPrefill()).json.prefill).toMatchObject({ email: 'noa@example.test' });
  });
});

describe('every route that takes the link asks whether it is spent', () => {
  it.each([
    'app/api/athletes/connect/route.ts', 'app/api/join/groups/route.ts', 'app/api/auth/email-code/route.ts', 'app/api/onboarding/event/route.ts',
    'app/api/strava/callback/route.ts', 'app/api/academy/register/route.ts', 'lib/garmin/store-auth.ts', 'lib/academy/intake-server.ts',
  ])('%s', (file) => {
    expect(readFileSync(join(__dirname, '..', file), 'utf8')).toMatch(/await inviteTokenSpent\(/);
  });

  it('the join page sends a signed-in member to the code screen', () => {
    const src = readFileSync(join(__dirname, '../app/join/[token]/page.tsx'), 'utf8');
    expect(src).toMatch(/alreadyJoined\) \{\s*window\.location\.replace\(`\/welcome\?t=/);
  });
});

// Item 166: a new name on the personal link is written in English, as on the join form. One that is there already may stay.
describe('the name on the personal link', () => {
  const HE = 'נועה ברק';
  it('a new name in Hebrew is not saved, and the answer says how to write it', async () => {
    person();
    const r = await connect({ name: HE, email: 'noa@example.test' });
    expect([r.status, r.json.code]).toEqual([400, 'name-not-latin']);
    expect(r.json.message).toContain('באנגלית');
    expect(me()).toMatchObject({ name: 'Noa Barak', status: 'invited' });
  });
  it.each([
    ['another name in English', { name: 'Noa Bar-On' }, {}, 'Noa Bar-On'],
    ['the Hebrew name that is there already', { name: `${HE} ` }, { name: HE }, `${HE} `],
    ['a Hebrew name in the academy', { name: HE }, { is_academy: true }, HE],
    ['no name', {}, {}, 'Noa Barak'],
  ])('%s: saved as before', async (_n, body, row, kept) => {
    person(row);
    expect((await connect(body)).status).toBe(200);
    expect(me()).toMatchObject({ name: kept, status: 'active' });
  });
});
