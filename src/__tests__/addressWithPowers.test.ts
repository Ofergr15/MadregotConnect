// The owner's and approvers' powers come with an address. Here: who may put such an address on a row, and what a
// join link or a Strava account then opens. Real routes and the real session resolver on an in-memory DB; every
// address is made up, the lists are replaced below.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const OWNER = 'owner@club.example';
const APPROVER = 'approver@club.example';
const GRANTER = 'granter@club.example';
const KEPT = 'kept@club.example';
const OLD_COACH = 'old.coach@club.example';
vi.mock('@/lib/constants', async (orig) => {
  const is = (...list: string[]) => (e: string | null | undefined) => !!e && list.includes(e.toLowerCase().trim());
  return {
    ...(await orig<typeof import('@/lib/constants')>()),
    isSuperUser: is('owner@club.example'), canApprove: is('approver@club.example'), canGrantAdmin: is('granter@club.example'), isProtectedEmail: is('kept@club.example'),
  };
});

const ATHLETE = ['id', 'name', 'email', 'phone', 'role', 'extra_roles', 'is_super_user', 'is_approver', 'is_core_runner', 'status', 'approved', 'approved_at', 'approved_by', 'created_at', 'first_seen_at',
  'last_seen_at', 'invite_token', 'group_id', 'garmin_auth', 'has_garmin', 'strava_auth', 'has_strava', 'strava_athlete_id', 'strava_enabled', 'data_source', 'avatar_url',
  'onboarding_status', 'week_start_day', 'apple_sub', 'coach_id', 'is_academy', 'is_story_editor', 'academy_intake', 'academy_band_id', 'academy_training_since'];
const SCHEMA = {
  athletes: ATHLETE,
  coaches: ['id', 'email', 'name', 'role'],
  push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth', 'user_agent', 'created_at', 'last_success_at'],
  onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'platform', 'standalone', 'app_version', 'channel', 'meta', 'created_at'],
  signup_requests: ['id', 'apple_sub', 'athlete_id', 'email', 'full_name', 'status', 'created_at', 'intake'],
  academy_candidates: ['id', 'name', 'email', 'phone', 'source', 'invite_token', 'invited_at', 'archived_at', 'accepted_at', 'updated_at', 'athlete_id', 'intake'],
  app_settings: ['key', 'value', 'updated_at'],
  athlete_claims: ['id', 'token', 'shell_athlete_id', 'target_athlete_id', 'sent_to', 'created_at', 'expires_at', 'claimed_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// The sign-up as it was: a stranger from Strava gets a waiting row (with the one form on, they are sent to /register and nothing is written).
vi.mock('@/lib/join/signup-flow-server', () => ({ signupFlowSwitches: async () => ({ on: false, u21: false }) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
const mails: Array<{ email: string; token: string }> = [];
/** What a route left for after its answer. */
const later: Array<() => unknown> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => { later.push(fn); } }));
vi.mock('@/lib/email', () => {
  const ok = async () => ({ ok: true });
  return { notifyAthleteClaim: async (c: { email: string; token: string }) => { mails.push(c); return { ok: true }; }, notifyAcademyExistingForm: ok, notifyAdminNewUser: ok, notifyAdminNewAcademyRegistration: ok, notifyAcademyFormReceived: ok };
});
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => undefined }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => undefined }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => undefined, academyManagerIds: async () => [] }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));
vi.mock('@/lib/onboarding/approval-sync', () => ({ syncApprovedJoiner: async () => ({ emailed: true, emailReason: null }) }));
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: vi.fn(async () => ({ merged: false })) }));
vi.mock('@/lib/signup-queue', () => ({ queuePendingStravaSignup: async () => undefined }));

/** A token of the real shape. The signature check is replaced by reading the address back. */
const tokenOf = (email: string) => ['h', Buffer.from(JSON.stringify({ email, exp: 9999999999, n: Math.random() })).toString('base64url'), 's'].join('.');
vi.mock('@/lib/auth/local-jwt', () => ({
  verifyAccessTokenLocally: async (t: string) => ({ kind: 'valid', email: JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).email }),
}));
const sessions: string[] = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async (_a: unknown, email: string) => {
    sessions.push(email);
    return { session: { access_token: tokenOf(email), refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  },
}));

type Row = Record<string, unknown> & { email: string };
const row = (over: Record<string, unknown>): Row => {
  const r: Row = {
    phone: null, role: 'runner', extra_roles: null, is_super_user: false, is_approver: false, is_core_runner: false, status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z',
    first_seen_at: null, last_seen_at: '2026-11-01T00:00:00Z', invite_token: null, group_id: null, garmin_auth: null, strava_auth: null, strava_athlete_id: null, strava_enabled: false,
    data_source: null, avatar_url: null, onboarding_status: null, coach_id: 'c', is_academy: false, is_story_editor: false, academy_intake: null, ...over, email: over.email as string,
  };
  db.tables.athletes.push(r);
  return r;
};
const ID = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const COACH = 'coach@club.example';
const MANAGER = 'manager@club.example';
const APPROVING = 'approving@club.example';

