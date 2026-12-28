// Only staff bring a removed member back. Removal keeps `approved` and `invite_token`, so the old join
// link (and three more self-service doors) used to make the row active again. Real routes on an
// in-memory DB; mail, Strava and Garmin are stubs. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import he from '../../messages/he.json';

const ME = '11111111-1111-4111-8111-111111111111';
const SHELL = '22222222-2222-4222-8222-222222222222';
const COACH = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'ab12cd34'.repeat(4);
const FORM = 'c'.repeat(32);
const S = 777;
const SHELL_EMAIL = `strava_${S}@strava.madregot.local`;
const NOT_ACTIVE = { error: 'Account is not active', code: 'account_not_active' };
const GROUP = 'group-1';

let db = createMemoryDb({ schema: {} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let sessionEmail = 'dana@example.test';
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => db.client.from(t), auth: { getUser: async () => ({ data: { user: { email: sessionEmail } }, error: null }) } }),
}));

let caller: Record<string, unknown>;
const staff = { email: 'coach@example.test', athleteId: COACH, isSuperUser: true, canApprove: true, isStaff: true, role: 'admin', roles: ['admin'], isCoreRunner: false };
const self = { email: 'dana@example.test', athleteId: ME, isSuperUser: false, canApprove: false, isStaff: false, role: 'runner', isCoreRunner: false };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireStaffCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: caller }) }));

const out: string[] = []; // every mail, push and follow sync
vi.mock('@/lib/email', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return Object.fromEntries(Object.keys(real).map((k) => [k, k.startsWith('notify') ? async (m: { candidateId?: string }) => {
    out.push(k);
    // The send log the form's "already told" check reads.
    if (k === 'notifyAcademyFormReceived') db.tables.email_log.push({ id: `m${out.length}`, template: 'academy_form_received', candidate_id: m.candidateId, status: 'sent', created_at: new Date().toISOString() });
    return { ok: true };
  } : real[k]]));
});
vi.mock('@/lib/push', () => ({ iphoneSignIns: async () => [], notifyAthlete: async () => { out.push('push'); } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => { out.push('staff-push'); }, academyManagerIds: async () => [] }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => { out.push('follows'); } }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false, testOnlyGroupIds: async () => new Set() }));
vi.mock('@/lib/onboarding/events', async (orig) => ({ ...(await orig<object>()), recordOnbEvent: async () => undefined }));
vi.mock('@/lib/maintenance-release', () => ({ releaseFromMaintenance: async () => ({ released: false, on: false }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ allow: [] }), clearMaintenanceCache: () => undefined }));
vi.mock('@/lib/watch/reconnect', () => ({ sendWaitingAfterReconnect: async () => 0, withinMs: async () => 0 }));
const garmin = vi.fn(async () => ({ tokens: { t: 1 } }));
vi.mock('@/lib/garmin/auth-mfa', () => ({ garminLogin: () => garmin(), garminResumeMfa: vi.fn(), garminVerifyMfa: vi.fn(), GARMIN_RATE_LIMITED_ERROR: 'x' }));
const sessions: string[] = [];
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async (_a: unknown, _e: string, meta: { athlete_id: string }) => {
    sessions.push(meta.athlete_id);
    return { session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null };
  },
}));
const merges: Array<{ realId: string }> = [];
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: async (_a: unknown, x: { realId: string }) => { merges.push(x); return { merged: true }; } }));
vi.mock('@/lib/signup-queue', () => ({ queuePendingStravaSignup: async () => undefined }));
vi.mock('@/lib/academy/registration', () => ({ mayRegister: async () => true }));
vi.mock('@/lib/academy/link-server', () => ({ likelyClubMember: async () => null }));
vi.mock('@/lib/academy/membership-server', () => ({ applyAcademyMembership: async () => undefined }));
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: () => true, canAdmitToAcademy: () => true, setPairCoaches: async () => ({ ok: true }) }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => undefined }));

const ATHLETE = ['id', 'coach_id', 'name', 'email', 'phone', 'role', 'extra_roles', 'status', 'approved', 'approved_at', 'approved_by', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth',
  'garmin_authed_at', 'garmin_auth_failed_at', 'strava_enabled', 'data_source', 'avatar_url', 'invite_token', 'onboarding_status', 'strava_connected_at', 'group_id', 'week_start_day', 'is_academy',
  'academy_intake', 'academy_coach_id', 'first_seen_at', 'last_seen_at', 'is_super_user', 'onboarding_tour_seen_at', 'onboarding_completed_at', 'phone_app_opened_at', 'removed_at'];
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
const is = (over: object) => Object.assign(me(), over);
const card = (over: object = {}) => db.tables.academy_candidates.push({ id: 'card-1', name: 'Dana Back', email: 'dana@example.test', athlete_id: ME, invite_token: FORM, invited_at: new Date().toISOString(), source: 'form', intake: null, accepted_at: null, archived_at: null, ...over });
const request = (over: object = {}) => db.tables.signup_requests.push({ id: 'req-1', email: 'dana@example.test', status: 'pending', athlete_id: null, group_id: GROUP, full_name: null, notify_email: null, invite_token: null, created_at: '2026-12-01', ...over });

