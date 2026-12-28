import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { ROLES } from './helpers/roleGateMatrix';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * GET /api/admin/club-management and …/people: who gets which part, that nobody under 21 is counted or named by any of the ways we
 * know it, and that what was not read is never a zero. The real gates and reads run on the memory database; the session is faked.
 */
const ME = ROLES.runner.athleteId;
const h = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const numbers = await import('@/app/api/admin/club-management/route');
const people = await import('@/app/api/admin/club-management/people/route');
const get = async (qs = '') => { const r = await numbers.GET(new Request(`http://x/api/admin/club-management${qs}`)); return { status: r.status, body: await r.json() }; };
const who = async (qs: string) => { const r = await people.GET(new Request(`http://x/api/admin/club-management/people?${qs}`)); return { status: r.status, body: await r.json() }; };
const row = (feature: string, scope_type: string, scope_id: string) =>
  db.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled: true, set_by: 'x', set_at: 'now' });
const on = () => row('native_mgmt_club_management', 'athlete', ME);
const listed = () => row('inquiries_access', 'athlete', ME);
const DAY = '2026-12-10T08:00:00Z';
const FOCUS = 'רק תכנית אימון און ליין ומעקב';

const club = (n: number, over: Record<string, unknown> = {}) => {
  for (let i = 0; i < n; i++) db.tables.signup_requests.push({ id: uid(), email: `${uid()}@example.com`, status: 'pending', source: 'public-form', created_at: DAY, full_name: `Runner ${i}`, intake: { heardFrom: 'instagram' }, ...over });
};
const card = (over: Record<string, unknown> = {}) => db.tables.academy_candidates.push({
  id: uid(), name: 'Trainee', email: `${uid()}@example.com`, source: 'form', created_at: DAY, intake: { focus: FOCUS, birthDate: '1990-01-01', hearAbout: 'חברים' }, ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') });
  clearYouthCache();
  broken = null;
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      app_settings: ['key', 'value', 'updated_at'],
      athletes: ['id', 'name', 'email', 'phone', 'approved', 'last_seen_at', 'created_at', 'garmin_auth', 'strava_auth', 'is_youth', 'is_academy', 'birth_date', 'academy_track', 'group_id', 'role', 'extra_roles', 'status'],
      signup_requests: ['id', 'email', 'status', 'source', 'created_at', 'athlete_id', 'full_name', 'intake'],
      u21_registrations: ['id', 'track', 'first_name', 'last_name', 'email', 'phone', 'status', 'red_flag', 'created_at'],
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'p256dh', 'auth'],
      academy_candidates: ['id', 'name', 'email', 'phone', 'goal', 'source', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'invited_at', 'accepted_at', 'intake'],
      academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at'],
    },
    fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push({ id: ME, name: 'Me', email: 'me@example.com', created_at: '2026-01-01T00:00:00Z' });
  h.user = ROLES.super;
});

describe('who gets what', () => {
  it('nobody but an admin, whatever else they hold; off is a 404', async () => {
    h.user = null;
    expect([(await get()).status, (await who('period=month&funnel=watch')).status]).toEqual([401, 401]);
    h.user = ROLES.super;
    expect([(await get()).body.code, (await who('period=month&funnel=watch')).body.code]).toEqual(['feature_off', 'feature_off']);
    on(); listed();
    for (const r of ['runner', 'approver', 'coach', 'academyCoach', 'academyManager'] as const) {
      h.user = ROLES[r];
      expect([r, (await get()).status, (await who('period=month&funnel=watch')).status]).toEqual([r, 403, 403]);
    }
  });

  it('each number keeps its own door: the list of פניות, and whoever approves', async () => {
    on(); club(5);
    h.user = ROLES.admin;
    expect((await get()).body).toMatchObject({ closed: ['chart', 'waiting', 'funnel', 'cuts'], unread: [] });
    expect((await get()).body).not.toHaveProperty('today');
    h.user = ROLES.super;
    const approver = (await get()).body;
    expect(approver.closed).toEqual(['chart', 'waiting', 'cuts']);
    expect(approver.funnel.month.registered).toBe(5);
    expect(approver).not.toHaveProperty('chart');
    expect((await who('period=month&cut=source&row=instagram')).status).toBe(403);
    listed();
    h.user = ROLES.admin;
    const list = (await get()).body;
    expect(list.closed).toEqual(['funnel']);
    expect(list.chart.totals.month).toBe(5);
    expect((await who('period=month&funnel=registered')).status).toBe(403);
    // Everybody gave one answer, so its number is hidden: the door is open and there is no list.
    expect(await who('period=month&cut=source&row=instagram')).toEqual({ status: 200, body: { count: null, people: [] } });
  });
});