const send = (path: string, as: string, body?: unknown, more: Record<string, string> = {}) => new Request(`https://x.test${path}`, {
  method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${tokenOf(as)}`, 'content-type': 'application/json', ...more }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const add = async (email: string, as = COACH) => {
  const r = await (await import('@/app/api/athletes/route')).POST(send('/api/athletes', as, { name: 'Dana Levi', email }));
  return { status: r.status, body: await r.json() };
};
const moveIn = async (email: string, as = MANAGER) => {
  const r = await (await import('@/app/api/academy/members/invite/route')).POST(send('/api/academy/members/invite', as, { name: 'Dana Levi', email, coachIds: [] }));
  return { status: r.status, body: await r.json() };
};
const back = async (state: string) => {
  const r = await (await import('@/app/api/strava/callback/route')).GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=${encodeURIComponent(state)}`));
  return new URL(r.headers.get('location')!);
};
const joinByStrava = (inviteLink: string) => back(`join:${inviteLink.split('/join/')[1]}`);
const loginByStrava = () => back('login');
/** What the session in that redirect may do, by the real resolver. */
const whoIs = async (l: URL) => {
  const token = new URLSearchParams(l.hash.slice(1)).get('access_token');
  if (!token) return null;
  const a = await (await import('@/lib/auth-session')).requireSession(new Request('https://x.test/api/feed', { headers: { authorization: `Bearer ${token}` } }));
  return a.ok ? { isSuperUser: a.user.isSuperUser, canApprove: a.user.canApprove, isStaff: a.user.isStaff } : { refused: a.error };
};
const connectFor = async (athleteId: string, as = COACH) => {
  const r = await (await import('@/app/api/strava/route')).GET(send(`/api/strava?athleteId=${athleteId}`, as));
  const body = await r.json();
  return { status: r.status, body, state: body.authUrl ? new URL(body.authUrl).searchParams.get('state')! : null };
};
const rowOf = (email: string) => db.tables.athletes.find((a) => a.email === email);

// Loaded here once: on a busy machine it takes seconds, and they are not to come out of the first test's five.
await import('@/app/api/athletes/route');
await import('@/app/api/academy/members/invite/route');
await import('@/app/api/strava/callback/route');
await import('@/app/api/strava/route');

beforeEach(async () => {
  db = createMemoryDb({
    schema: SCHEMA, unique: { athletes: [['email'], ['strava_athlete_id']], app_settings: [['key']] },
    defaults: { athletes: () => ({ id: crypto.randomUUID(), created_at: '2026-12-01T00:00:00Z', approved: false, role: 'runner' }), athlete_claims: () => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 1800_000).toISOString(), claimed_at: null }) },
  });
  row({ id: ID(1), name: 'Coach', email: COACH, role: 'coach' });
  row({ id: ID(2), name: 'Manager', email: MANAGER, extra_roles: ['academy_manager'] });
  row({ id: ID(3), name: 'Approving', email: APPROVING, is_approver: true, role: 'coach' });
  sessions.length = 0;
  mails.length = 0;
  later.length = 0;
  (await import('@/lib/auth-session')).clearSessionCache();
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'c', STRAVA_CLIENT_SECRET: 's', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, athlete: { id: 777, firstname: 'Some', lastname: 'Body' } })));
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

const POWERS: Array<[string, string]> = [
  ['the owner', OWNER], ['an approver', APPROVER], ['who may grant admin', GRANTER], ['a protected account', KEPT], ['a coach of the old coaches table', OLD_COACH],
  ['capitals and spaces', `  ${OWNER.toUpperCase()}\n`], ['capitals, an approver', ' Approver@Club.Example '], ['capitals, the old table', ' Old.Coach@CLUB.example '],
];

describe('staff without the approval right', () => {
  beforeEach(() => { db.tables.coaches.push({ id: 'oc', email: OLD_COACH, name: 'Old', role: 'admin' }); });

  it.each(POWERS)('cannot add an address that carries powers: %s', async (_n, email) => {
    const before = db.tables.athletes.length;
    const r = await add(email);
    expect(r).toMatchObject({ status: 409, body: { error: 'email-not-allowed' } });
    expect(r.body).not.toHaveProperty('inviteLink');
    expect(db.tables.athletes).toHaveLength(before);
  });

  it.each(POWERS)('nor by the academy move-in: %s', async (_n, email) => {
    const before = db.tables.athletes.length;
    expect(await moveIn(email)).toMatchObject({ status: 409, body: { error: 'email-not-allowed' } });
    expect(db.tables.athletes).toHaveLength(before);
    expect(db.tables.academy_candidates).toHaveLength(0);
  });

  it('the move-in still says so when that person is in the app already', async () => {
    row({ id: ID(6), name: 'Owner', email: OWNER });
    expect(await moveIn(OWNER)).toMatchObject({ status: 409, body: { error: 'already_in_app', athleteId: ID(6) } });
  });

  it('anybody else is added as before, and the link still opens their account by Strava', async () => {
    const r = await add(' Dana@Example.test ');
    expect(r).toMatchObject({ status: 200, body: { athlete: { email: 'dana@example.test', status: 'invited', approved: true } } });
    expect(await whoIs(await joinByStrava(r.body.inviteLink))).toEqual({ isSuperUser: false, canApprove: false, isStaff: false });
    expect(sessions).toEqual(['dana@example.test']);
    expect((await moveIn('noa@example.test')).status).toBe(200);
  });

  it('the old coaches table that cannot be read stops the add; one that does not exist is empty', async () => {
    const noTable = Object.fromEntries(Object.entries(SCHEMA).filter(([t]) => t !== 'coaches'));
    const people = db.tables.athletes;
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'coaches' ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes.push(...people);
    expect((await add('dana@example.test')).status).toBe(500);
    expect((await moveIn('noa@example.test')).status).toBe(500);
    expect(db.tables.athletes).toHaveLength(people.length);
    db = createMemoryDb({ schema: noTable });
    db.tables.athletes.push(...people);
    expect((await add('dana@example.test')).status).toBe(200);
  });
});