/** The removal lands after the route's read and before its write. */
function removedDuringTheWrite() {
  const from = db.client.from.bind(db.client);
  (db.client as { from: unknown }).from = (t: string) => {
    const q = from(t); const up = q.update.bind(q);
    q.update = (p: unknown) => { if (t === 'athletes') is({ status: 'removed', garmin_auth: null, strava_auth: null }); return up(p); };
    return q;
  };
}

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      athletes: ATHLETE, coaches: ['id', 'email', 'name'], app_settings: ['key', 'value', 'updated_at'], groups: ['id', 'name', 'coach_id', 'pace_profile'], email_log: ['id', 'template', 'athlete_id', 'candidate_id', 'status', 'error_code', 'created_at', 'recipients', 'signup_request_id'],
      push_subscriptions: ['athlete_id', 'created_at', 'user_agent'], onboarding_events: ['id', 'step', 'athlete_id', 'signup_request_id', 'device', 'meta', 'created_at'],
      signup_requests: ['id', 'athlete_id', 'full_name', 'email', 'status', 'group_id', 'notify_email', 'invite_token', 'approved_at', 'approved_by', 'status_grant_used_at', 'created_at', 'phone'],
      login_handoffs: ['challenge', 'auth_email', 'expires_at'], athlete_claims: ['id', 'token', 'shell_athlete_id', 'target_athlete_id', 'sent_to', 'created_at', 'claimed_at', 'expires_at'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'athlete_id', 'invite_token', 'invited_at', 'source', 'intake', 'accepted_at', 'archived_at', 'updated_at', 'form_at', 'form_mail_claimed_at', 'stage'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    },
    unique: { athletes: [['strava_athlete_id'], ['email']], app_settings: [['key']] },
    defaults: { athletes: () => ({ id: uid() }) },
  });
  out.length = 0; sessions.length = 0; merges.length = 0; garmin.mockClear();
  caller = self; sessionEmail = 'dana@example.test';
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'c', STRAVA_CLIENT_SECRET: 's', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, athlete: { id: S, firstname: 'Dana', lastname: 'Back' } })));
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID, pace_profile: null });
  // What softRemove leaves behind.
  db.tables.athletes.push({
    id: ME, coach_id: COACH_ID, name: 'Dana Back', email: 'dana@example.test', role: 'runner', status: 'removed', approved: true, created_at: '2026-01-01T00:00:00Z', invite_token: TOKEN, group_id: null,
    strava_athlete_id: null, strava_auth: null, garmin_auth: null, strava_enabled: false, avatar_url: null, onboarding_status: 'complete', is_academy: false, first_seen_at: null, last_seen_at: null,
  });
});

const req = (path: string, body: unknown, bearer = true) => new Request(`https://www.madregot.app${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': uid(), ...(bearer ? { authorization: 'Bearer jwt' } : {}) }, body: JSON.stringify(body),
});
const answer = async (r: Response) => ({ status: r.status, body: await r.json() });
const connect = async (body: object, bearer = true) => answer(await (await import('@/app/api/athletes/connect/route')).POST(req('/api/athletes/connect', body, bearer) as never) as Response);
const regroup = async (body: object) => answer(await (await import('@/app/api/athletes/update-group/route')).POST(req('/api/athletes/update-group', body) as never) as Response);
const garminLogin = async (body: object, bearer = true) => answer(await (await import('@/app/api/garmin/authenticate/route')).POST(req('/api/garmin/authenticate', { email: 'g@example.test', password: 'p', ...body }, bearer) as never) as Response);
const resolveRole = async (body: object = {}) => answer(await (await import('@/app/api/auth/resolve-role/route')).POST(req('/api/auth/resolve-role', body) as never) as Response);
const strava = async (state: string) => {
  const { GET } = await import('@/app/api/strava/callback/route');
  const l = new URL((await GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=${encodeURIComponent(state)}`))).headers.get('location')!);
  return l.pathname + l.search;
};
const byLink = { inviteToken: TOKEN, name: 'Dana', email: 'other@example.test', groupId: GROUP };
const bySession = { name: 'Dana', email: 'dana@example.test', groupId: GROUP };

