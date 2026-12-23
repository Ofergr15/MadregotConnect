// A person staff REMOVED keeps `approved: true`, so the "already approved = bookkeeping" rule hid their request
// to come back. Every list and count shows it now; a living member's and a deleted account's stay hidden.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import he from '../../messages/he.json';

const REQ = ['id', 'email', 'full_name', 'phone', 'group_id', 'status', 'source', 'channel', 'created_at', 'approved_at', 'approved_by', 'rejected_at', 'rejected_by', 'athlete_id', 'invite_token', 'intake', 'decision_reason', 'decision_note', 'decided_by_id', 'notify_email', 'status_secret_hash', 'apple_sub'];
const ATH = ['id', 'coach_id', 'email', 'name', 'phone', 'status', 'approved', 'approved_at', 'role', 'group_id', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'garmin_authed_at', 'onboarding_status', 'first_seen_at', 'last_seen_at', 'created_at', 'onboarding_completed_at', 'onboarding_tour_seen_at', 'phone_app_opened_at',
  'data_source', 'avatar_url', 'birth_date', 'gender', 'shirt_size', 'shirt_cut', 'pants_size', 'shoe_size', 'shoe_brand', 'active_shoe_id', 'is_academy', 'shorts_size', 'tights_size', 'jacket_size', 'singlet_size', 'socks_size'];
const db = createMemoryDb({
  schema: {
    signup_requests: REQ, athletes: ATH, feedback: ['id', 'status'], groups: ['id', 'name', 'coach_id', 'pace_profile', 'sort_order'],
    weekly_plans: ['id', 'coach_id', 'week_start_date', 'status'], workout_deliveries: ['id', 'status', 'created_at'],
    app_settings: ['key', 'value'], athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'created_at', 'activity_type'],
    workout_feedback: ['id', 'athlete_id', 'created_at', 'pain', 'wants_feedback', 'comment', 'coach_reply_at'],
    workout_feedback_messages: ['feedback_id', 'sender_athlete_id', 'created_at'], store_orders: ['id', 'created_at', 'status'],
    push_subscriptions: ['id', 'athlete_id', 'created_at', 'user_agent'], academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at'],
    academy_candidate_events: ['candidate_id', 'stage', 'occurred_at'], u21_registrations: ['id', 'track', 'first_name', 'last_name', 'email', 'phone', 'status', 'red_flag', 'created_at'],
    email_log: ['id', 'template', 'subject', 'status', 'recipients', 'athlete_id', 'signup_request_id', 'candidate_id', 'created_at'],
    onboarding_events: ['id', 'athlete_id', 'signup_request_id', 'step', 'device', 'created_at'], lead_touches: ['lead_ref', 'kind', 'by_id', 'at', 'note'],
    scheduled_notifications: ['id', 'kind', 'audience_type', 'audience_id', 'status', 'created_at'],
  },
  defaults: { signup_requests: () => ({ id: uid(), created_at: new Date().toISOString() }) },
});
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: string) => db.client.from(t), rpc: async () => ({ data: null, error: null }), auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } } }),
}));
const user = { athleteId: 'boss', email: 'boss@example.test', athleteEmail: null, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, canApprove: true };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/analytics/posthog-server', () => ({ fetchAppOpens: async () => null }));
vi.mock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => null, inScope: (rows: unknown[]) => rows }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false, testOnlyGroupIds: async () => new Set() }));
const apple = vi.fn(async () => 'sub-1');
vi.mock('@/lib/auth/apple-signup', () => ({ verifiedSignupAppleSub: () => apple(), stampSignupAppleSub: async () => undefined }));
const told: string[] = [];
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => { told.push('staff-push'); return { sent: 1 }; } }));
vi.mock('@/lib/email', async (orig) => Object.fromEntries(Object.keys(await orig<object>()).map((k) => [k, async () => { told.push(k); return { ok: true }; }])));

const days = (n: number) => new Date(Date.now() - n * 86_400_000 - 60_000).toISOString();
const get = async (path: string, query = '') => {
  const { GET } = await import(`@/app/api/admin/${path}/route`);
  const res = await GET(new Request(`https://x.test/api/admin/${path}${query}`, { headers: { authorization: 'Bearer t' } }));
  expect(res.status).toBe(200);
  return res.json();
};
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();
const ath = (id: string, over: object = {}) => ({ id, email: `${id}@example.test`, name: `Name ${id}`, status: 'active', approved: true, coach_id: 'c', role: 'runner', created_at: days(60), approved_at: days(59), first_seen_at: days(58), last_seen_at: days(50), ...over });
const ask = (id: string, athlete_id: string | null, over: object = {}) => ({ id, email: `${athlete_id ?? id}@example.test`, status: 'pending', source: 'public-form', athlete_id, group_id: null, created_at: days(3), ...over });

beforeEach(() => {
  for (const t of Object.keys(db.tables)) db.tables[t].length = 0;
  told.length = 0; apple.mockClear();
});