describe('with the approval right', () => {
  it('such an address can be added, and even then its link opens no session by Strava', async () => {
    for (const email of [OWNER, APPROVER]) {
      const r = await add(email, APPROVING);
      expect(r.status).toBe(200);
      const l = await joinByStrava(r.body.inviteLink);
      expect(l.pathname + l.search).toMatch(/^\/join\/[0-9a-f]{32}\?strava=code$/);
      expect(rowOf(email)).toMatchObject({ status: 'invited' });
      expect(rowOf(email)!.strava_athlete_id ?? null).toBeNull();
    }
    expect(sessions).toEqual([]);
  });
});

describe('a join link that is out already', () => {
  const TOKEN = 'ab'.repeat(16);
  it.each([['the owner', OWNER, true], ['the owner, not approved', OWNER, false], ['an approver', APPROVER, true], ['the old coaches table', OLD_COACH, true], ['the row has capitals', 'Owner@Club.Example', true]])(
    'opens nothing by Strava, and a Strava sign-in afterwards is a stranger: %s', async (_n, email, approved) => {
      db.tables.coaches.push({ id: 'oc', email: OLD_COACH, name: 'Old', role: 'admin' });
      const r = row({ id: ID(5), name: 'Dana Levi', email, status: 'invited', approved, invite_token: TOKEN, last_seen_at: null });
      const before = JSON.stringify(r);
      const l = await joinByStrava(`/join/${TOKEN}`);
      expect(l.pathname + l.search).toBe(`/join/${TOKEN}?strava=code`);
      expect(sessions).toEqual([]);
      expect(JSON.stringify(rowOf(email))).toBe(before);
      expect(await whoIs(await loginByStrava())).toEqual({ refused: 'pending_approval' });
    });
});

describe('connecting Strava for somebody else: the next Strava sign-in is that person', () => {
  const OF = [['the owner', { email: OWNER }], ['an approver', { email: APPROVER }], ['capitals', { email: 'Owner@Club.Example' }],
    ['the owner by the mark on the row', { email: 'strava_5@strava.madregot.local', is_super_user: true }], ['an approver by the mark on the row', { email: 'yael@example.test', is_approver: true }]] as const;

  it.each(OF)('staff without the approval right cannot, for %s', async (_n, over) => {
    row({ id: ID(6), name: 'Has Powers', ...over });
    expect((await connectFor(ID(6))).status).toBe(403);
    expect(await whoIs(await loginByStrava())).toEqual({ refused: 'pending_approval' });
  });

  it('they still can for an ordinary member, and people with powers for themselves, and the owner for everybody', async () => {
    row({ id: ID(6), name: 'Owner', email: OWNER });
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    const r = await connectFor(ID(7));
    expect(r.status).toBe(200);
    await back(r.state!);
    expect(rowOf('dana@example.test')!.strava_athlete_id).toBe(777);
    expect((await connectFor(ID(6), OWNER)).status).toBe(200);
    expect((await connectFor(ID(3), OWNER)).status).toBe(200);
    expect((await connectFor(ID(3), APPROVING)).status).toBe(200);
  });

  it('whose row it is could not be read: nothing is started', async () => {
    const people = db.tables.athletes;
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'athletes' && q.filters.some((f) => f.includes(ID(7))) ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes.push(...people);
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    expect((await connectFor(ID(7))).status).toBe(503);
  });
});

describe('the sign-in of people who have powers does not change', () => {
  it('the owner whose own Strava is on the row signs in by Strava with every right', async () => {
    row({ id: ID(6), name: 'Owner', email: OWNER, strava_athlete_id: 777, strava_auth: 'x' });
    expect(await whoIs(await loginByStrava())).toMatchObject({ isSuperUser: true });
  });
});