describe('a removed member cannot bring themselves back', () => {
  /** Nothing written on any table, nothing mailed or pushed, nobody signed in. */
  const untouched = async (run: () => Promise<unknown>) => {
    const before = JSON.stringify(db.tables);
    const r = await run();
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(out).toEqual([]);
    expect(sessions).toEqual([]);
    return r;
  };

  it.each([['approved', true], ['legacy, approved null', null], ['never approved', false]])('join link (%s): refused', async (_n, approved) => {
    is({ approved });
    expect(await untouched(() => connect(byLink, false))).toEqual({ status: 403, body: NOT_ACTIVE });
  });
  it('signed in, no link: refused', async () => {
    expect(await untouched(() => connect(bySession))).toEqual({ status: 403, body: NOT_ACTIVE });
  });
  it('somebody else naming the address learns nothing: the same 403 as an unknown one', async () => {
    caller = { ...self, email: 'x@example.test', athleteId: null };
    expect(await untouched(() => connect(bySession))).toEqual({ status: 403, body: { error: 'forbidden' } });
  });
  it('the sign-up pack step: refused', async () => {
    expect(await untouched(() => regroup({ email: 'dana@example.test', groupId: GROUP }))).toEqual({ status: 403, body: NOT_ACTIVE });
  });
  it.each([['join link', { inviteToken: TOKEN }, false], ['session', {}, true], ['sign-up address', { signupEmail: 'dana@example.test' }, true]])('Garmin by %s: refused before Garmin is called', async (_n, body, bearer) => {
    expect(await untouched(() => garminLogin(body, bearer))).toEqual({ status: 403, body: NOT_ACTIVE });
    expect(garmin).not.toHaveBeenCalled();
  });
  it('Strava step of the join link: a dead link', async () => {
    expect(await untouched(() => strava(`join:${TOKEN}`))).toBe(`/join/${TOKEN}?strava=invalid`);
    expect(merges).toEqual([]);
  });
  it('Strava sign-in: refused, the row is not touched', async () => {
    is({ strava_athlete_id: S });
    expect(await untouched(() => strava('login'))).toBe('/?strava=error&reason=account_inactive');
    expect(merges).toEqual([]);
  });
  it('connecting Strava from an open session: no credential stored', async () => {
    const { signLinkState, reserveLinkState } = await import('@/lib/strava/link-state');
    const st = signLinkState(ME)!; await reserveLinkState(db.client as never, st, ME);
    expect(await strava(st)).toContain('strava=error');
    expect(me()).toMatchObject({ status: 'removed', strava_auth: null, strava_athlete_id: null });
  });
  it('sign-in resolve: says removed, not even a photo is written', async () => {
    expect(await untouched(() => resolveRole({ avatarUrl: 'https://pic' }))).toMatchObject({ status: 200, body: { removed: true } });
  });
  it('the join screen sees a link that no longer works; the phone link is not mailed', async () => {
    const groups = await import('@/app/api/join/groups/route');
    const { NextRequest } = await import('next/server');
    expect(await (await groups.GET(new NextRequest(`https://x/api/join/groups?token=${TOKEN}`))).json()).toEqual({ groups: [] });
    const phone = await import('@/app/api/join/phone-link/route');
    expect(await untouched(async () => answer(await phone.POST(req('/api/join/phone-link', { token: TOKEN }))))).toEqual({ status: 404, body: { error: 'unknown' } });
  });
  it('claiming the removed row from a new Strava sign-in: same answer, no mail; an older mail is dead', async () => {
    db.tables.athletes.push({ ...me(), id: SHELL, email: SHELL_EMAIL, status: 'invited', approved: false, strava_athlete_id: S, strava_auth: 'enc', invite_token: null });
    caller = { ...self, email: SHELL_EMAIL, athleteId: SHELL };
    const claim = await import('@/app/api/auth/claim-member/route');
    const people = JSON.stringify(db.tables.athletes);
    expect(await answer(await claim.POST(req('/x', { email: 'dana@example.test' })))).toEqual({ status: 200, body: { ok: true } });
    expect(JSON.stringify(db.tables.athletes)).toBe(people);
    expect(out).toEqual([]);
    // The one thing written is that they asked: it names nobody and opens nothing.
    expect(db.tables.athlete_claims).toHaveLength(1);
    expect(db.tables.athlete_claims[0]).toMatchObject({ shell_athlete_id: SHELL, target_athlete_id: SHELL, sent_to: '' });
    const t = 'a'.repeat(64);
    db.tables.athlete_claims.push({ id: 'c1', token: t, shell_athlete_id: SHELL, target_athlete_id: ME, sent_to: 'dana@example.test', claimed_at: null, expires_at: '2999-01-01T00:00:00Z' });
    const confirm = await import('@/app/api/auth/claim-member/confirm/route');
    expect((await confirm.POST(req('/x', { token: t }))).status).toBe(410);
    expect(merges).toEqual([]);
  });
  it('the words shown on the join pages exist', () => {
    expect(he.blocked.revokedBody).toContain('הגישה אליו לא פעילה');
  });
});

