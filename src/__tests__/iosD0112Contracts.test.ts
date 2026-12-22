import { beforeEach, describe, expect, it, vi } from 'vitest';
import { validate } from '@/lib/contracts/json-schema';
import { IOS_CONTRACT, expectIosContract } from './helpers/ios-contract';

/**
 * d0112 PWA gaps, part 2: the real handlers behind the native "מחכה לך" money / setup rows, the
 * run detail warm-up / cool-down and reps-vs-target, the own-profile setup card and the packs'
 * run counts, run against their iOS contracts (docs/contracts/ios-routes.json).
 *
 * The database is a fake that answers per query (table, selected columns, filters, head count);
 * the helpers with their own tests (auth, pending / test accounts, hidden stats, the stream
 * store, PR reads, the quality-session name, the academy roster, podium products, PostHog) are
 * stubbed so each test drives one 2xx shape of the route.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const ACT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

type Q = { table: string; select: string; head: boolean; single: boolean; ops: Array<[string, ...unknown[]]> };
type A = { data?: unknown; error?: unknown; count?: number | null };
let answer: (q: Q) => A = () => ({ data: [] });

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const q: Q = { table, select: '', head: false, single: false, ops: [] };
      const run = (): A => {
        const a = answer(q);
        const data = q.single && Array.isArray(a.data) ? (a.data[0] ?? null) : (a.data ?? (q.single ? null : []));
        return { data, error: a.error ?? null, count: a.count ?? null };
      };
      const b: any = {};
      for (const m of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'not', 'is', 'in', 'or', 'order', 'limit', 'range', 'returns', 'update']) {
        b[m] = (...args: unknown[]) => { q.ops.push([m, ...args]); return b; };
      }
      b.select = (cols: string, opts?: { head?: boolean }) => { q.select = cols ?? ''; q.head = !!opts?.head; return b; };
      b.maybeSingle = () => { q.single = true; return Promise.resolve(run()); };
      b.single = () => { q.single = true; return Promise.resolve(run()); };
      b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad);
      return b;
    },
  }),
}));

let caller: Record<string, unknown> = {};
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireStaff: async () => null,
  requireMember: async () => null,
}));
let session: Record<string, unknown> = {};
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user: session }),
}));
let roster: unknown[] = [];
vi.mock('@/lib/academy/payments-server', async (orig) => ({ ...(await orig<object>()), loadRoster: async () => roster }));
let products: unknown[] = [];
vi.mock('@/lib/podium/server', async (orig) => ({ ...(await orig<object>()), loadProducts: async () => products }));
let opens: unknown[] | null = null;
vi.mock('@/lib/analytics/posthog-server', () => ({ fetchAppOpens: async () => opens }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: () => unknown) => fn, revalidateTag: () => {} }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({
  ...(await orig<object>()),
  testAccountIds: async () => new Set<string>(),
  isTestAccount: async () => false,
  hiddenFromCaller: async () => false,
}));
let optedOut = new Set<string>();
vi.mock('@/lib/records/opt-out', async (orig) => ({ ...(await orig<object>()), leaderboardOptOutIds: async () => optedOut }));
let history: unknown[] = [];
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => [], fetchAllRowsParallel: async () => history }));
// main #481: the leaderboard also reads pendingAthleteIds (unapproved runners hidden everywhere).
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: async () => false, seesPending: () => true, pendingAthleteIds: async () => new Set<string>() }));
vi.mock('@/lib/activities/hidden-stats', async (orig) => ({ ...(await orig<object>()), readHiddenStats: async () => new Set() }));
vi.mock('@/lib/athletes/hr-trace-privacy', async (orig) => ({ ...(await orig<object>()), readHrTracePublic: async () => true }));
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: async () => null }));
vi.mock('@/lib/prs/attach-laps', () => ({ attachLapsForPrs: async (_a: unknown, _b: unknown, r: unknown) => r }));
vi.mock('@/lib/prs/overrides-store', () => ({ readPrOverrides: async () => [] }));
vi.mock('@/lib/prs/exclusions-store', () => ({ readPrExclusions: async () => new Map() }));
vi.mock('@/lib/records/pace-privacy', async (orig) => ({ ...(await orig<object>()), athleteHidesPace: async () => false }));
let qualityMap = new Map<string, string>();
vi.mock('@/lib/activities/quality-name', async (orig) => ({ ...(await orig<object>()), qualityNames: async () => qualityMap }));

const runner = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner', email: 'me@x.test' };
const coach = { athleteId: MATE, isStaff: true, isSuperUser: false, role: 'coach', email: 'coach@x.test' };
const manager = { athleteId: null, isStaff: true, isSuperUser: false, role: 'admin', email: 'admin@x.test' };
const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' } });
const ok = async (res: Response) => {
  expect(res.status).toBe(200);
  return res.json();
};
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const filtered = (q: Q, m: string, col?: string) => q.ops.some(([op, c]) => op === m && (col == null || c === col));

beforeEach(() => {
  answer = () => ({ data: [] });
  caller = runner;
  session = {};
  roster = [];
  products = [];
  opens = null;
  optedOut = new Set();
  history = [];
  qualityMap = new Map();
});

describe('d0112 PWA gaps: real handlers fit the iOS contract', () => {
  it('GET /api/admin/finance — every todo kind, nothing to do, academy not migrated; 403 for a coach', async () => {
    const { GET } = await import('@/app/api/admin/finance/route');
    caller = coach;
    expect((await GET(req('/api/admin/finance'))).status).toBe(403);

    caller = manager;
    roster = [
      { athleteId: 't1', name: 'דנה כהן', bandNumber: 1, coachId: MATE, coachName: 'המאמן', academySince: '2026-01-01' },
      { athleteId: 't2', name: 'יואב לוי', bandNumber: 2, coachId: null, coachName: null, academySince: '2026-02-01' },
    ];
    products = [{ id: 'p1', name: 'גרביים', price: 150 }];
    const store = [
      { id: 'o1aaaa', athlete_id: ME, status: 'pending_payment', total: 120, created_at: daysAgo(5) },
      { id: 'o2bbbb', athlete_id: MATE, status: 'paid', total: 80, created_at: daysAgo(2) },
    ];
    answer = (q) => {
      if (q.table === 'academy_billing') return { data: [
        { athlete_id: 't1', status: 'link_sent', monthly_amount_ils: 350, link_sent_at: daysAgo(10) },
        { athlete_id: 't2', status: 'failed', monthly_amount_ils: 350, failed_at: daysAgo(1) },
      ] };
      if (q.table === 'store_orders') return { data: store };
      if (q.table === 'podium_rounds') return { data: [{ id: 'r1', title: 'פודיום דצמבר', budget: 100, opens_at: daysAgo(10), locks_at: new Date().toISOString() }] };
      if (q.table === 'podium_orders') return { data: [{
        id: 'po1', round_id: 'r1', athlete_id: ME, label: '', submitted_at: daysAgo(1), approval: 'pending', budget: null,
        updated_at: daysAgo(1), podium_order_items: [{ product_id: 'p1', quantity: 1 }],
      }] };
      if (q.table === 'athletes') return { data: [{ id: ME, name: 'אני ראשון' }, { id: MATE, name: 'חבר שני' }] };
      return { data: [] };
    };
    const full = await ok(await GET(req('/api/admin/finance')));
    expect(full.todo.map((g: { kind: string }) => g.kind).sort()).toEqual(['go_failed', 'go_links', 'podium_pending', 'store_undelivered', 'store_unpaid']);
    expect(full.todoCount).toBe(5);
    expect(full.allClosed).toBe(false);
    expectIosContract('admin.finance', full);

    roster = [];
    answer = () => ({ data: [] });
    const empty = await ok(await GET(req('/api/admin/finance?month=2026-11')));
    expect(empty).toMatchObject({ month: '2026-11', todo: [], todoCount: 0, allClosed: true, changePct: null });
    expectIosContract('admin.finance', empty);

    answer = (q) => (q.table === 'academy_billing' ? { error: { code: '42P01' } } : { data: [] });
    const noAcademy = await ok(await GET(req('/api/admin/finance')));
    expect(noAcademy.streams.academy.tableMissing).toBe(true);
    expectIosContract('admin.finance', noAcademy);
  });

  it('GET /api/admin/overview — counts, a not-migrated count (null), PostHog on and off', async () => {
    const { GET } = await import('@/app/api/admin/overview/route');
    caller = coach;
    const counts = (q: Q): A => {
      if (q.table === 'signup_requests') return { data: [{ id: 's1', created_at: '2026-11-20T10:00:00Z', athlete_id: null, source: 'public-form' }, { id: 's2', created_at: '2026-11-21T10:00:00Z', athlete_id: null, source: 'public-form' }] };
      if (q.table === 'feedback') return { count: 1 };
      if (q.table === 'athletes') return q.head ? { count: 3 } : { data: [{ id: ME }, { id: MATE }] };
      if (q.table === 'weekly_plans') return { count: 1 };
      if (q.table === 'groups') return { count: 3 };
      if (q.table === 'workout_deliveries') return { count: filtered(q, 'eq', 'status') ? 9 : 10 };
      if (q.table === 'app_settings') return { data: [{ key: 'maintenance_mode', value: 'off' }] };
      if (q.table === 'athlete_activities') return q.head ? { count: 4 } : { data: [{ athlete_id: ME, start_time: new Date().toISOString().slice(0, 19), distance: 8000 }] };
      return { data: [] };
    };
    answer = counts;
    const body = await ok(await GET(req('/api/admin/overview')));
    expect(body.attention).toMatchObject({ pendingRegistrations: 2, openReports: 1, unfinishedOnboarding: 3, nextWeekPublished: true });
    expect(body.club).toMatchObject({ athleteCount: 2, groupCount: 3, deliverySuccessRate: 90 });
    expect(body.week.appOpeners).toBeNull();
    expectIosContract('admin.overview', body);

    opens = [{ athleteId: ME, day: new Date().toISOString().slice(0, 10) }];
    answer = (q) => {
      if (q.table === 'signup_requests') return { error: { code: '42P01' } };
      if (q.table === 'athletes' && q.head) return { error: { code: '42703' } };
      if (q.table === 'workout_deliveries') return { count: 0 };
      return counts(q);
    };
    const partial = await ok(await GET(req('/api/admin/overview')));
    expect(partial.attention).toMatchObject({ pendingRegistrations: null, unfinishedOnboarding: null });
    expect(partial.club.deliverySuccessRate).toBeNull();
    expect(partial.week.appOpeners).toEqual(expect.objectContaining({ now: expect.any(Number), prev: expect.any(Number) }));
    expectIosContract('admin.overview', partial);

    // Every read failing: all null, still what the app decodes.
    answer = () => ({ error: { code: '57014' } });
    const down = await ok(await GET(req('/api/admin/overview')));
    expect(down).toMatchObject({ week: null, club: { athleteCount: null, groupCount: null }, attention: { openReports: null, nextWeekPublished: null } });
    expectIosContract('admin.overview', down);
  });

  describe('GET /api/activities/analysis → linked', () => {
    // A 10 km run 06:00–06:45:30 (stored wall clock), no trace, no start point (no weather call).
    const ROW = { id: ACT, athlete_id: ME, start_time: '2026-11-19T06:00:00+00:00', distance: 10000, duration: 2730, average_pace: 273,
      start_lat: null, start_lng: null, laps: null, executed_workout: null };
    const call = async (sameDay: unknown[]) => {
      answer = (q) => {
        if (q.table === 'athlete_activities' && q.single) return { data: q.select.includes('executed_workout') ? ROW : { training_effect: null } };
        if (q.table === 'athlete_activities' && q.select === 'id, start_time, distance, duration') return { data: sameDay };
        if (q.table === 'athletes') return { data: { group_id: null } };
        return { data: [] };
      };
      const { GET } = await import('@/app/api/activities/analysis/route');
      return ok(await GET(req(`/api/activities/analysis?activityId=${ACT}`)));
    };

    it('a cool-down after, a warm-up before, and none', async () => {
      const after = await call([{ id: 'cd', start_time: '2026-11-19T06:50:00+00:00', distance: 2040, duration: 720 }]);
      expect(after.linked).toEqual({ id: 'cd', start: '06:50', km: 2, after: true });
      expectIosContract('activities.analysis', after);
      expectIosContract('activities.analysis.linked', after);

      const before = await call([{ id: 'wu', start_time: '2026-11-19T05:30:00+00:00', distance: 3150, duration: 1200 }]);
      expect(before.linked).toEqual({ id: 'wu', start: '05:30', km: 3.2, after: false });
      expectIosContract('activities.analysis.linked', before);

      // Too long to be a warm-up, and an unrelated evening run: neither is linked.
      const none = await call([
        { id: 'long', start_time: '2026-11-19T06:50:00+00:00', distance: 8000, duration: 2400 },
        { id: 'pm', start_time: '2026-11-19T18:00:00+00:00', distance: 3000, duration: 900 },
      ]);
      expect(none.linked).toBeNull();
      expectIosContract('activities.analysis.linked', none);
    });
  });

  describe('GET /api/activities/details → repTarget + qualityName', () => {
    const ROW = {
      id: ACT, athlete_id: ME, source: 'garmin', strava_activity_id: null, garmin_activity_id: 987,
      activity_name: 'אינטרוולים', activity_type: 'running', start_time: '2026-11-19T06:10:00+00:00',
      distance: 9000, duration: 2700, moving_duration: 2700, average_pace: 300, average_hr: 150, max_hr: 170,
      calories: 600, elevation_gain: 5, start_lat: 32.1, start_lng: 34.8, avg_cadence: 172, avg_stride_length: 1.1,
      vo2max: 55, lap_count: 2, location_name: 'תל אביב', perceived_rpe: null, perceived_feel: null,
      gps_points: [{ lat: 32.1, lng: 34.8 }, { lat: 32.101, lng: 34.801 }], laps: null, splits: null, has_polyline: true,
      athletes: { name: 'אני', avatar_url: null }, shoes: null,
    };
    // 5 × 1000 m with the club's pack notation on the work step.
    const REPS = { steps: [
      { stepIndex: 0, intensity: 'WARMUP', distanceM: 2000 },
      { stepIndex: 1, iterations: 5, repeatFrom: 2 },
      { stepIndex: 2, intensity: 'INTERVAL', distanceM: 1000, notes: '3:15 (3:25) ((3:35))', repeatFrom: 1 },
      { stepIndex: 3, intensity: 'RECOVERY', distanceM: 400 },
    ] };
    const call = async (executed: unknown) => {
      answer = (q) => {
        if (q.table === 'athlete_activities' && q.select.includes('gps_points')) return { data: ROW };
        if (q.table === 'athlete_activities' && q.select.trim() === 'executed_workout') return { data: { executed_workout: executed } };
        if (q.table === 'athletes') return { data: { approved: true, group_id: null } };
        return { data: [] };
      };
      const { GET } = await import('@/app/api/activities/details/route');
      return ok(await GET(req(`/api/activities/details?activityId=${ACT}`)));
    };

    it('reps against the pack target with the session name, and a run without a target', async () => {
      qualityMap = new Map([[ACT, 'אינטרוולים 5×1000']]);
      const reps = await call(REPS);
      // No pack on the athlete row → pack 2's pace (3:25 = 205 s/km).
      expect(reps.repTarget).toEqual({ pace: 205, min: 195, max: 215, meters: 1000, reps: 5 });
      expect(reps.qualityName).toBe('אינטרוולים 5×1000');
      expectIosContract('activities.details', reps);
      expectIosContract('activities.details.rep-target', reps);

      qualityMap = new Map();
      const easy = await call(null);
      expect(easy).toMatchObject({ repTarget: null, qualityName: null });
      expectIosContract('activities.details.rep-target', easy);
    });
  });

  it('GET /api/onboarding — no athlete row, the admin, a runner part-way, before migration 078', async () => {
    const { GET } = await import('@/app/api/onboarding/route');
    session = { athleteId: null, role: 'coach' };
    const none = await ok(await GET(req('/api/onboarding')));
    expect(none).toEqual({ applicable: false });
    expectIosContract('onboarding', none);
    session = { athleteId: ME, role: 'admin' };
    expectIosContract('onboarding', await ok(await GET(req('/api/onboarding'))));

    session = { athleteId: ME, role: 'runner' };
    const athlete = {
      id: ME, garmin_auth: true, strava_auth: false, data_source: 'garmin', avatar_url: null, phone: '0500000000',
      birth_date: null, gender: 'female', shirt_size: 'M', shoe_size: null, group_id: 'g2', active_shoe_id: null, is_academy: false,
      created_at: '2026-11-01T08:00:00Z', onboarding_tour_seen_at: '2026-11-01T08:05:00Z', onboarding_completed_at: null,
    };
    let preMigration = false;
    answer = (q) => {
      if (q.table === 'push_subscriptions') return { count: 0 };
      if (q.table === 'groups') return { data: { name: 'דבוקה 2' } };
      if (q.table === 'athletes' && q.select.includes('phone_app_opened_at')) return { data: { phone_app_opened_at: null, first_seen_at: '2026-11-01T08:00:00Z', invite_token: 'tok' } };
      if (q.table === 'athletes' && q.select.includes('invite_token')) return { data: { invite_token: 'tok' } };
      if (q.table === 'athletes') {
        if (preMigration && q.select.includes('onboarding_tour_seen_at')) return { error: { code: '42703' } };
        return { data: athlete };
      }
      return { data: [] };
    };
    const partWay = await ok(await GET(req('/api/onboarding')));
    expect(partWay).toMatchObject({ applicable: true, migrated: true, tourSeen: true, completed: false, allDone: false });
    expect(partWay.tasks.length).toBeGreaterThan(0);
    expect(partWay.nextKey).not.toBeNull();
    expect(partWay.phoneApp.link).toEqual(expect.any(String));
    expectIosContract('onboarding', partWay);

    preMigration = true;
    const old = await ok(await GET(req('/api/onboarding')));
    expect(old).toMatchObject({ applicable: true, migrated: false, tourSeen: true, tourSeenAt: null, completedAt: null });
    expectIosContract('onboarding', old);
  });

  it('POST /api/onboarding — mark completed, mark the tour seen, both, and the super user reset', async () => {
    const { POST } = await import('@/app/api/onboarding/route');
    const post = (body: unknown) => POST(new Request('http://x/api/onboarding', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }));
    session = { athleteId: ME, role: 'runner', isSuperUser: false };
    answer = () => ({ data: null });
    const done = await ok(await post({ markCompleted: true }));
    expect(done).toEqual({ ok: true, onboarding_completed_at: expect.any(String) });
    expectIosContract('onboarding.mark', done);
    expectIosContract('onboarding.mark', await ok(await post({ markTourSeen: true })));
    expectIosContract('onboarding.mark', await ok(await post({ markTourSeen: true, markCompleted: true })));
    expect((await post({})).status).toBe(400);
    session = { athleteId: ME, role: 'runner', isSuperUser: true };
    const reset = await ok(await post({ resetForTest: true }));
    expect(reset).toEqual({ ok: true, reset: true });
    expectIosContract('onboarding.mark', reset);
    session = { athleteId: null, role: 'coach' };
    expect((await post({ markCompleted: true })).status).toBe(403);
  });

  it('GET /api/groups/leaderboard — packs with runs, an opted-out member, an empty club', async () => {
    const { GET } = await import('@/app/api/groups/leaderboard/route');
    const now = new Date().toISOString().slice(0, 19);
    answer = (q) => {
      if (q.table === 'athletes') return { data: [
        { id: ME, name: 'אני', group_id: 'g1', gender: 'female', status: 'active' },
        { id: MATE, name: 'חבר', group_id: 'g1', gender: 'male', status: 'active' },
        { id: 'x3', name: 'בלי דבוקה', group_id: null, gender: null, status: 'active' },
      ] };
      if (q.table === 'athlete_activities') return { data: [
        { athlete_id: ME, distance: 8000, duration: 2400, start_time: now },
        { athlete_id: ME, distance: 5000, duration: 1500, start_time: now },
        { athlete_id: MATE, distance: 12000, duration: 3600, start_time: now },
      ] };
      if (q.table === 'event_registrations') return { data: [{ athlete_id: ME }] };
      return { data: [] };
    };
    history = [{ athlete_id: ME, activity_type: 'running', distance: 8000, duration: 2400, start_time: now }];
    optedOut = new Set([MATE]);
    const body = await ok(await GET(req('/api/groups/leaderboard')));
    const pack = body.groupLeaderboards.g1 as Array<{ id: string; runs: number; distanceKm: number }>;
    expect(pack.map((e) => e.id)).toEqual([ME, MATE]);       // most km first; opted-out MATE stays in the pack
    expect(pack.reduce((s, e) => s + e.runs, 0)).toBe(3);    // the pack's runs this week
    expect(body.leaderboard.map((e: { id: string }) => e.id)).toEqual([ME]);
    expectIosContract('groups.leaderboard', body);
    for (const rows of Object.values(body.groupLeaderboards)) {
      for (const row of rows as unknown[]) expect(validate({ $ref: '#/$defs/LeaderboardEntry' }, row, IOS_CONTRACT.$defs)).toEqual([]);
    }

    answer = () => ({ data: [] });
    const empty = await ok(await GET(req('/api/groups/leaderboard')));
    expect(empty.groupLeaderboards).toEqual({});
    expectIosContract('groups.leaderboard', empty);
  });
});
