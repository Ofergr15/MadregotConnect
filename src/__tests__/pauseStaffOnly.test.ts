// Only staff end a pause (question 93), switch pause_staff_only. A paused member used to become active
// again by signing in, by picking a pack or through the old join link. Real routes on an in-memory DB;
// mail, Strava and Garmin are stubs. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';

const ME = '11111111-1111-4111-8111-111111111111';
const COACH = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'ab12cd34'.repeat(4);
const S = 777;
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
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => { out.push('push'); } }));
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
vi.mock('@/lib/academy/pairing-server', () => ({ isAcademyManager: () => true, setPairCoaches: async () => ({ ok: true }) }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => undefined }));

const ATHLETE = ['id', 'coach_id', 'name', 'email', 'phone', 'role', 'extra_roles', 'status', 'approved', 'approved_at', 'approved_by', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth',
  'garmin_authed_at', 'garmin_auth_failed_at', 'strava_enabled', 'data_source', 'avatar_url', 'invite_token', 'onboarding_status', 'strava_connected_at', 'group_id', 'week_start_day', 'is_academy',
  'academy_intake', 'academy_coach_id', 'first_seen_at', 'last_seen_at', 'is_super_user', 'onboarding_tour_seen_at', 'onboarding_completed_at', 'phone_app_opened_at', 'removed_at'];
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
const is = (over: object) => Object.assign(me(), over);
const request = (over: object = {}) => db.tables.signup_requests.push({ id: 'req-1', email: 'dana@example.test', status: 'pending', athlete_id: null, group_id: GROUP, full_name: null, notify_email: null, invite_token: null, created_at: '2026-12-01', ...over });

const flag = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'pause_staff_only', scope_type: 'club', scope_id: '*', enabled }]; };

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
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
  db.tables.athletes.push({
    id: ME, coach_id: COACH_ID, name: 'Dana Back', email: 'dana@example.test', role: 'runner', status: 'paused', approved: true, created_at: '2026-01-01T00:00:00Z', invite_token: TOKEN, group_id: 'group-0',
    strava_athlete_id: null, strava_auth: null, garmin_auth: null, strava_enabled: false, avatar_url: null, onboarding_status: 'complete', is_academy: false, first_seen_at: null, last_seen_at: null,
  });
});

const req = (path: string, body: unknown, bearer = true) => new Request(`https://www.madregot.app${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': uid(), ...(bearer ? { authorization: 'Bearer jwt' } : {}) }, body: JSON.stringify(body),
});
const answer = async (r: Response) => ({ status: r.status, body: await r.json() });
const connect = async (body: object, bearer = true) => answer(await (await import('@/app/api/athletes/connect/route')).POST(req('/api/athletes/connect', body, bearer) as never) as Response);
const regroup = async (body: object) => answer(await (await import('@/app/api/athletes/update-group/route')).POST(req('/api/athletes/update-group', body) as never) as Response);
const resolveRole = async (body: object = {}) => answer(await (await import('@/app/api/auth/resolve-role/route')).POST(req('/api/auth/resolve-role', body) as never) as Response);
const strava = async (state: string) => {
  const { GET } = await import('@/app/api/strava/callback/route');
  const l = new URL((await GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=${encodeURIComponent(state)}`))).headers.get('location')!);
  return l.pathname + l.search;
};
const byLink = { inviteToken: TOKEN, name: 'Dana', email: 'other@example.test', groupId: GROUP };
const bySession = { name: 'Dana', email: 'dana@example.test', groupId: GROUP };


const doors: Array<[string, () => Promise<unknown>]> = [
  ['signing in', () => resolveRole()],
  ['the pack step', () => regroup({ email: 'dana@example.test', groupId: GROUP })],
  ['the join link', () => connect(byLink, false)],
  ['the join screen, signed in', () => connect(bySession)],
  ['the Strava step of the join link', () => strava(`join:${TOKEN}`)],
];

describe('only staff end a pause', () => {
  it('ships off', () => { expect(FEATURES.pause_staff_only.defaultEnabled).toBe(false); });

  describe.each(doors)('%s', (_n, open) => {
    it.each(['paused', 'inactive'])('on: %s stays', async (status) => {
      flag(true); is({ status });
      await open();
      expect(me().status).toBe(status);
    });
    it('off, or never set: active again, as today', async () => {
      await open();
      expect(me().status).toBe('active');
      flag(false); is({ status: 'paused' });
      await open();
      expect(me().status).toBe('active');
    });
    it('the switch cannot be read: the pause stays, the next try decides', async () => {
      const from = db.client.from.bind(db.client);
      (db.client as { from: unknown }).from = (t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); };
      await open();
      expect(me().status).toBe('paused');
    });
  });

  it.each(doors.slice(1))('on: somebody invited still becomes active by %s', async (_n, open) => {
    flag(true); is({ status: 'invited' });
    await open();
    expect(me().status).toBe('active');
  });
  it('the answer to the app is the same as before; only the write is left out', async () => {
    const before = await resolveRole();
    flag(true); is({ status: 'paused' });
    const now = await resolveRole();
    expect(now.status).toBe(200);
    expect({ ...now.body, athlete: { ...now.body.athlete, status: '' } }).toEqual({ ...before.body, athlete: { ...before.body.athlete, status: '' } });
  });
  it('what else they saved is kept: the pack, the Strava connection', async () => {
    flag(true);
    expect((await regroup({ email: 'dana@example.test', groupId: GROUP })).status).toBe(200);
    expect(me()).toMatchObject({ status: 'paused', group_id: GROUP });
    await strava(`join:${TOKEN}`);
    expect(me()).toMatchObject({ status: 'paused', strava_athlete_id: S });
  });
  it('on: saving the pack step with nothing chosen is not "your account is not active"', async () => {
    flag(true);
    const r = await regroup({ email: 'dana@example.test' });
    expect(r).toMatchObject({ status: 200, body: { success: true, athlete: { id: ME, group_id: 'group-0' } } });
    expect(me().status).toBe('paused');
    is({ status: 'removed' });
    expect((await regroup({ email: 'dana@example.test' })).status).toBe(403);
  });
  it('on: staff who approve a paused member\'s new request end the pause, so the link lets them in', async () => {
    const { POST } = await import('@/app/api/admin/registrations/approve/route');
    const approve = async () => { caller = staff; db.tables.signup_requests.length = 0; request(); await POST(req('/', { id: 'req-1', action: 'approve', groupId: GROUP })); caller = self; };
    await approve();
    expect(me().status).toBe('paused'); // off: as today, the link itself ends it
    flag(true); await approve();
    expect(me().status).toBe('invited');
    await connect({ ...byLink, inviteToken: me().invite_token }, false);
    expect(me().status).toBe('active');
  });
  it('an active member costs no extra read', async () => {
    flag(true); is({ status: 'active' });
    const asked: string[] = []; const from = db.client.from.bind(db.client);
    (db.client as { from: unknown }).from = (t: string) => { asked.push(t); return from(t); };
    await resolveRole();
    expect(asked).not.toContain('feature_enablements');
  });
});