describe('removed between the read and the write: the removal stands', () => {
  beforeEach(() => { is({ status: 'invited' }); removedDuringTheWrite(); });
  const stays = () => { expect(me()).toMatchObject({ status: 'removed', garmin_auth: null, strava_auth: null, name: 'Dana Back' }); expect(out).toEqual([]); };

  it('join link', async () => { expect(await connect(byLink, false)).toEqual({ status: 403, body: NOT_ACTIVE }); stays(); });
  it('signed in, no link', async () => { expect(await connect(bySession)).toEqual({ status: 403, body: NOT_ACTIVE }); stays(); });
  it('pack step', async () => { expect(await regroup({ email: 'dana@example.test', groupId: GROUP })).toEqual({ status: 403, body: NOT_ACTIVE }); stays(); });
  it('Garmin', async () => { expect(await garminLogin({ inviteToken: TOKEN }, false)).toEqual({ status: 403, body: NOT_ACTIVE }); stays(); });
  it('Strava step', async () => { expect(await strava(`join:${TOKEN}`)).toBe(`/join/${TOKEN}?strava=invalid`); stays(); expect(sessions).toEqual([]); });
  it('Strava sign-in', async () => { is({ strava_athlete_id: S }); await strava('login'); stays(); });
  it('sign-in resolve', async () => { is({ status: 'disconnected' }); expect((await resolveRole()).body).toMatchObject({ removed: true }); stays(); });
  it('email code / Apple / approval poll', async () => {
    const { mintMemberSession } = await import('@/lib/auth/member-session');
    await mintMemberSession(db.client as never, { id: ME, email: 'dana@example.test', name: 'Dana Back', status: 'invited' }, { way: 'email_code' });
    stays();
  });
});

describe('everybody else is as before', () => {
  it.each([
    ['invited', true, 'active'], ['active', true, 'active'], ['invited', null, 'active'], [null, null, 'active'], ['invited', false, 'invited'],
  ])('status %s, approved %s, by link and by session → %s', async (status, approved, after) => {
    for (const go of [() => connect({ ...byLink, email: undefined }, false), () => connect(bySession), () => regroup({ email: 'dana@example.test' })]) {
      is({ status, approved });
      expect((await go()).status).toBe(200);
      expect(me().status).toBe(after);
    }
  });
  // Their link is spent (lib/auth/invite-token): it opens nothing, and their own session lets them back in.
  it('disconnected: not by the link, but by their own session', async () => {
    is({ status: 'disconnected', approved: true });
    expect((await connect({ ...byLink, email: undefined }, false)).body).toEqual({ success: true, alreadyJoined: true });
    expect((await garminLogin({ inviteToken: TOKEN }, false)).status).toBe(409);
    expect(await strava(`join:${TOKEN}`)).toBe(`/join/${TOKEN}?strava=code`);
    expect(me()).toMatchObject({ status: 'disconnected', garmin_auth: null });
    for (const go of [() => connect(bySession), () => regroup({ email: 'dana@example.test' })]) {
      is({ status: 'disconnected' });
      expect((await go()).status).toBe(200);
      expect(me().status).toBe('active');
    }
  });
  it.each(['invited', null])('Garmin and Strava by link, status %s', async (status) => {
    is({ status });
    expect((await garminLogin({ inviteToken: TOKEN }, false)).status).toBe(200);
    expect(me().garmin_auth).toBeTruthy();
    expect(await strava(`join:${TOKEN}`)).toMatch(/^\/auth\/resolve/);
    expect(me()).toMatchObject({ status: 'active', strava_athlete_id: S });
  });
  it('sign-in reactivates a disconnected member', async () => {
    is({ status: 'disconnected' });
    expect((await resolveRole()).body.role).toBe('runner');
    expect(me().status).toBe('active');
  });
});

