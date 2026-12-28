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

vi.mock('@/lib/athletes/test-caller-scope', () => ({
  // Not what these tests are about: no test-account caller here (App Review gate, test-caller-scope).
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }),
  isTestCaller: async () => false,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      let updated: Record<string, unknown> | null = null;
      const eqs: Array<[string, unknown]> = [];
      const rows = () => (tables[table] ?? []) as Record<string, unknown>[];
      // A single-row read honours .eq() on the columns the fake row has (app_settings by key).
      const one = () => rows().find((r) => eqs.every(([k, v]) => !(k in r) || r[k] === v)) ?? null;
      const first = () => (updated && one() ? { ...one(), ...updated } : one());
      const c: any = {};
      for (const m of ['select', 'neq', 'gt', 'gte', 'lt', 'not', 'is', 'in', 'or', 'order', 'limit', 'range', 'upsert', 'delete']) c[m] = () => c;
      c.eq = (k: string, v: unknown) => { eqs.push([k, v]); return c; };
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
vi.mock('@/lib/athletes/test-accounts', () => ({ hiddenFromCaller: async () => false, testAccountIds: async () => new Set<string>() }));
// The fake answers every athletes read with the whole table, so a pending read would hide everyone.
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), pendingAthleteIds: async () => new Set<string>(), isPendingAthlete: async () => false }));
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
vi.mock('@/lib/prs/club-records-store', async (orig) => ({ ...(await orig<object>()), markClubRecordsStale: async () => {} }));
vi.mock('@/lib/records/pace-privacy', async (orig) => ({
  ...(await orig<object>()),
  athleteHidesPace: async () => hidesPace,
}));
vi.mock('@/lib/access/require-content', () => ({
  requireContentLevel: async () => ({ denied: null, user: caller, levels: { share: 3, photos: 3, messages: 3, surveys: 3, cheers: 3, circle: 3 } }),
}));
vi.mock('@/lib/auth/require-content-staff', () => ({ requireContentStaff: async () => ({ denied: null, email: 'coach@x.test', athleteId: MATE }) }));
vi.mock('@/lib/quality-session/photos-server', async (orig) => ({ ...(await orig<object>()), clubMembers: async () => [ME, MATE] }));
// stories/weekly: the reads behind the gate are its own tests; the decision itself runs for real.
let gateFacts: Record<string, unknown> = {};
vi.mock('@/lib/stories/gate', async (orig) => {
  const real = await orig<typeof import('@/lib/stories/gate')>();
  return {
    ...real,
    storyGate: async (_f: string, athleteId: string | null, opts: { isAdmin?: boolean } = {}) =>
      real.decideStoryGate({ paused: false, dbError: false, state: 'all', athleteActive: true, isTester: false, ...gateFacts, athleteId, isAdmin: !!opts.isAdmin } as never),
  };
});
vi.mock('@/lib/academy/staff-scope', async (orig) => ({
  ...(await orig<object>()),
  staffAthleteScope: async () => null,
  staffScopeSince: async () => ({ scope: null, from: new Map() }),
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
  gateFacts = {};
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
    expectIosContract('athletes.stats.year-bests', body);
  });

  it('GET /api/athletes/[id]/stats → prYear + prYearBests, own and pace-hidden', async () => {
    acts = [{ id: 'y1', activity_name: '5K', activity_type: 'running', start_time: wallDaysAgo(2), distance: 5000, duration: 1400 }];
    const { GET } = await import('@/app/api/athletes/[id]/stats/route');
    const own = await ok(await GET(req(`/api/athletes/${ME}/stats`), { params: Promise.resolve({ id: ME }) }));
    expect(Object.keys(own.prYearBests).sort()).toEqual(['10k', '5k', 'fm', 'hm']);
    expectIosContract('athletes.stats.year-bests', own);
    caller = { ...runner, athleteId: MATE };
    hidesPace = true;
    const masked = await ok(await GET(req(`/api/athletes/${ME}/stats`), { params: Promise.resolve({ id: ME }) }));
    expect(masked.prsPaceHidden).toBe(true);
    expect(masked.prYearBests['5k']).toBeNull();
    expectIosContract('athletes.stats.year-bests', masked);
  });

  it('GET /api/club/records?view=buckets — the stored snapshot, a pace-hider dropped', async () => {
    const entry = (athleteId: string, name: string, seconds: number) => ({
      athleteId, name, groupId: 'g2', gender: 'male', seconds, date: '2026-11-20', activityId: `a-${athleteId}`, activityName: '5K',
      fromSegment: false, source: 'auto', note: null,
    });
    tables.app_settings = [{ key: 'club_records', value: JSON.stringify({
      computedAt: new Date().toISOString(), athleteCount: 2,
      buckets: [{ key: '5k', label: '5K', meters: 5000, entries: [entry(MATE, 'מהיר', 1100), entry(ME, 'אני', 1300)] }, { key: '10k', label: '10K', meters: 10000, entries: [] }],
      breaks: { '5k': {} },
    }) }];
    tables.athletes = [
      { id: ME, name: 'אני', avatar_url: null, group_id: 'g2', gender: 'male', birth_date: null, default_hidden_fields: [], leaderboard_opt_out: false, squad_compare: false, groups: null },
      { id: MATE, name: 'מהיר', avatar_url: null, group_id: 'g2', gender: 'male', birth_date: null, default_hidden_fields: ['pace'], leaderboard_opt_out: false, squad_compare: false, groups: null },
    ];
    const { GET } = await import('@/app/api/club/records/route');
    const body = await ok(await GET(req('/api/club/records?view=buckets')));
    expect(body.recomputed).toBe(false);
    expect(body.breaks).toBeUndefined();
    expect(body.tables).toBeUndefined();
    expect(body.buckets[0].entries.map((e: { athleteId: string }) => e.athleteId)).toEqual([ME]);
    expectIosContract('club.records.buckets', body);
  });

  it('GET /api/stories/weekly — open to all, a tester, an admin preview', async () => {
    const { GET } = await import('@/app/api/stories/weekly/route');
    const all = await ok(await GET(req('/api/stories/weekly')));
    expect(all).toMatchObject({ allowed: true, tester: false, preview: false, state: 'all', viewingAs: false });
    expectIosContract('stories.weekly', all);
    gateFacts = { state: 'testers', isTester: true };
    expectIosContract('stories.weekly', await ok(await GET(req('/api/stories/weekly'))));
    gateFacts = { state: 'self' };
    caller = { ...runner, isSuperUser: true };
    const preview = await ok(await GET(req('/api/stories/weekly')));
    expect(preview).toMatchObject({ preview: true, state: 'self' });
    expectIosContract('stories.weekly', preview);
    caller = runner;
    expect((await GET(req('/api/stories/weekly'))).status).toBe(404);
  });

  it('GET /api/admin/content — a message, a survey and a photos post', async () => {
    caller = staff;
    tables.feed_items = [
      { id: 'm1', body: 'אימון מחר ב־6', payload: { notificationId: 'n1' }, media: null, occurred_at: '2026-11-30T08:00:00Z', like_count: 3, comment_count: 1 },
      { id: 's1', body: 'מי מגיע?', payload: { surveyId: 'sv1' }, media: null, occurred_at: '2026-11-29T08:00:00Z', like_count: null, comment_count: null },
      { id: 'p1', body: null, payload: { kind: 'session_photos', workoutName: 'עליות', date: '2026-11-28' }, media: [{ url: 'https://x/1.jpg' }], occurred_at: '2026-11-28T08:00:00Z', like_count: 5, comment_count: 0 },
    ];
    tables.scheduled_notifications = [{ id: 'n1', survey_id: 'sv1', sent_count: 40 }];
    tables.survey_responses = [{ survey_id: 'sv1', athlete_id: ME }];
    const { GET } = await import('@/app/api/admin/content/route');
    const body = await ok(await GET(req('/api/admin/content')));
    expect(body.members).toBe(2);
    expect(body.recent.map((r: { kind: string }) => r.kind)).toEqual(['message', 'survey', 'photos']);
    expectIosContract('admin.content', body);
  });

  it('GET /api/admin/celebrations — club story, feed celebration, open survey, scheduled message', async () => {
    caller = staff;
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    tables.app_settings = [
      { key: 'club-stories', value: JSON.stringify([{ id: 'c1', title: 'ברוכים הבאים', text: 'שבוע טוב', from: '2026-11-01', until: '2099-01-01', createdAt: '2026-11-01T08:00:00Z' }]) },
      { key: 'celebration-birthday-days', value: '2' },
    ];
    tables.feed_items = [{ id: 'f1', body: 'מזל טוב', payload: { birthdayOf: ME, date: '2026-11-30' }, occurred_at: '2026-11-30T05:00:00Z' }];
    tables.feed_likes = [{ feed_item_id: 'f1' }];
    tables.surveys = [{ id: 'sv1', question_he: 'מי מגיע?', created_at: '2026-11-29T08:00:00Z', closes_at: null }];
    tables.survey_responses = [{ survey_id: 'sv1', athlete_id: ME }];
    tables.scheduled_notifications = [{ id: 'n1', title_he: 'תזכורת', body_he: null, next_run_at: soon }];
    const { GET } = await import('@/app/api/admin/celebrations/route');
    const body = await ok(await GET(req('/api/admin/celebrations')));
    expect(body.items.map((i: { source: string }) => i.source).sort()).toEqual(['club', 'feed', 'scheduled', 'survey']);
    expectIosContract('admin.celebrations', body);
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
