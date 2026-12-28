// A sign-in or an approval that puts an existing member in another pack: it left no history row, so the feed went on
// grading by the pack they had before. The real routes on an in-memory database, synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { loadPackLanes } from '@/lib/groups/pack-history';
import { israelToday } from '@/lib/utils';
import { createMemoryDb } from './helpers/memory-db';

const TODAY = israelToday();
const state = vi.hoisted(() => ({ historyDown: false }));
const mem = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'group_id', 'status', 'approved', 'approved_at', 'approved_by', 'removed_at', 'invite_token', 'onboarding_status', 'week_start_day',
      'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'strava_auth', 'coach_id', 'is_test_account', 'is_academy'],
    groups: ['id', 'name', 'coach_id', 'pace_profile'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
    signup_requests: ['id', 'email', 'full_name', 'phone', 'status', 'group_id', 'athlete_id', 'invite_token', 'approved_at', 'approved_by', 'source', 'notify_email', 'status_grant_used_at', 'created_at', 'intake', 'requested_at'],
  },
  fail: (q) => (state.historyDown && q.table === 'athlete_pack_history' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'm', email: 'm@example.test', isStaff: false, isSuperUser: false } }),
}));
vi.mock('@/lib/auth/invite-token', async (o) => ({ ...(await o<typeof import('@/lib/auth/invite-token')>()), inviteTokenSpent: async () => false }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { email: 'coach@example.test', athleteId: 'm', role: 'admin', canApprove: true } }),
  authError: () => new Response('no', { status: 401 }),
}));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => undefined }));
vi.mock('@/lib/auth/apple-signup', () => ({ carryAppleSubToAthlete: async () => undefined }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => undefined, deviceFromUa: () => 'phone' }));
vi.mock('@/lib/signup-queue', () => ({ announceSignupRequest: async () => undefined }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => undefined }));
vi.mock('@/lib/email', () => ({
  notifyAdminNewUser: async () => ({ ok: true }), notifyRegistrationReceived: async () => ({ ok: true }),
  notifyRegistrationApproved: async () => ({ ok: true }), notifyUserApproved: async () => ({ ok: true }),
}));

const post = (path: string, body: object) => new Request(`http://x${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer jwt' }, body: JSON.stringify(body) }) as never;
const signIn = async (groupId?: string) => (await import('@/app/api/athletes/connect/route')).POST(post('/api/athletes/connect', { name: 'M', email: 'm@example.test', groupId }));
const joinLink = async (groupId?: string) => (await import('@/app/api/athletes/connect/route')).POST(post('/api/athletes/connect', { inviteToken: 'tok', name: 'M', groupId }));
const approve = async (groupId?: string) => (await import('@/app/api/admin/registrations/approve/route')).POST(post('/api/admin/registrations/approve', { id: 'r', action: 'approve', groupId: groupId ?? 'g1' }));
const waiting = async (groupId?: string) => (await import('@/app/api/onboarding/notify-email/route')).POST(post('/api/onboarding/notify-email', { email: 'real@example.test', groupId }));

const me = () => mem.tables.athletes[0];
const history = () => mem.tables.athlete_pack_history.map((r) => [r.group_id, r.from_date, r.changed_by]);
const lane = async (day: string) => (await loadPackLanes(mem.client as never, ['m']))('m', day);

beforeEach(() => {
  for (const t of Object.values(mem.tables)) t.length = 0;
  state.historyDown = false;
  for (const [id, goal] of [['g1', 'SUB 2:30'], ['g2', 'SUB 2:35'], ['g3', 'SUB 2:45']]) mem.tables.groups.push({ id, name: id, coach_id: COACH_ID, pace_profile: { marathonGoal: goal } });
  mem.tables.athletes.push({ id: 'm', name: 'M', email: 'm@example.test', group_id: 'g1', status: 'active', approved: true, invite_token: 'tok', garmin_auth: null, strava_auth: 'x', coach_id: COACH_ID, is_test_account: false });
  mem.tables.signup_requests.push({ id: 'r', email: 'm@example.test', status: 'pending', athlete_id: 'm', group_id: null, notify_email: null, created_at: '2026-12-01T00:00:00Z' });
});

describe.each([['a sign-in', signIn, 'self'], ['a join link', joinLink, 'self'], ['an approval', approve, 'coach']] as const)('%s with another pack', (_n, run, by) => {
  it('the move is in the history: the days before it stay with the old pack', async () => {
    expect((await run('g3')).status).toBe(200);
    expect(me().group_id).toBe('g3');
    expect(history()).toEqual([['g1', '2000-01-01', 'seed'], ['g3', TODAY, by]]);
    expect([await lane('2026-01-05'), await lane(TODAY)]).toEqual([1, 3]);
  });

  it('the same pack: no row', async () => {
    expect((await run('g1')).status).toBe(200);
    expect(history()).toEqual([]);
  });

  it('the row can not be written: it goes through all the same, and from now on the feed has the new pack', async () => {
    // They moved once before, 2 to 1.
    mem.tables.athlete_pack_history.push({ id: 'h1', athlete_id: 'm', group_id: 'g2', from_date: '2000-01-01', created_at: '2026-06-01T00:00:00Z' }, { id: 'h2', athlete_id: 'm', group_id: 'g1', from_date: '2026-06-01', created_at: '2026-06-01T00:00:00Z' });
    state.historyDown = true;
    expect((await run('g3')).status).toBe(200);
    expect(me()).toMatchObject({ group_id: 'g3', status: 'active' });
    state.historyDown = false;
    expect(history()).toHaveLength(2);
    expect([await lane('2026-05-05'), await lane(TODAY)]).toEqual([2, 3]);
  });
});

it('a sign-in that names no pack: no row', async () => {
  expect((await signIn()).status).toBe(200);
  expect(me().group_id).toBe('g1');
  expect(history()).toEqual([]);
});

describe('the waiting screen, for whoever has no pack yet', () => {
  beforeEach(() => Object.assign(me(), { group_id: null, approved: false, status: 'invited' }));

  it('the pack they named is written with its day', async () => {
    expect((await waiting('g2')).status).toBe(200);
    expect(me().group_id).toBe('g2');
    expect(history()).toEqual([['g2', TODAY, 'self']]);
  });
  it('the row can not be written: their address is saved all the same', async () => {
    state.historyDown = true;
    expect(await (await waiting('g2')).json()).toMatchObject({ ok: true, saved: true });
    expect(me().group_id).toBe('g2');
  });
  it('they have a pack: nothing is changed, nothing is written', async () => {
    me().group_id = 'g1';
    expect((await waiting('g2')).status).toBe(200);
    expect(me().group_id).toBe('g1');
    expect(history()).toEqual([]);
  });
});