describe('staff bring them back', () => {
  beforeEach(() => { caller = staff; });
  const linkWorks = async (token: string) => {
    const joined = await connect({ inviteToken: token, name: 'Dana Back' }, false);
    expect(joined.status).toBe(200);
    expect(me()).toMatchObject({ status: 'active', approved: true });
  };
  const approveRequest = async () => answer(await (await import('@/app/api/admin/registrations/approve/route')).POST(req('/x', { id: 'req-1', groupId: GROUP })));
  const accept = async (opts?: object) => answer(await (await import('@/lib/academy/admit-server')).acceptAction('card-1', staff as never, { coachIds: [COACH] }, opts));
  const coachRow = () => db.tables.athletes.push({ ...me(), id: COACH, email: 'coach@example.test', name: 'Coach', role: 'academy_coach', status: 'active', approved: true, invite_token: null });

  it('restore', async () => {
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    expect((await POST(req('/x', { athleteId: ME, action: 'restore' }))).status).toBe(200);
    expect(me().status).toBe('active');
  });
  // `active` belongs to whoever was approved. Everybody else goes back to waiting; nobody approved, or not known, or on the staff, does.
  it.each<[string, object, string]>([
    ['never let in', { approved: false }, 'invited'], ['approved', { approved: true }, 'active'], ['not known', { approved: null }, 'active'],
    ['a coach', { approved: false, role: 'coach' }, 'active'], ['an extra staff role', { approved: false, extra_roles: ['academy_manager'] }, 'active'],
    ['a super user', { approved: false, is_super_user: true }, 'active'],
  ])('restore, %s', async (_n, over, status) => {
    is({ ...over, removed_at: '2026-12-01T10:00:00Z' });
    const approved = me().approved;
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    expect(await answer(await POST(req('/x', { athleteId: ME, action: 'restore' })))).toMatchObject({ status: 200, body: { ok: true, removed: false, waiting: status === 'invited' } });
    expect(me()).toMatchObject({ status, approved, removed_at: null });
  });
  it('restored to waiting, the approval then lets them in; approved while the restore ran, they stay in', async () => {
    is({ approved: false, group_id: GROUP });
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    const { POST: approve } = await import('@/app/api/admin/approve/route');
    await POST(req('/x', { athleteId: ME, action: 'restore' }));
    expect((await approve(req('/x', { athleteId: ME }) as never)).status).toBe(200);
    expect(me()).toMatchObject({ status: 'active', approved: true });

    is({ approved: false, status: 'removed' });
    const from = db.client.from.bind(db.client);
    const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t as never) as { update: (v: { status?: string }) => unknown };
      const update = q.update.bind(q);
      q.update = (v) => { if (t === 'athletes' && v.status === 'invited') is({ approved: true, status: 'active' }); return update(v); };
      return q;
    }) as never);
    const raced = await answer(await POST(req('/x', { athleteId: ME, action: 'restore' })));
    spy.mockRestore();
    expect(raced.body, 'approved meanwhile: not waiting').toMatchObject({ ok: true, waiting: false });
    expect(me()).toMatchObject({ status: 'active', approved: true });
  });
  it('approving a new request: the mailed link lets them in', async () => {
    request();
    const r = await approveRequest();
    expect(r.body).toMatchObject({ ok: true, activated: false, emailed: true });
    expect(me()).toMatchObject({ status: 'invited', approved: true, group_id: GROUP });
    await linkWorks(r.body.inviteToken);
  });
  it('approving a request never reopens a deleted account', async () => {
    is({ email: `deleted+${ME}@invalid` }); request({ athlete_id: ME });
    await approveRequest();
    expect(me().status).toBe('removed');
  });
  it('member approve: a row waiting for approval goes active', async () => {
    is({ approved: false, group_id: GROUP });
    const { POST } = await import('@/app/api/admin/approve/route');
    expect((await POST(req('/x', { athleteId: ME }) as never)).status).toBe(200);
    expect(me()).toMatchObject({ status: 'active', approved: true });
  });
  it('member approve of an already approved row with an open request: the link works', async () => {
    request();
    const { POST } = await import('@/app/api/admin/approve/route');
    await POST(req('/x', { athleteId: ME }) as never);
    expect(out).toContain('notifyRegistrationApproved');
    await linkWorks(TOKEN);
  });
  it('sending the join link again: the link works', async () => {
    request({ status: 'approved', athlete_id: ME, invite_token: TOKEN });
    const { resendJoinLink } = await import('@/lib/admin/join-link-resend');
    expect(await resendJoinLink(db.client as never, 'req-1', true)).toMatchObject({ approved: true, emailed: true });
    await linkWorks(TOKEN);
  });
  it('the joiners list does not hold a removed person', async () => {
    const { loadOnboardingJourney } = await import('@/lib/onboarding/journey-load');
    const listed = async () => (await loadOnboardingJourney(db.client as never)).journey.club.people.map((p) => p.athleteId);
    is({ created_at: new Date().toISOString(), status: 'invited' });
    expect(await listed()).toEqual([ME]);
    is({ status: 'removed' });
    expect(await listed()).toEqual([]);
  });
  it('a reminder from the joiners list never brings them back, and mails nobody', async () => {
    request({ status: 'approved', athlete_id: ME, invite_token: TOKEN });
    const { resendJoinLink } = await import('@/lib/admin/join-link-resend');
    const before = JSON.stringify(db.tables);
    expect(await resendJoinLink(db.client as never, 'req-1', true, { reopen: false })).toEqual({ found: true, approved: false });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(out).toEqual([]);
  });
  it.each([['a real address', {}, 1], ['Strava only, no address left', { email: SHELL_EMAIL }, 0]])('approved again after having signed in once (%s): active, told once', async (_n, over, mails) => {
    is({ first_seen_at: '2026-02-01T00:00:00Z', ...over }); request({ athlete_id: ME });
    const { POST } = await import('@/app/api/admin/approve/route');
    for (let i = 0; i < 2; i++) await POST(req('/x', { athleteId: ME }) as never);
    expect(me().status).toBe('active');
    expect(out.filter((m) => m === 'notifyUserApproved')).toHaveLength(mails);
    expect(out.filter((m) => m === 'push')).toHaveLength(1);
    expect(out).not.toContain('notifyRegistrationApproved');
  });
  it('a fresh invite to a removed address: a stable answer, nothing written', async () => {
    const { POST } = await import('@/app/api/athletes/route');
    const before = JSON.stringify(db.tables);
    expect(await answer(await POST(req('/api/athletes', { name: 'Dana', email: ' Dana@example.test', sendEmail: true })))).toEqual({ status: 409, body: { error: he.entryQueue.removeDone, code: 'removed_use_restore' } });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(out).toEqual([]);
  });
  it('sending the academy install mail again: the link works', async () => {
    card({ accepted_at: '2026-12-01T00:00:00Z' });
    const { resendInviteMail } = await import('@/lib/academy/invite-email');
    expect((await resendInviteMail(db.client as never, staff as never, 'card-1', 'install' as never)).body).toMatchObject({ emailed: true });
    await linkWorks(TOKEN);
  });
  it('a restore by a link takes the leaving date off: the club\'s numbers count by it', async () => {
    is({ removed_at: '2026-12-01T10:00:00Z' }); card({ accepted_at: '2026-12-01T00:00:00Z' });
    const { resendInviteMail } = await import('@/lib/academy/invite-email');
    await resendInviteMail(db.client as never, staff as never, 'card-1', 'install' as never);
    expect(me()).toMatchObject({ status: 'invited', removed_at: null });
  });
  it.each([['approved before', true], ['never approved', false]])('academy accept (%s): refused with the reason until they are restored, then it works', async (_n, approved) => {
    is({ approved }); coachRow(); card();
    const before = JSON.stringify(db.tables);
    expect(await accept()).toMatchObject({ status: 422, body: { code: 'removed' } });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(out).toEqual([]);
    const { POST } = await import('@/app/api/admin/entry-queue/remove/route');
    expect((await POST(req('/x', { athleteId: ME, action: 'restore' }))).status).toBe(200);
    expect((await accept()).status).toBe(200);
    expect(me()).toMatchObject({ status: 'active', approved: true, is_academy: true });
  });
  it('the same accept run by the trainee\'s own form is refused', async () => {
    coachRow(); card();
    expect(await accept({ selfService: true })).toEqual({ status: 403, body: NOT_ACTIVE });
    expect(me().status).toBe('removed');
    expect(db.tables.academy_candidates[0].accepted_at).toBeNull();
  });
});

