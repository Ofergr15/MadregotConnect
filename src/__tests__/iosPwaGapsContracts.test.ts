import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * PWA gaps (01.12): the real handlers behind the native week ring, run detail records,
 * profile needs-attention and "מחכה לך" close actions, run against their iOS contracts
 * (docs/contracts/ios-routes.json). plans.week.ring is checked in weeklyPlanContract.test.ts.
 *
 * The database is a table → rows fake; the helpers with their own tests (auth, scope,
 * pace privacy, laps, exclusions, the plan line) are stubbed so each test drives one
 * 2xx shape of the route.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';

let tables: Record<string, unknown[]> = {};
let counts: Record<string, number> = {};
let caller: Record<string, unknown> = {};
let acts: unknown[] = [];
let hidesPace = false;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let updated: Record<string, unknown> | null = null;
      const rows = () => (tables[table] ?? []) as Record<string, unknown>[];
      const first = () => (updated && rows()[0] ? { ...rows()[0], ...updated } : rows()[0] ?? null);
      const c: any = {};
      for (const m of ['select', 'eq', 'neq', 'gt', 'is', 'in', 'or', 'order', 'limit', 'range', 'upsert', 'delete']) c[m] = () => c;
      c.update = (patch: Record<string, unknown>) => { updated = patch; return c; };
      c.maybeSingle = () => Promise.resolve({ data: first(), error: null });
      c.single = () => Promise.resolve({ data: first(), error: null });
      c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows(), error: null, count: counts[table] ?? null }).then(ok, bad);
      return c;
    },
  }),
}));

vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireCallerForAthlete: async () => ({ denied: null, caller }),
  requireStaffCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: async () => acts }));
vi.mock('@/lib/athletes/test-accounts', () => ({ hiddenFromCaller: async () => false }));
vi.mock('@/lib/athletes/week-pref', () => ({ readWeekStartDay: async () => 1 }));
vi.mock('@/lib/wellness/read', () => ({ readWellnessNights: async () => [] }));
vi.mock('@/lib/week-story/server', () => ({ planBreakdownFor: async () => null }));
vi.mock('@/lib/prs/attach-laps', () => ({
  loadPrLaps: async () => new Map(),
  applyPrLaps: (x: unknown) => x,
  attachLapsForPrs: async (_db: unknown, _id: string, runs: unknown) => runs,
}));
vi.mock('@/lib/prs/overrides-store', async (orig) => ({ ...(await orig<object>()), readPrOverrides: async () => [] }));
vi.mock('@/lib/prs/exclusions-store', async (orig) => ({
  ...(await orig<object>()),
  readPrExclusions: async () => new Map(),
}));
vi.mock('@/lib/prs/club-records-store', () => ({ markClubRecordsStale: async () => {} }));
vi.mock('@/lib/records/pace-privacy', async (orig) => ({
  ...(await orig<object>()),
  athleteHidesPace: async () => hidesPace,
}));
vi.mock('@/lib/academy/staff-scope', async (orig) => ({
  ...(await orig<object>()),
  staffAthleteScope: async () => null,
}));
// pain-reports/[id]/close: the load + access decision has its own tests; this drives the shape.
let painRow: Record<string, unknown> | null = null;
vi.mock('@/app/api/pain-reports/[id]/load', async () => {
  const { createServerClient } = await import('@/lib/supabase/server');
  return { loadPain: async () => ({ res: null, db: createServerClient(), row: painRow, caller, access: 'staff' }) };
});
// strava/account-check: no real Strava, no Next cache.
vi.mock('next/cache', () => ({ unstable_cache: (fn: () => unknown) => fn, revalidateTag: () => {} }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 'a', refresh_token: 'r', expires_at: 0 }) }));
vi.mock('@/lib/strava/enrich', () => ({ getValidStravaToken: async () => 'token' }));
let stravaActivities: unknown[] = [];
vi.mock('@/lib/strava/client', () => ({
  StravaClient: class {
    async getAthlete() { return { id: 659081577, firstname: 'Strava', lastname: 'Athlete' }; }
    async getActivities() { return stravaActivities; }
  },
}));