describe('connecting Strava for a row whose role gives more than the caller has', () => {
  const ADMIN = 'admin@club.example';
  beforeEach(() => { row({ id: ID(4), name: 'Admin', email: ADMIN, role: 'admin' }); });
  const target = (over: Record<string, unknown>) => row({ id: ID(7), name: 'Target', email: 'target@example.test', ...over });

  it.each([
    ['a club coach', COACH, 'an admin', { role: 'admin' }],
    ['a club coach', COACH, 'an admin by an extra role', { role: 'coach', extra_roles: ['admin'] }],
    ['a club coach', COACH, 'an academy manager', { extra_roles: ['academy_manager'] }],
    ['a club coach', COACH, 'an academy coach', { role: 'academy_coach' }],
    ['an academy manager', MANAGER, 'a club coach', { role: 'coach' }],
    ['an admin', ADMIN, 'the owner', { email: OWNER }],
    ['an admin', ADMIN, 'an approver', { is_approver: true }],
    ['an approver', APPROVING, 'an admin', { role: 'admin' }],
    ['an approver', APPROVING, 'the owner', { email: OWNER }],
  ])('%s (%s) cannot, for %s', async (_c, as, _t, over) => {
    target(over as Record<string, unknown>);
    expect((await connectFor(ID(7), as as string)).status).toBe(403);
    expect(await whoIs(await loginByStrava())).toEqual({ refused: 'pending_approval' });
  });

  it.each([
    ['a club coach, for a club coach', COACH, { role: 'coach' }], ['a club coach, for a core runner', COACH, { role: 'core_runner', is_core_runner: true }],
    ['a club coach, for an academy trainee', COACH, { role: 'academy_user', is_academy: true }], ['an academy manager, for a member', MANAGER, {}],
    ['an admin, for a coach', ADMIN, { role: 'coach' }], ['an admin, for an admin', ADMIN, { role: 'admin' }], ['an admin, for an academy manager', ADMIN, { extra_roles: ['academy_manager'] }],
    ['the owner, for an admin', OWNER, { role: 'admin' }], ['an approver, for an approver', APPROVING, { is_approver: true }],
  ])('as before: %s', async (_n, as, over) => {
    if (as === OWNER) row({ id: ID(6), name: 'Owner', email: OWNER });
    target(over as Record<string, unknown>);
    expect((await connectFor(ID(7), as as string)).status).toBe(200);
  });

  it('a database without the extra roles column still knows the marks on the row', async () => {
    const people = db.tables.athletes;
    db = createMemoryDb({ schema: { ...SCHEMA, athletes: ATHLETE.filter((c) => c !== 'extra_roles') } });
    db.tables.athletes.push(...people.map(({ extra_roles: _x, ...r }) => r));
    target({ is_approver: true });
    expect((await connectFor(ID(7))).status).toBe(403);
  });

  it('as before: an admin for themselves', async () => {
    expect((await connectFor(ID(4), ADMIN)).status).toBe(200);
  });
});

const setting = (key: string, value: unknown) => { db.tables.app_settings.push({ key, value: JSON.stringify(value), updated_at: '2026-12-01T00:00:00Z' }); };

describe('what the permissions screen gives counts too', () => {
  const ADMIN = 'admin@club.example';
  const GIVES: Array<[string, () => void]> = [
    ['the club managers list', () => setting('club_managers', [ID(7)])],
    ['the sharing switch', () => { rowOf('target@example.test')!.is_story_editor = true; }],
    ['a content permission', () => setting('access_grants', { [ID(7)]: { content: { messages: 1 } } })],
    ['ordering for others', () => setting('access_grants', { [ID(7)]: { podium: { forOthers: true } } })],
  ];
  beforeEach(() => { row({ id: ID(4), name: 'Admin', email: ADMIN, role: 'admin' }); row({ id: ID(7), name: 'Target', email: 'target@example.test' }); });

  it.each(GIVES)('%s: a member link gives more, an admin has it all, they themselves always can', async (_n, give) => {
    give();
    const { rowGivesMore } = await import('@/lib/auth/row-powers');
    expect(await rowGivesMore(db.client as never, ID(7), null)).toBe(true);
    expect((await connectFor(ID(7), ADMIN)).status).toBe(200);
    expect((await connectFor(ID(7), 'target@example.test')).status).toBe(200);
  });
  it('a club coach cannot for a club manager or a story editor, and can for content that staff have anyway', async () => {
    setting('access_grants', { [ID(7)]: { content: { messages: 3 } } });
    expect((await connectFor(ID(7))).status).toBe(200);
    rowOf('target@example.test')!.is_story_editor = true;
    expect((await connectFor(ID(7))).status).toBe(403);
    rowOf('target@example.test')!.is_story_editor = false;
    setting('club_managers', [ID(7)]);
    expect((await connectFor(ID(7))).status).toBe(403);
  });
  it('a club manager can for a club manager', async () => {
    setting('club_managers', [ID(7), ID(1)]);
    expect((await connectFor(ID(7))).status).toBe(200);
  });
  it.each(['club_managers', 'access_grants'])('%s that cannot be read refuses', async (key) => {
    const people = db.tables.athletes;
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'app_settings' && q.filters.some((f) => f.includes(key)) ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes.push(...people);
    expect((await connectFor(ID(7))).status).toBe(503);
  });
});