describe('who is counted', () => {
  beforeEach(() => { on(); listed(); });

  it('nobody under 21: by the U21 form, the mark on the account, or a birth date on the account or the form', async () => {
    const marked = uid(), dated = uid();
    db.tables.athletes.push(
      { id: marked, name: 'Young A', email: 'a@example.com', is_youth: true, created_at: DAY },
      { id: dated, name: 'Young B', email: 'b@example.com', birth_date: '2008-05-05', created_at: DAY },
    );
    club(4);
    club(1, { email: 'a@example.com', full_name: 'Young A' });
    club(1, { athlete_id: dated, full_name: 'Young B' });
    club(1, { email: 'c@example.com', full_name: 'Young C' });
    db.tables.u21_registrations.push({ id: uid(), track: 'basic', first_name: 'Young', last_name: 'C', email: 'c@example.com', status: 'pending_review', created_at: DAY });
    card({ name: 'Young D', intake: { focus: FOCUS, birthDate: '2005-12-25' } });
    card({ name: 'Grown', intake: { focus: FOCUS, birthDate: '2005-12-24' } }); // 21 today
    const { body } = await get();
    expect(body.funnel.month.registered).toBe(5);
    expect(body.waiting).toEqual({ new: 5, call: 0, entry: 0, finish: 0 });
    const list = JSON.stringify((await who('period=year&funnel=registered')).body);
    expect(list).toContain('Grown');
    expect(list).not.toContain('Young');
  });

  it('one person through both doors is one, in the academy; a member who signed in again, a moved-in trainee and a test account are not registrations', async () => {
    const old = uid();
    db.tables.athletes.push({ id: old, name: 'Old', email: 'old@example.com', approved: true, created_at: '2026-02-01T00:00:00Z' });
    club(1, { email: 'both@example.com', full_name: 'Both' });
    card({ name: 'Both', email: 'both@example.com' });
    club(1, { email: 'old@example.com', source: 'strava-login' });
    club(1, { status: 'member' });
    club(1, { source: 'club-backfill' });
    club(1, { email: 'x+test1@example.com' });
    card({ source: 'existing' });
    club(4); // so that the month has a number
    const { body } = await who('period=month&funnel=registered');
    expect([body.count, body.people.length]).toEqual([5, 5]);
    expect(body.people).toContainEqual({ name: 'Both', track: 'online', day: '2026-12-10', athleteId: null });
  });

  it('how far they got; a club member who asks for the academy is not approved by being a member; the account opens once approved', async () => {
    const inn = uid(), member = uid();
    db.tables.athletes.push(
      { id: inn, name: 'In', email: 'in@example.com', approved: true, last_seen_at: DAY, garmin_auth: { t: 1 }, created_at: DAY },
      { id: member, name: 'Member', email: 'mem@example.com', approved: true, last_seen_at: DAY, garmin_auth: { t: 1 }, created_at: '2026-02-01T00:00:00Z' },
    );
    club(1, { athlete_id: inn, status: 'approved', full_name: 'In' });
    club(1, { status: 'approved', full_name: 'Not yet' });
    card({ name: 'Member', athlete_id: member });
    club(3);
    const { body } = await get('?parts=funnel');
    expect(body.funnel.month).toEqual({ registered: 6, approved: 2, entered: 1, watch: 1 });
    expect(Object.keys(body).sort()).toEqual(['at', 'closed', 'funnel', 'today', 'unread']);
    expect((await who('period=month&funnel=watch')).body.people).toEqual([{ name: 'In', track: 'runners', day: '2026-12-10', athleteId: inn }]);
  });

  it('a month with 3 registrations: null in the answer, nobody behind it', async () => {
    club(3, { status: 'approved' });
    const { body } = await get();
    expect([body.chart.totals.month, body.funnel.month]).toEqual([null, { registered: null, approved: null, entered: null, watch: null }]);
    expect((await who('period=month&funnel=registered')).body).toEqual({ count: null, people: [] });
    expect((await who('period=month&funnel=approved')).body).toEqual({ count: null, people: [] });
  });

  it('no mail, phone or birth date in either answer, and nothing is kept on the way', async () => {
    club(3); card({ phone: '050-1111111' });
    const all = JSON.stringify([(await get()).body, (await who('period=month&funnel=registered')).body]);
    expect(all).not.toMatch(/@example|050-|1990/);
    expect((await numbers.GET(new Request('http://x/api/admin/club-management'))).headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('what was not read', () => {
  beforeEach(() => { on(); listed(); club(5); });

  it('the stages alone: that part is named, the rest stands', async () => {
    broken = 'academy_candidate_events';
    const { status, body } = await get();
    expect([status, body.unread, 'waiting' in body, body.chart.totals.month]).toEqual([200, ['waiting'], false, 5]);
  });

  it('anything that says who registered or who is under 21: 503, not a smaller number', async () => {
    for (const t of ['signup_requests', 'academy_candidates', 'u21_registrations']) {
      clearYouthCache();
      broken = t;
      expect([t, (await get()).status, (await who('period=month&funnel=registered')).status]).toEqual([t, 503, 503]);
    }
    // The switch is decided from the same table: not read = off, and no number either way.
    broken = 'athletes';
    expect([(await get()).status, (await who('period=month&funnel=registered')).status]).toEqual([404, 404]);
  });

  it('a part or a row that does not exist is a 400', async () => {
    expect([(await get('?parts=money')).status, (await who('period=month&cut=age&row=20-29')).status]).toEqual([400, 400]);
  });
});