describe('a removed person fills in the academy form again: it reaches staff, nobody is let in', () => {
  const imported = { source: 'existing', intake: { _import: { invitedBy: { athleteId: COACH, email: 'coach@example.test' } } } };
  const submit = async () => answer(await (await import('@/app/api/academy/register/route')).POST(req('/x', { name: 'Dana Back', email: 'dana@example.test', inviteToken: FORM, intake: { goal: 'x' } }, false)));
  beforeEach(() => { db.tables.athletes.push({ ...me(), id: COACH, email: 'coach@example.test', name: 'Coach', role: 'academy_coach', status: 'active', approved: true, invite_token: null }); is({ academy_coach_id: COACH }); });

  const cards = [['plain card', {}], ['card from the academy file', imported], ['card accepted before', { ...imported, accepted_at: '2026-12-01T00:00:00Z' }]] as const;
  // Two and three submits: the first used to put the row back to 'invited', and the second then
  // read as an ordinary imported trainee whose form lets them in.
  describe.each([1, 2, 3])('submitted %i times', (times) => {
    it.each(cards.flatMap(([n, over]) => [true, false].map((approved) => [n, approved, over] as const)))('%s, approved %s: the row is not touched, staff are told once', async (_n, approved, over) => {
      is({ approved, onboarding_status: 'academy_pending' }); card(over);
      const before = JSON.stringify(me());
      for (let i = 0; i < times; i++) {
        const r = await submit();
        expect(r.status).toBe(200);
        expect(r.body.letIn ?? false).toBe(false);
        expect(r.body.alreadyIn).toBeUndefined();
      }
      expect(JSON.stringify(me())).toBe(before);
      expect(out.filter((m) => m === 'notifyAdminNewAcademyRegistration')).toHaveLength(1);
      expect(out.filter((m) => m === 'staff-push')).toHaveLength(1);
      // …and once staff restored them, the accept brings them in.
      const { acceptAction } = await import('@/lib/academy/admit-server');
      expect((await acceptAction('card-1', staff as never, { coachIds: [COACH] })).status).toBe(422);
      is({ status: 'active' });
      expect((await acceptAction('card-1', staff as never, { coachIds: [COACH] })).status).toBe(200);
      expect(me()).toMatchObject({ status: 'active', approved: true });
    });
  });
  it('removed between two submits: the second does not let them in', async () => {
    is({ status: 'invited', approved: false, onboarding_status: 'academy_pending' }); card({ source: 'form' });
    await submit();
    Object.assign(db.tables.academy_candidates[0], imported);
    is({ status: 'removed' });
    for (let i = 0; i < 2; i++) await submit();
    expect(me()).toMatchObject({ status: 'removed', approved: false });
  });
  it('removed while the form is being saved, then sent again: still removed', async () => {
    is({ status: 'invited', approved: false, onboarding_status: 'academy_pending' }); card(imported);
    removedDuringTheWrite();
    for (let i = 0; i < 3; i++) expect((await submit()).body.letIn).toBe(false);
    expect(me()).toMatchObject({ status: 'removed', approved: false });
    expect(out).toContain('notifyAdminNewAcademyRegistration');
  });
  it('the notices to staff say they were removed', async () => {
    const { academyApplicantCopy } = await import('@/lib/notifications/copy');
    const { renderAcademyNewApplicant } = await import('@/lib/email/academy-new-applicant');
    const p = { name: 'Dana Back', email: 'dana@example.test', href: 'https://x' };
    expect(academyApplicantCopy('he', { ...p, removedBefore: true }).body).toContain('החברות במועדון הוסרה בעבר');
    expect(academyApplicantCopy('he', p).body).not.toContain('הוסר');
    expect(renderAcademyNewApplicant({ ...p, removedBefore: true })).toContain('הוסר מהמועדון');
    expect(renderAcademyNewApplicant(p)).not.toContain('הוסר');
  });
  it('a card from the file, nobody removed: still let in by its own confirmation', async () => {
    is({ status: 'invited', approved: false, onboarding_status: 'academy_pending' }); card(imported);
    expect((await submit()).body).toMatchObject({ letIn: true });
    expect(me()).toMatchObject({ status: 'active', approved: true });
  });
});