describe('a link that was started for somebody else is checked again when it comes back', () => {
  beforeEach(() => { row({ id: ID(7), name: 'Target', email: 'target@example.test' }); });
  const t = () => rowOf('target@example.test')!;
  const NOTHING = { strava_athlete_id: null, strava_auth: null, strava_enabled: false };

  it.each([['a role', { role: 'admin' }], ['an extra role', { extra_roles: ['academy_manager'] }], ['the approver mark', { is_approver: true }], ['the sharing switch', { is_story_editor: true }]])('%s given meanwhile: nothing is stored', async (_n, over) => {
    const { state } = await connectFor(ID(7));
    Object.assign(t(), over);
    const l = await back(state!);
    expect(l.pathname + l.search).toBe('/dashboard/athletes?strava=error&reason=not_allowed');
    expect(t()).toMatchObject(NOTHING);
  });
  it('the one who asked lost the right meanwhile: nothing is stored', async () => {
    t().role = 'coach';
    const { state } = await connectFor(ID(7));
    rowOf(COACH)!.role = 'runner';
    expect((await back(state!)).search).toContain('reason=not_allowed');
    expect(t()).toMatchObject(NOTHING);
  });
  it('the check cannot be read: nothing is stored', async () => {
    const { state } = await connectFor(ID(7));
    const tables = db.tables;
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'athletes' && !!q.columns?.includes('is_approver') ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes.push(...tables.athletes); db.tables.app_settings.push(...tables.app_settings);
    expect((await back(state!)).search).toContain('reason=link_unavailable');
    expect(t()).toMatchObject(NOTHING);
  });
  it('their own link: whatever they were given meanwhile, it connects', async () => {
    const { state } = await connectFor(ID(7), 'target@example.test');
    Object.assign(t(), { role: 'admin', is_approver: true });
    expect((await back(state!)).search).toContain('strava=connected');
    expect(t().strava_athlete_id).toBe(777);
  });
  it('a link that does not say who asked is taken as nobody\'s: only for a row without rights', async () => {
    const { signLinkState, reserveLinkState } = await import('@/lib/strava/link-state');
    const go = async () => { const s = signLinkState(ID(7), undefined, null)!; await reserveLinkState(db.client as never, s, ID(7)); return (await back(s)).search; };
    t().role = 'coach';
    expect(await go()).toContain('reason=not_allowed');
    t().role = 'runner';
    expect(await go()).toContain('strava=connected');
  });
});

describe('a staff role for a row that has a Strava already', () => {
  beforeEach(() => { row({ id: ID(6), name: 'Granter', email: GRANTER, role: 'admin' }); row({ id: ID(7), name: 'Target', email: 'target@example.test' }); });
  const role = async (to: string) => (await (await import('@/app/api/admin/users/route')).PUT(new Request('https://x.test/api/admin/users', { method: 'PUT', headers: { authorization: `Bearer ${tokenOf(GRANTER)}` }, body: JSON.stringify({ email: 'target@example.test', role: to }) }))).json();
  const t = () => rowOf('target@example.test')!;

  it('connected by somebody else, or by nobody knows whom: said, and the role is given all the same', async () => {
    await back((await connectFor(ID(7))).state!);
    expect(await role('coach')).toMatchObject({ success: true, stravaToCheck: true });
    expect(t()).toMatchObject({ role: 'coach', strava_athlete_id: 777 });
    Object.assign(t(), { role: 'runner', strava_auth: 'old' });
    expect(await role('coach')).toMatchObject({ success: true, stravaToCheck: true });
  });
  it('connected by themselves, also after the token was renewed: nothing to say', async () => {
    await back((await connectFor(ID(7), 'target@example.test')).state!);
    const { decrypt } = await import('@/lib/encryption');
    const { getValidStravaToken } = await import('@/lib/strava/enrich');
    await getValidStravaToken(db.client as never, ID(7), { ...(decrypt(t().strava_auth as string) as object), expires_at: 1 } as never);
    expect((decrypt(t().strava_auth as string) as { expires_at: number }).expires_at).toBe(9999999999);
    expect(await role('coach')).not.toHaveProperty('stravaToCheck');
  });
  it('the mark is for one row: the same credential on another row, as after a merge, says nothing about it', async () => {
    await back((await connectFor(ID(7), 'target@example.test')).state!);
    const { stravaToCheck } = await import('@/lib/strava/whose');
    row({ id: ID(8), name: 'Other', email: 'other@example.test', strava_athlete_id: 777, strava_auth: t().strava_auth });
    expect(await stravaToCheck(db.client as never, ID(7))).toBe(false);
    expect(await stravaToCheck(db.client as never, ID(8))).toBe(true);
  });
  it('signing in with the same Strava keeps the mark, and never makes one', async () => {
    const { stravaToCheck } = await import('@/lib/strava/whose');
    await back((await connectFor(ID(7), 'target@example.test')).state!);
    const first = t().strava_auth;
    expect((await loginByStrava()).hash).toContain('access_token');
    expect(t().strava_auth).not.toBe(first);
    expect(await stravaToCheck(db.client as never, ID(7))).toBe(false);
    for (const was of ['unreadable', null]) {
      t().strava_auth = was;
      expect((await loginByStrava()).hash).toContain('access_token');
      expect(await stravaToCheck(db.client as never, ID(7))).toBe(true);
    }
  });
  it('a content level or ordering for others that goes up says it too; down or the same does not', async () => {
    t().strava_athlete_id = 5;
    const access = async (body: object) => (await (await import('@/app/api/admin/access/route')).PUT(new Request('https://x.test/api/admin/access', { method: 'PUT', headers: { authorization: `Bearer ${tokenOf(GRANTER)}` }, body: JSON.stringify({ athleteId: ID(7), ...body }) })))!.json();
    expect(await access({ kind: 'messages', level: 1 })).toMatchObject({ grants: { [ID(7)]: { content: { messages: 1 } } }, stravaToCheck: true });
    expect(await access({ kind: 'messages', level: 3 })).toHaveProperty('stravaToCheck', true);
    for (const level of [3, 1, 0]) expect(await access({ kind: 'messages', level })).not.toHaveProperty('stravaToCheck');
    expect(await access({ podiumForOthers: true })).toMatchObject({ grants: { [ID(7)]: { podium: { forOthers: true } } }, stravaToCheck: true });
    for (const podiumForOthers of [true, false]) expect(await access({ podiumForOthers })).not.toHaveProperty('stravaToCheck');
    expect(t().strava_athlete_id).toBe(5);
    t().strava_athlete_id = null;
    expect(await access({ podiumForOthers: true })).not.toHaveProperty('stravaToCheck');
  });
  it('no Strava, or no new staff role: nothing to say', async () => {
    expect(await role('coach')).not.toHaveProperty('stravaToCheck');
    t().strava_athlete_id = 5;
    expect(await role('coach')).not.toHaveProperty('stravaToCheck');
    expect(await role('runner')).not.toHaveProperty('stravaToCheck');
  });
});