describe('a removed member asks to come back', () => {
  beforeEach(() => {
    db.tables.athletes.push(
      ath('gone', { status: 'removed' }), ath('living'), ath('mailonly', { status: 'removed' }),
      ath('deleted', { status: 'removed', email: 'deleted+deleted@invalid' }), ath('old', { status: 'removed' }),
    );
    db.tables.signup_requests.push(
      ask('r-gone', 'gone', { created_at: days(5) }),
      ask('r-mail', null, { email: 'mailonly@example.test' }), // no athlete_id: the same person by address
      ask('r-living', 'living', { created_at: days(30) }),
      ask('r-deleted', 'deleted', { created_at: days(40) }),
      ask('r-old', 'old', { source: 'club-backfill', created_at: days(90) }), // nobody asked: launch bookkeeping
    );
  });
  const WAIT = ['r-gone', 'r-mail'];

  it('every list', async () => {
    expect(ids((await get('registrations')).requests)).toEqual(WAIT);
    expect(ids((await get('registrations', '?status=all')).requests)).toEqual(WAIT);
    expect(ids((await get('join-requests')).requests)).toEqual(WAIT);
    expect(ids((await get('signup-queue')).pending)).toEqual(WAIT);
  });
  it('the entry queue: a card of its own, marked removed, with their name', async () => {
    const { orphanRequests, members } = await get('entry-queue');
    expect(ids(orphanRequests)).toEqual(WAIT);
    expect(orphanRequests.find((r: { id: string }) => r.id === 'r-gone')).toMatchObject({ removed: true, fullName: 'Name gone' });
    expect(members.find((m: { id: string }) => m.id === 'gone').removed).toBe(true);
  });
  it('every count', async () => {
    expect(await get('needs-you')).toMatchObject({ join: 2, joinOldestDays: 5 });
    expect((await get('overview')).attention.pendingRegistrations).toBe(2);
    expect((await get('manager-home')).waiting.join).toBe(2);
  });
  it('the reminder to staff, and the funnel it opens: waiting for approval, not where they stood as a member', async () => {
    const { runPendingReminders } = await import('@/lib/onboarding/pending-reminder');
    expect(await runPendingReminders(db.client as never, new Date(), { already: async () => false, markFired: async () => undefined })).toBe(2);
    const { loadOnboardingJourney } = await import('@/lib/onboarding/journey-load');
    const club = (await loadOnboardingJourney(db.client as never)).journey.club.people;
    const back = club.filter((p) => ['gone', 'mailonly', 'deleted', 'old'].includes(p.athleteId ?? ''));
    expect(back.map((p) => [p.athleteId, p.at, p.owner]).sort()).toEqual([['gone', 'approved', 'staff'], ['mailonly', 'approved', 'staff']]);
  });
  it('the leads list: stage pending', async () => {
    const { leads } = await get('leads', '?stage=pending');
    expect(leads.map((l: { athleteId: string }) => l.athleteId).sort()).toEqual(['gone', 'mailonly']);
  });
});

describe('the public form, sent by a removed person', () => {
  let ip = 0;
  const submit = async (email: string, body: object = {}) => {
    const { POST } = await import('@/app/api/public/signup/route');
    const r = await POST(new Request('https://x.test/api/public/signup', { method: 'POST', headers: { 'x-forwarded-for': `10.9.0.${ip++}` }, body: JSON.stringify({ email, fullName: 'Dana Back', ...body }) }));
    return { status: r.status, body: await r.json() };
  };
  beforeEach(() => { db.tables.athletes.push(ath('gone', { status: 'removed' }), ath('living')); });

  it('is a waiting request on their old row, staff are told, and nobody is let in', async () => {
    expect((await submit('gone@example.test')).body).toMatchObject({ ok: true, state: 'new' });
    expect(db.tables.signup_requests).toHaveLength(1);
    expect(db.tables.signup_requests[0]).toMatchObject({ status: 'pending', source: 'public-form', athlete_id: 'gone', full_name: 'Dana Back' });
    expect(told).toEqual(expect.arrayContaining(['notifyAdminNewSignupRequest', 'staff-push']));
    expect(db.tables.athletes[0].status).toBe('removed');
    expect((await get('needs-you')).join).toBe(1);
    expect((await submit('gone@example.test')).body.state).toBe('pending');
    expect(db.tables.signup_requests).toHaveLength(1);
  });
  it('takes over the launch bookkeeping row, which no list shows', async () => {
    db.tables.signup_requests.push(ask('r-old', 'gone', { source: 'club-backfill', created_at: days(90) }));
    expect((await submit('gone@example.test')).body.state).toBe('new');
    expect(db.tables.signup_requests).toHaveLength(1);
    expect(await get('needs-you')).toMatchObject({ join: 1, joinOldestDays: 0 });
  });
  it('never carries an Apple sign-in onto the old account', async () => {
    await submit('gone@example.test', { appleIdentityToken: 'x' });
    expect(apple).not.toHaveBeenCalled();
    await submit('new@example.test', { appleIdentityToken: 'x' });
    expect(apple).toHaveBeenCalledTimes(1);
  });
  it('a living member is still a record, not a request', async () => {
    expect((await submit('living@example.test')).body).toEqual({ ok: true, state: 'member' });
    expect(told).toEqual([]);
    expect((await get('needs-you')).join).toBe(0);
  });
});

it('the invite answer email_exists has its own line on both invite forms', async () => {
  const { readFileSync } = await import('fs');
  expect(he.academyImportFlow.alreadyInClub).toBe('{name} כבר במועדון');
  for (const p of ['people', 'athletes']) {
    const src = readFileSync(`src/app/(app)/dashboard/${p}/page.tsx`, 'utf8');
    expect(src.includes("code === 'email_exists'")).toBe(true);
    expect(src.includes("ti('alreadyInClub'")).toBe(true);
  }
});