const runner = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner', email: 'me@x.test' };
const staff = { athleteId: MATE, isStaff: true, isSuperUser: false, role: 'coach', email: 'coach@x.test' };
const req = (path: string, init?: RequestInit) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' }, ...init });
const ok = async (res: Response) => {
  expect(res.status).toBe(200);
  return res.json();
};

/** A start_time in Convention A (Israel wall clock in the UTC parts), `daysAgo` days back. */
const wallDaysAgo = (daysAgo: number) => new Date(Date.now() + 2 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 19);

beforeEach(() => {
  tables = {};
  counts = {};
  caller = runner;
  acts = [];
  hidesPace = false;
  painRow = null;
  stravaActivities = [];
});

describe('PWA gaps: real handlers fit the iOS contract', () => {
  it('GET /api/athletes/[id]/stats → planWeek', async () => {
    acts = [0, 1, 8, 9, 30].map((d, i) => ({
      id: `a${i}`, activity_name: 'Run', activity_type: 'running', start_time: wallDaysAgo(d), distance: 8000 + i * 500, duration: 2400,
    }));
    const { GET } = await import('@/app/api/athletes/[id]/stats/route');
    const body = await ok(await GET(req(`/api/athletes/${ME}/stats`), { params: Promise.resolve({ id: ME }) }));
    expect(body.planWeek.weeks).toHaveLength(10);
    expect(body.planWeek.dayRuns).toHaveLength(7);
    expectIosContract('athletes.stats.plan-week', body);
  });

  it('GET /api/athletes/[id]/records/run/[activityId] — owner, a teammate of a pace-hider, and a treadmill run', async () => {
    acts = [
      { id: 'new', activity_name: '5K', activity_type: 'running', start_time: '2026-11-20T07:00:00', distance: 5000, duration: 1400 },
      { id: 'old', activity_name: '5K', activity_type: 'running', start_time: '2026-10-01T07:00:00', distance: 5000, duration: 1500 },
      { id: 'mill', activity_name: 'Treadmill', activity_type: 'treadmill_running', start_time: '2026-11-25T07:00:00', distance: 5000, duration: 1300 },
    ];
    const { GET } = await import('@/app/api/athletes/[id]/records/run/[activityId]/route');
    const call = (activityId: string) => GET(req(`/api/athletes/${ME}/records/run/${activityId}`), { params: Promise.resolve({ id: ME, activityId }) });

    const own = await ok(await call('new'));
    expect(own.records).toContainEqual(expect.objectContaining({ bucket: '5k', seconds: 1400, current: true, instead: expect.objectContaining({ seconds: 1500, activityId: 'old' }) }));
    expectIosContract('athletes.records.run', own);

    caller = { ...runner, athleteId: MATE };
    hidesPace = true;
    const masked = await ok(await call('new'));
    expect(masked.paceHidden).toBe(true);
    expect(masked.records[0]).toMatchObject({ seconds: null, instead: null, paceHidden: true });
    expectIosContract('athletes.records.run', masked);

    const mill = await ok(await call('mill'));
    expect(mill).toEqual({ unmeasured: true, records: [], excludedFrom: [] });
    expectIosContract('athletes.records.run', mill);
  });

  it('POST + DELETE /api/athletes/prs/exclusions', async () => {
    tables.athlete_activities = [{ id: 'new' }];
    const { POST, DELETE } = await import('@/app/api/athletes/prs/exclusions/route');
    const add = await ok(await POST(req('/api/athletes/prs/exclusions', { method: 'POST', body: JSON.stringify({ athleteId: ME, activityId: 'new', bucketKey: '5k' }) })));
    expect(add).toEqual({ ok: true });
    expectIosContract('athletes.prs.exclusions.add', add);
    const remove = await ok(await DELETE(req(`/api/athletes/prs/exclusions?athleteId=${ME}&activityId=new&bucketKey=5k`, { method: 'DELETE' })));
    expectIosContract('athletes.prs.exclusions.remove', remove);
  });

  it('GET /api/push/health — a phone that received, and none at all', async () => {
    tables.push_subscriptions = [{ created_at: '2026-11-01T10:00:00Z', last_success_at: '2026-11-30T08:00:00Z' }];
    counts.scheduled_notifications = 4;
    const { GET } = await import('@/app/api/push/health/route');
    const body = await ok(await GET(req(`/api/push/health?athleteId=${ME}`)));
    expect(body).toMatchObject({ devices: 1, lastArrivedAt: '2026-11-30T08:00:00Z' });
    expectIosContract('push.health', body);
    tables.push_subscriptions = [];
    expectIosContract('push.health', await ok(await GET(req(`/api/push/health?athleteId=${ME}`))));
  });

  it('GET /api/strava/account-check — every 200 shape', async () => {
    const { GET } = await import('@/app/api/strava/account-check/route');
    const call = () => GET(req(`/api/strava/account-check?athleteId=${ME}`));

    tables.athletes = [{ id: ME, name: 'אני', strava_athlete_id: null, strava_auth: null }];
    const unlinked = await ok(await call());
    expect(unlinked).toEqual({ linked: false });
    expectIosContract('strava.account-check', unlinked);

    tables.athletes = [{ id: ME, name: 'אני', strava_athlete_id: 659081577, strava_auth: 'enc' }];
    const empty = await ok(await call());
    expect(empty).toMatchObject({ linked: true, checkable: true, placeholderName: true, hasActivities: false });
    expectIosContract('strava.account-check', empty);

    stravaActivities = [{ id: 1 }];
    expectIosContract('strava.account-check', await ok(await call()));

    caller = { ...runner, viewingAsBy: 'admin@x.test' };
    const viewAs = await ok(await call());
    expect(viewAs).toMatchObject({ linked: true, checkable: false, reason: 'view_as' });
    expectIosContract('strava.account-check', viewAs);
  });

  it('GET /api/admin/needs-you', async () => {
    caller = staff;
    tables.signup_requests = [{ id: 'r1', created_at: '2026-11-20T10:00:00Z', athlete_id: null }];
    counts.feedback = 2;
    const { GET } = await import('@/app/api/admin/needs-you/route');
    const body = await ok(await GET(req('/api/admin/needs-you')));
    expect(body).toMatchObject({ join: 1, reports: 2 });
    expectIosContract('admin.needs-you', body);
  });

  it('POST /api/pain-reports/[id]/close — open, and already closed', async () => {
    caller = staff;
    const row = {
      id: 'p1', athlete_id: ME, area: 'knee', side: 'left', severity: 5, since: '2026-11-28', effect: 'slowed', note: null,
      activity_id: null, status: 'open', resolved_by: null, created_at: '2026-11-28T10:00:00Z', edited_at: null, withdrawn_at: null,
      resolved_at: null, seen_at: null, seen_by: null, last_followup_on: null, escalated_at: null,
    };
    painRow = row;
    tables.pain_reports = [row];
    const { POST } = await import('@/app/api/pain-reports/[id]/close/route');
    const call = () => POST(req('/api/pain-reports/p1/close', { method: 'POST' }), { params: Promise.resolve({ id: 'p1' }) });
    const closed = await ok(await call());
    expect(closed.report).toMatchObject({ id: 'p1', status: 'resolved', resolvedBy: MATE });
    expectIosContract('pain-reports.close', closed);
    painRow = { ...row, status: 'resolved', resolved_by: MATE, resolved_at: '2026-11-29T10:00:00Z' };
    expectIosContract('pain-reports.close', await ok(await call()));
  });

  it('POST /api/workout-feedback/handled — some in scope, none in scope', async () => {
    caller = staff;
    tables.workout_feedback = [{ id: 'f1', athlete_id: ME, coach_reply_at: null }];
    const { POST } = await import('@/app/api/workout-feedback/handled/route');
    const call = () => POST(req('/api/workout-feedback/handled', { method: 'POST', body: JSON.stringify({ ids: ['f1'] }) }));
    const body = await ok(await call());
    expect(body).toEqual({ handled: 1 });
    expectIosContract('workout-feedback.handled', body);
    tables.workout_feedback = [];
    expectIosContract('workout-feedback.handled', await ok(await call()));
  });
});