describe('who may bring back a removed row that runs the club: the same rule at every door', () => {
  const approver = { ...staff, isSuperUser: false };
  const post = async (path: string, body: object) => {
    const POST = {
      '/requests': async () => (await import('@/app/api/admin/registrations/approve/route')).POST, '/member': async () => (await import('@/app/api/admin/approve/route')).POST,
      '/resend': async () => (await import('@/app/api/admin/registrations/resend/route')).POST, '/decide': async () => (await import('@/app/api/admin/join-requests/[id]/decision/route')).POST,
      '/academy': async () => (b: Request) => b.json().then(async () => { const r = await (await import('@/lib/academy/invite-email')).resendInviteMail(db.client as never, caller as never, 'card-1', 'install' as never); return Response.json(r.body, { status: r.status }); }),
    }[path]!;
    return answer(await ((await POST()) as (r: Request, x?: unknown) => Promise<Response>)(req(path, body), { params: Promise.resolve({ id: 'req-1' }) }));
  };
  const askApprove = () => post('/requests', { id: 'req-1', groupId: GROUP });
  const DOORS: Array<[string, () => void, () => Promise<{ status: number; body: Record<string, unknown> }>]> = [
    ['a request, found by the address', () => request(), askApprove],
    ['a request on the account', () => request({ athlete_id: ME, email: 'other@example.test' }), askApprove],
    ['a request whose account is gone, found by the address', () => request({ athlete_id: uid() }), askApprove],
    ['a request, with Strava connected', () => { is({ strava_auth: 'x' }); request({ athlete_id: ME }); }, askApprove],
    ['a request, from the join requests', () => request(), () => post('/decide', { action: 'approve', groupId: GROUP })],
    ['the member, waiting for approval', () => is({ approved: false, group_id: GROUP }), () => post('/member', { athleteId: ME })],
    ['the member, approved before, with an open request', () => request(), () => post('/member', { athleteId: ME })],
    ['the link again, by the account', () => request({ status: 'approved', athlete_id: ME }), () => post('/resend', { id: 'req-1' })],
    ['the link again, by the address', () => request({ status: 'approved' }), () => post('/resend', { id: 'req-1' })],
    ['the academy install mail again', () => card({ accepted_at: '2026-12-01T00:00:00Z' }), () => post('/academy', {})],
  ];
  const RUNS: Array<[string, object]> = [['admin', { role: 'admin' }], ['admin beside another role', { role: 'coach', extra_roles: ['admin'] }], ['super user', { is_super_user: true }]];
  /** The read that says what the row holds does not answer. */
  const unread = () => {
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t as never) as { select: (c: string) => unknown };
      const select = q.select.bind(q);
      q.select = (c) => (t === 'athletes' && c?.includes('is_super_user') ? { eq: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) } : select(c));
      return q;
    }) as never);
  };

  describe.each(DOORS)('%s', (_n, set, go) => {
    it.each(RUNS)('%s: refused with the reason, nothing written, no mail', async (_k, over) => {
      caller = approver; set(); is(over);
      const before = JSON.stringify(db.tables);
      const r = await go();
      expect(r).toMatchObject({ status: 403, body: { code: 'protected', message: expect.stringContaining('מחשבון ההרשאות הראשי'), messageEn: expect.stringContaining('super user') } });
      expect(JSON.stringify(db.tables)).toBe(before);
      expect(out).toEqual([]);
    });
    it('a super user brings them back', async () => {
      caller = staff; set(); is({ role: 'admin' });
      expect((await go()).status).toBe(200);
      expect(['active', 'invited']).toContain(me().status);
    });
    it.each([['a member', {}], ['a coach', { role: 'coach' }], ['academy staff', { role: 'academy_coach', extra_roles: ['academy_manager'] }]])('%s: anybody who may approve, as before', async (_k, over) => {
      caller = approver; set(); is(over);
      expect((await go()).status).toBe(200);
      expect(['active', 'invited']).toContain(me().status);
      expect(out.length).toBeGreaterThan(0);
    });
    it('not removed: as before, also a row that runs the club', async () => {
      caller = approver; set(); is({ role: 'admin', status: 'active' });
      expect((await go()).status).toBe(200);
      expect(me().status).not.toBe('removed');
    });
    it('not read: refused, nothing written, no mail', async () => {
      caller = approver; set();
      const before = JSON.stringify(db.tables);
      unread();
      let status = 500;
      try { status = (await go()).status; } catch { /* the route above this one answers 500 */ }
      expect(status).toBe(500);
      expect(JSON.stringify(db.tables)).toBe(before);
      expect(out).toEqual([]);
    });
  });

  it('the shared step after an approval keeps the rule by itself', async () => {
    const { syncApprovedJoiner } = await import('@/lib/onboarding/approval-sync');
    const go = (approverIsSuperUser: boolean) => syncApprovedJoiner({ athleteId: ME, approverEmail: 'coach@example.test', approverIsSuperUser });
    request(); is({ role: 'admin' });
    const before = JSON.stringify(db.tables);
    expect(await go(false)).toMatchObject({ closedRequests: 0, emailed: false, refused: { code: 'protected' } });
    is({ role: 'runner' }); unread();
    expect(await go(false)).toMatchObject({ closedRequests: 0, emailed: false, emailReason: 'failed' });
    vi.mocked(db.client.from).mockRestore();
    is({ role: 'admin' });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(out).toEqual([]);
    expect(await go(true)).toMatchObject({ closedRequests: 1, emailed: true });
    expect(me().status).toBe('invited');
  });
});