/** What a member's row can hold that gives more than an ordinary member has. */
const MORE: Array<[string, Record<string, unknown>]> = [
  ['an admin', { role: 'admin' }], ['a manager by an extra role', { extra_roles: ['academy_manager'] }], ['an approver by the mark', { is_approver: true }], ['the owner', { email: OWNER }],
];

describe('the other ways to put an identity on somebody else\'s row', () => {
  const watch = async (athleteId: string, as: string) => {
    const { resolveGarminTarget } = await import('@/lib/garmin/store-auth');
    const r = await resolveGarminTarget(send('/api/garmin/ticket-auth', as, {}), db.client as never, { athleteId });
    return 'denied' in r ? r.denied.status : 200;
  };
  const LINK = 'cd'.repeat(16);
  const waiting = (over: Record<string, unknown>) => row({ id: ID(7), name: 'Target Person', email: 'target@example.test', status: 'invited', invite_token: LINK, last_seen_at: null, coach_id: CLUB, ...over });
  const CLUB = '30f056a7-c651-490e-8356-615ea9eff097';
  const connect = async (email: string) => {
    const r = await (await import('@/app/api/athletes/connect/route')).POST(new Request('https://x.test/api/athletes/connect', { method: 'POST', body: JSON.stringify({ inviteToken: LINK, email, name: 'Target Person' }) }) as never);
    return { status: r.status, body: await r.json() };
  };

  it.each(MORE)('Garmin: a club coach does not put a watch account on the row of %s', async (_n, over) => {
    row({ id: ID(7), name: 'Target', email: 'target@example.test', ...over });
    expect(await watch(ID(7), COACH)).toBe(403);
    expect(await watch(ID(7), (over.email as string) ?? 'target@example.test')).toBe(200);
  });

  it('Garmin: as before for an ordinary member; a row that cannot be read is not connected', async () => {
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    expect(await watch(ID(7), COACH)).toBe(200);
    const people = db.tables.athletes;
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'athletes' && !!q.columns?.includes('is_approver') && q.filters.some((f) => f.includes(ID(7))) ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes.push(...people);
    expect(await watch(ID(7), COACH)).toBe(500);
  });

  it('"this sign-in is somebody we have": an approver does not fold a Strava sign-in into a row with more rights', async () => {
    const { mergeAthleteRows } = await import('@/lib/auth/merge-athletes');
    vi.mocked(mergeAthleteRows).mockClear();
    row({ id: ID(8), name: 'Some Body', email: 'strava_777@strava.madregot.local', status: 'invited', approved: false });
    db.tables.signup_requests.push({ id: 'r1', athlete_id: ID(8), email: 'strava_777@strava.madregot.local', status: 'pending' });
    const fold = async (over: Record<string, unknown>) => {
      db.tables.athletes = db.tables.athletes.filter((a) => a.id !== ID(7));
      row({ id: ID(7), name: 'Target', email: 'target@example.test', ...over });
      return (await (await import('@/app/api/admin/registrations/link/route')).POST(send('/api/admin/registrations/link', APPROVING, { id: 'r1', athleteId: ID(7) }))).status;
    };
    for (const over of [{ role: 'admin' }, { extra_roles: ['academy_manager'] }, { email: OWNER }]) expect(await fold(over)).toBe(403);
    expect(mergeAthleteRows).not.toHaveBeenCalled();
    await fold({});
    await fold({ role: 'coach' });
    expect(mergeAthleteRows).toHaveBeenCalledTimes(2);
  });

  it.each(MORE)('Apple: an approved request carries its Apple account onto no row of %s', async (_n, over) => {
    const { carryAppleSubToAthlete } = await import('@/lib/auth/apple-signup');
    const t = row({ id: ID(7), name: 'Target', email: 'target@example.test', apple_sub: null, ...over });
    db.tables.signup_requests.push({ id: 'r1', apple_sub: 'someone', email: t.email });
    expect(await carryAppleSubToAthlete(db.client as never, 'r1', ID(7))).toBe('not-allowed');
    expect(rowOf(t.email as string)!.apple_sub).toBeNull();
  });

  it('Apple: an ordinary member, from a request whose address was proven', async () => {
    const { carryAppleSubToAthlete } = await import('@/lib/auth/apple-signup');
    const { hashOfEmail } = await import('@/lib/join-flow/tokens');
    row({ id: ID(7), name: 'Target', email: 'dana@example.test', apple_sub: null });
    db.tables.signup_requests.push({ id: 'r1', apple_sub: 'someone', email: 'dana@example.test', intake: { joiner: { birthDate: null, guardianPhone: null, proven: hashOfEmail('dana@example.test') } } });
    expect(await carryAppleSubToAthlete(db.client as never, 'r1', ID(7))).toBe('linked');
  });

  it.each(MORE)('a join link that is out: no Strava and no other address on the row of %s', async (_n, over) => {
    const t = waiting(over);
    const l = await joinByStrava(`/join/${LINK}`);
    expect(l.pathname + l.search).toBe(`/join/${LINK}?strava=code`);
    expect(sessions).toEqual([]);
    const locked = await connect('mine@example.test');
    expect(locked).toMatchObject({ status: 409, body: { error: 'email-locked' } });
    // They never entered the app, so it does not say they did.
    expect(locked.body.message).not.toContain('נכנסו');
    expect(rowOf(t.email as string)).toMatchObject({ strava_athlete_id: null, status: 'invited' });
    // The rest of the form still goes through, with their own address or none.
    expect((await connect(String(t.email).toUpperCase())).status).toBe(200);
  });

  it('the academy form by the card\'s link: no other address on a waiting row with a staff role', async () => {
    const CARD = 'ef'.repeat(16);
    waiting({ approved: false, onboarding_status: 'academy_pending', role: 'academy_user', extra_roles: ['academy_manager'] });
    db.tables.academy_candidates.push({ id: 'card', name: 'Target Person', email: 'target@example.test', source: 'existing', invite_token: CARD, invited_at: new Date().toISOString(), athlete_id: ID(7), archived_at: null, accepted_at: null, intake: null });
    const form = async (email: string, ip: string) => (await (await import('@/app/api/academy/register/route')).POST(new Request('https://x.test/api/academy/register', {
      method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify({ name: 'Target Person', email, phone: '0500000000', inviteToken: CARD }),
    }))).status;
    expect(await form('mine@example.test', '10.9.0.1')).toBe(409);
    expect(rowOf('target@example.test')).toBeTruthy();
    expect(await form('target@example.test', '10.9.0.2')).toBe(200);
    rowOf('target@example.test')!.extra_roles = null;
    expect(await form('mine@example.test', '10.9.0.3')).toBe(200);
    expect(rowOf('mine@example.test')!.id).toBe(ID(7));
  });
});

