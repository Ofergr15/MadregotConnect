// Staff bug 6: "N waiting" and the list it opens counted different people. One rule (lib/admin/waiting-requests)
// for the badge, the queue, the other two queue routes, the control room and the manager home.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const REQ = ['id', 'email', 'full_name', 'group_id', 'status', 'source', 'created_at', 'approved_at', 'approved_by', 'rejected_at', 'rejected_by', 'athlete_id', 'invite_token', 'intake', 'decision_reason', 'decision_note'];
const ATH = ['id', 'coach_id', 'email', 'name', 'status', 'approved', 'role', 'group_id', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'onboarding_status', 'last_seen_at', 'created_at', 'onboarding_completed_at'];
const db = createMemoryDb({
  schema: {
    signup_requests: REQ, athletes: ATH, feedback: ['id', 'status'], groups: ['id', 'name', 'coach_id', 'pace_profile', 'sort_order'],
    weekly_plans: ['id', 'coach_id', 'week_start_date', 'status'], workout_deliveries: ['id', 'status', 'created_at'],
    app_settings: ['key', 'value'], athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'created_at', 'activity_type'],
    workout_feedback: ['id', 'athlete_id', 'created_at', 'pain', 'wants_feedback', 'comment', 'coach_reply_at'],
    workout_feedback_messages: ['feedback_id', 'sender_athlete_id', 'created_at'], store_orders: ['id', 'created_at', 'status'],
  },
});
/** Tables whose reads fail with a timeout. */
let broken = new Set<string>();
const boom = { code: '57014', message: 'canceling statement due to statement timeout' };
const failing: unknown = new Proxy({}, {
  get: (_t, p) => (p === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, count: null, error: boom }).then(ok) : () => failing),
});
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: string) => (broken.has(t) ? failing : db.client.from(t)), rpc: async () => ({ data: null, error: null }) }),
}));
const user = { athleteId: 'boss', email: 'boss@example.test', athleteEmail: null, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false, canApprove: true };
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/analytics/posthog-server', () => ({ fetchAppOpens: async () => null }));
vi.mock('@/lib/academy/staff-scope', () => ({ staffAthleteScope: async () => null, inScope: (rows: unknown[]) => rows }));

const req = (p: string) => new Request(`https://x.test${p}`, { headers: { authorization: 'Bearer t' } });
const days = (n: number) => new Date(Date.now() - n * 86_400_000 - 60_000).toISOString();
const get = async (path: string, query = '') => {
  const { GET } = await import(`@/app/api/admin/${path}/route`);
  const res = await GET(req(`/api/admin/${path}${query}`));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  broken = new Set();
  for (const t of Object.keys(db.tables)) db.tables[t].length = 0;
  const r = (id: string, o: object) => ({ id, email: `${id}@example.test`, status: 'pending', source: 'public-form', athlete_id: null, created_at: days(1), ...o });
  db.tables.signup_requests.push(
    r('backfill', { source: 'club-backfill', athlete_id: 'member', created_at: days(90) }),
    r('letin', { athlete_id: 'approved', created_at: days(30) }),
    r('form', { created_at: days(3) }),
    r('strava', { source: 'strava-login', athlete_id: 'shell', created_at: days(1) }),
    r('done', { status: 'approved', source: 'club-backfill', athlete_id: 'approved', created_at: days(40) }),
  );
  const a = (id: string, approved: boolean | null) => ({ id, email: `${id}-row@example.test`, name: id, status: 'active', approved, coach_id: 'c' });
  db.tables.athletes.push(a('member', null), a('approved', true), a('shell', false));
});

describe('who is waiting: the same two people everywhere', () => {
  it('the badge', async () => {
    expect((await get('needs-you')).body).toMatchObject({ join: 2, joinOldestDays: 3 });
  });
  it('the queue it opens, and the pending rows of the "all" log', async () => {
    expect((await get('registrations', '?status=pending')).body.requests.map((r: { id: string }) => r.id)).toEqual(['form', 'strava']);
    const all = (await get('registrations', '?status=all')).body.requests.map((r: { id: string }) => r.id);
    expect(all.sort()).toEqual(['done', 'form', 'strava']);
  });
  it('the join-requests and signup-queue lists, with no new field in a row', async () => {
    expect((await get('join-requests')).body.requests.map((r: { id: string }) => r.id)).toEqual(['form', 'strava']);
    const pending = (await get('signup-queue')).body.pending;
    expect(pending.map((r: { id: string }) => r.id)).toEqual(['form', 'strava']);
    expect(pending[0]).not.toHaveProperty('source');
    expect(pending[0]).not.toHaveProperty('athlete_id');
  });
  it('the control room and the manager home', async () => {
    expect((await get('overview')).body.attention.pendingRegistrations).toBe(2);
    expect((await get('manager-home')).body.waiting.join).toBe(2);
  });
});

describe('a failed read is not 0', () => {
  it.each(['signup_requests', 'athletes'])('%s: the counts are null, the list is an error', async (t) => {
    broken = new Set([t]);
    expect((await get('needs-you')).body).toEqual({ join: null, joinOldestDays: null, reports: 0 });
    expect((await get('overview')).body.attention.pendingRegistrations).toBeNull();
    expect((await get('registrations')).status).toBe(500);
  });
  it('reports', async () => {
    broken = new Set(['feedback']);
    expect((await get('needs-you')).body).toEqual({ join: 2, joinOldestDays: 3, reports: null });
  });
});

describe('GET /api/admin/overview: every failed read is null (bug 17)', () => {
  it('counts, the published answer, the delivery rate and the week tiles', async () => {
    broken = new Set(['feedback', 'weekly_plans', 'workout_deliveries', 'groups', 'athlete_activities']);
    const { body } = await get('overview');
    expect(body.attention).toMatchObject({ openReports: null, nextWeekPublished: null, pendingRegistrations: 2 });
    expect(body.club).toMatchObject({ groupCount: null, deliverySuccessRate: null, deliverySuccessRate24h: null });
    expect(body.system.syncedLast24h).toBeNull();
    expect(body.week).toBeNull();
    broken = new Set(['athletes']);
    const again = (await get('overview')).body;
    expect(again.club.athleteCount).toBeNull();
    expect(again.attention.unfinishedOnboarding).toBeNull();
    expect(again.week).toBeNull();
  });
  it('a real 0 stays 0', async () => {
    const { body } = await get('overview');
    expect(body.attention).toMatchObject({ openReports: 0, nextWeekPublished: false });
    expect(body.system.syncedLast24h).toBe(0);
    expect(body.week.runs.now).toBe(0);
  });
});