describe('an admin who views the app as somebody starts no Strava link in their name', () => {
  const ADMIN = 'admin@club.example';
  const LINKS: Array<[string, (id: string) => string, () => Promise<{ GET: (r: Request) => Promise<Response> }>]> = [
    ['the site', (id: string) => `/api/strava?athleteId=${id}`, () => import('@/app/api/strava/route')],
    ['the app', () => '/api/me/data-sources/strava', () => import('@/app/api/me/data-sources/strava/route')],
  ];
  beforeEach(() => { row({ id: ID(4), name: 'Admin', email: ADMIN, role: 'admin' }); });

  it.each(LINKS)('%s: refused before a link is signed, for the owner, an approver and an ordinary member', async (_n, path, route) => {
    row({ id: ID(6), name: 'Owner', email: OWNER });
    row({ id: ID(7), name: 'Approver', email: APPROVER });
    row({ id: ID(8), name: 'Runner', email: 'dana@example.test' });
    for (const id of [ID(6), ID(7), ID(8)]) {
      const r = await (await route()).GET(send(path(id), ADMIN, undefined, { 'x-view-as': id }));
      expect(r.status).toBe(403);
      const body = await r.json();
      expect(body).toMatchObject({ code: 'view_as_read_only' });
      expect(body).not.toHaveProperty('authUrl');
    }
    // As the owner, for a third person too.
    if (path(ID(8)).includes(ID(8))) expect((await (await route()).GET(send(path(ID(8)), ADMIN, undefined, { 'x-view-as': ID(6) }))).status).toBe(403);
    expect(db.tables.app_settings).toHaveLength(0);
  });

  it.each(LINKS)('%s: somebody who is not an admin sends that header in vain, and their own link works', async (_n, path, route) => {
    row({ id: ID(6), name: 'Owner', email: OWNER });
    const r = await (await route()).GET(send(path(ID(1)), COACH, undefined, { 'x-view-as': ID(6) }));
    expect(r.status).toBe(200);
    expect(db.tables.app_settings.some((x) => String(x.value).includes(ID(6)))).toBe(false);
  });
});

describe('"I am a member already": the mail that joins a Strava sign-in to a row', () => {
  const SHELL = 'strava_777@strava.madregot.local';
  beforeEach(() => { row({ id: ID(8), name: 'Some Body', email: SHELL, status: 'invited', approved: false }); });
  const claim = async (email: string) => {
    const from = db.log.length;
    const r = await (await import('@/app/api/auth/claim-member/route')).POST(send('/api/auth/claim-member', SHELL, { email }));
    const before = db.log.slice(from).map((q) => `${q.op} ${q.table}`);
    const mailedBefore = mails.length;
    for (const fn of later.splice(0)) await fn();
    return { status: r.status, body: await r.json(), before, mailedBefore };
  };
  const confirm = async (token: string) => (await (await import('@/app/api/auth/claim-member/confirm/route')).POST(new Request('https://x.test/c', { method: 'POST', body: JSON.stringify({ token }) }))).status;

  it.each(MORE)('sends nothing to the address of %s, and answers as for anybody', async (_n, over) => {
    const t = row({ id: ID(7), name: 'Target', email: 'target@example.test', ...over });
    const nobody = await claim('nobody@example.test');
    expect(await claim(t.email.toLowerCase().trim())).toEqual(nobody);
    expect(nobody).toMatchObject({ status: 200, body: { ok: true } });
    expect(mails).toEqual([]);
  });

  it('an ordinary member: mailed as before, once the answer is out, and the link works once', async () => {
    const { mergeAthleteRows } = await import('@/lib/auth/merge-athletes');
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    const nobody = await claim('nobody@example.test');
    // The same queries before the answer and no mail before it: the time says nothing either.
    expect(await claim('dana@example.test')).toEqual(nobody);
    expect(nobody.mailedBefore).toBe(0);
    expect(mails.map((m) => m.email)).toEqual(['dana@example.test']);
    vi.mocked(mergeAthleteRows).mockClear().mockResolvedValueOnce({ merged: true } as never);
    expect(await confirm(mails[0].token)).toBe(200);
    expect(await confirm(mails[0].token)).toBe(410);
    expect(mergeAthleteRows).toHaveBeenCalledTimes(1);
  });

  it('the hourly limit counts such an address like a member\'s, and what it stored opens nothing', async () => {
    row({ id: ID(7), name: 'Owner', email: OWNER });
    for (let i = 0; i < 5; i++) expect((await claim(OWNER)).status).toBe(200);
    expect((await claim(OWNER)).status).toBe(429);
    for (const c of db.tables.athlete_claims) expect(await confirm(String(c.token))).toBe(410);
  });

  it('every try counts, also for an address nobody has, and no such address is kept', async () => {
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    for (let i = 0; i < 5; i++) expect((await claim(`nobody${i}@example.test`)).status).toBe(200);
    const last = await claim('dana@example.test');
    expect(last).toMatchObject({ status: 429, body: { error: 'too-many', code: 'rate_limited' } });
    expect(await claim('nobody9@example.test')).toEqual(last);
    expect(mails).toEqual([]);
    expect(JSON.stringify(db.tables)).not.toContain('nobody');
    // An hour later all five are there again: refused tries were not counted.
    for (const c of db.tables.athlete_claims) c.created_at = new Date(Date.now() - 3601_000).toISOString();
    for (let i = 0; i < 5; i++) expect((await claim('dana@example.test')).status).toBe(200);
    expect(mails).toHaveLength(5);
  });

  it('many at once: never more than five go through', async () => {
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    const all = await Promise.all(Array.from({ length: 12 }, () => claim('dana@example.test')));
    expect(all.filter((r) => r.status === 200).length).toBeLessThanOrEqual(5);
    expect(mails.length).toBeLessThanOrEqual(5);
  });

  it('rights given after the mail went out: the link joins nothing', async () => {
    const { mergeAthleteRows } = await import('@/lib/auth/merge-athletes');
    vi.mocked(mergeAthleteRows).mockClear();
    const t = row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    await claim('dana@example.test');
    t.extra_roles = ['academy_manager'];
    expect(await confirm(mails[0].token)).toBe(410);
    expect(mergeAthleteRows).not.toHaveBeenCalled();
  });

  it('rights that cannot be read: no mail, no join; the claims table missing is said to everybody', async () => {
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    const people = db.tables.athletes;
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'athletes' && !!q.columns?.includes('is_approver') && q.filters.some((f) => f.includes(ID(7))) ? { code: '57014', message: 'timeout' } : null) });
    db.tables.athletes.push(...people);
    expect(await claim('dana@example.test')).toMatchObject({ status: 200, body: { ok: true } });
    expect(mails).toEqual([]);
    db = createMemoryDb({ schema: Object.fromEntries(Object.entries(SCHEMA).filter(([t]) => t !== 'athlete_claims')) });
    db.tables.athletes.push(...people);
    for (const e of ['dana@example.test', 'nobody@example.test']) expect(await claim(e)).toMatchObject({ status: 503, body: { error: 'claim-unavailable' } });
  });
});

describe('a phone is registered for its own person only', () => {
  /** Whose row the phone ended up on, or the refusal. (The clean-up of old phones after it: pushSubscribeReap.) */
  const register = async (athleteId: string, as: string) => {
    db.tables.push_subscriptions.length = 0;
    const r = await (await import('@/app/api/push/subscribe/route')).POST(send('/api/push/subscribe', as, { athleteId, subscription: { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } } }));
    return db.tables.push_subscriptions[0]?.athlete_id ?? r.status;
  };

  it('not for somebody else, whoever asks: a coach, an approver, the owner', async () => {
    row({ id: ID(6), name: 'Owner', email: OWNER });
    row({ id: ID(7), name: 'Runner', email: 'dana@example.test' });
    for (const as of [COACH, APPROVING, OWNER, 'dana@example.test']) expect(await register(as === COACH ? ID(7) : ID(1), as)).toBe(403);
  });

  it('for themselves as before, also while they wait for approval', async () => {
    row({ id: ID(7), name: 'Waiting', email: 'dana@example.test', status: 'invited', approved: false });
    expect(await register(ID(1), COACH)).toBe(ID(1));
    expect(await register(ID(7), 'dana@example.test')).toBe(ID(7));
  });
});
