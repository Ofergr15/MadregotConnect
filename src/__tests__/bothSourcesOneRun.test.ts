// A member with Garmin AND Strava: one run is one row, one card and one round of messages, whichever
// of the two real syncs brings it first. Both routes run here against one in-memory database.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import schema from '@/lib/supabase/expected-schema.json';

type Row = Record<string, any>;
// Garmin's times carry no zone ("2026-12-24T06:00:00"); the server, and so this file, reads them as UTC.
const h = vi.hoisted(() => (process.env.TZ = 'UTC', {
  db: null as any, strava: [] as any[], garmin: [] as any[], listError: null as null | Error,
  enrich: null as null | ((t: any) => void), enriched: 0, profile: 0,
  teammates: vi.fn(async (_a: any) => 0), feedback: vi.fn(async (_a: any) => undefined), shoes: vi.fn(async () => undefined),
  badges: vi.fn(async (..._a: any[]) => ({ awarded: [] })), challenges: vi.fn(async (..._a: any[]) => ({ awarded: [] })), records: vi.fn(async (..._a: any[]) => undefined),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 't', refresh_token: 'r', expires_at: 9e9 }), encrypt: () => 'x' }));
vi.mock('@/lib/strava/client', () => ({ StravaClient: class { async getAllActivities() { if (h.listError) throw h.listError; return h.strava.map((a) => ({ ...a })); } } }));
vi.mock('@/lib/strava/enrich', () => ({
  enrichStravaActivity: async (_s: unknown, _c: unknown, t: unknown) => { h.enriched++; h.enrich?.(t); return null; },
  getValidStravaToken: async () => 'token', isMissingColumnError: () => false, needsStravaEnrich: () => false,
}));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class {
  async getActivities() { return h.garmin; }
  async getActivityFull() { return { summaryDTO: {} }; }
  async getActivityTrace() { return { gpsPoints: [], stream: null }; }
  async getActivitySplits() { return []; }
  async getActivityWorkout() { return null; }
} }));
vi.mock('@/lib/garmin/stream-store', () => ({ saveActivityStream: async () => true, activitiesWithStreams: async () => new Set() }));
vi.mock('@/lib/youth/no-gps-store', () => ({ youthGpsStoreGuard: async () => () => false, omitStoredGps: (r: unknown) => r }));
vi.mock('@/lib/activities/strength-sync', () => ({ syncStravaStrength: async () => 0, syncGarminStrength: async () => ({ inserted: 0, upgraded: 0, setsFetched: 0 }) }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ matchAthleteActivities: async () => ({ matched: 0, plans: 0 }) }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: h.badges }));
vi.mock('@/lib/challenges/engine', () => ({ checkAndAwardChallenges: h.challenges }));
vi.mock('@/lib/prs/new-record-alert', () => ({ notifyNewRecords: h.records }));
vi.mock('@/lib/push', () => ({ notifyTeammatesOfActivity: h.teammates, notifyAthlete: vi.fn() }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: h.feedback }));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: h.shoes }));
vi.mock('@/lib/providers/profile', () => ({
  fillMissingProfileFields: async () => { h.profile++; return []; }, stravaProfileFields: async () => ({}), garminProfileFields: async () => ({}),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }), resolveVerifiedCaller: async () => ({ denied: null }) }));

const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');
const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');

const ATH = 'ath-1';
const post = (body: object) => new Request('http://internal/x', { method: 'POST', body: JSON.stringify(body) });
const fromStrava = async (extra: object = { recentOnly: true, secondSource: true }) => (await runStravaSyncRequest(post({ athleteId: ATH, ...extra }))).json();
const fromGarmin = async () => (await runSyncRequest(post({ athleteId: ATH }))).json();

const at = (hoursAgo: number, shiftS = 0) => new Date(Date.now() - hoursAgo * 3_600_000 + shiftS * 1000).toISOString().slice(0, 19);
const stravaRun = (hoursAgo: number, o: { shiftS?: number; km?: number; id?: number; min?: number } = {}): Row => ({
  id: o.id ?? 9001, name: 'Run', type: 'Run', start_date_local: `${at(hoursAgo, o.shiftS)}Z`, distance: (o.km ?? 10) * 1000,
  moving_time: (o.min ?? 50) * 60, elapsed_time: (o.min ?? 50) * 60 + 20, map: {},
});
const garminRun = (hoursAgo: number): Row => ({
  activityId: 555, activityName: 'Watch', activityType: 'running', startTimeLocal: at(hoursAgo), distance: 10_000, duration: 3_010, lapCount: 1,
  workoutId: null, calories: null, averageHR: 150, maxHR: 170, elevationGain: 10,
});
/** Every column the migrations give the table, so neither sync loses one to the fake. */
const columns = (table: 'athletes' | 'athlete_activities') => ['id', 'created_at', ...Object.keys((schema as Record<string, any>)['tables'][table].columns)];
const rows = (): Row[] => h.db.tables.athlete_activities;
/** The feed trigger writes one card per INSERTED row; an update writes none. */
const inserts = () => rows().length;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.strava = []; h.garmin = []; h.listError = null; h.enrich = null; h.enriched = 0; h.profile = 0;
  h.db = createMemoryDb({
    schema: { athletes: columns('athletes'), athlete_activities: columns('athlete_activities') },
    unique: { athlete_activities: [['athlete_id', 'garmin_activity_id']] },
    defaults: { athlete_activities: () => ({ source: 'garmin' }) }, // the column's default
  });
  h.db.tables.athletes.push({ id: ATH, name: 'A', status: 'active', strava_auth: 'x', garmin_auth: { email: 'x' }, data_source: 'garmin', active_shoe_id: 'shoe', approved: true, coach_id: null });
});

// The same run as the two services report it: start and distance a little apart.
const APART: Array<[string, { shiftS?: number; km?: number }]> = [
  ['identical', {}],
  ['starts 40 seconds later', { shiftS: 40 }],
  ['3% longer', { km: 10.3 }],
  ['starts 90 seconds earlier and 4% shorter', { shiftS: -90, km: 9.6 }],
  ['same clock, distance corrected by 15% (treadmill)', { km: 11.5 }],
];

describe.each(APART)('one run, both services: %s', (_n, diff) => {
  it('Garmin first: the Strava copy is left out and nobody hears again', async () => {
    h.garmin = [garminRun(3)]; h.strava = [stravaRun(3, diff)];
    expect((await fromGarmin()).synced).toBe(1);
    expect(h.teammates).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    const s = await fromStrava();
    await fromStrava();
    expect(s.synced).toBe(0);
    expect(inserts()).toBe(1);
    expect(rows()[0]).toMatchObject({ source: 'garmin', garmin_activity_id: 555 });
    for (const f of [h.teammates, h.feedback, h.badges, h.challenges, h.records, h.shoes]) expect(f).not.toHaveBeenCalled();
  });

  it('Strava first: Garmin completes the same row and nobody hears again', async () => {
    h.garmin = [garminRun(3)]; h.strava = [stravaRun(3, diff)];
    expect((await fromStrava()).synced).toBe(1);
    expect(h.teammates).toHaveBeenCalledTimes(1);
    expect(h.feedback).toHaveBeenCalledTimes(1);
    const id = rows()[0].id;
    vi.clearAllMocks();
    expect((await fromGarmin()).synced).toBe(0);
    await fromStrava();
    await fromGarmin();
    expect(inserts()).toBe(1);
    expect(rows()[0]).toMatchObject({ id, source: 'garmin', garmin_activity_id: 555, strava_activity_id: 9001 });
    // Badges, challenges and records are looked at again over the same single row; each keeps its own once-only mark.
    for (const f of [h.teammates, h.feedback]) expect(f).not.toHaveBeenCalled();
  });
});

describe('a run only Strava has', () => {
  it('two different runs of one day stay two', async () => {
    h.garmin = [garminRun(8)]; h.strava = [stravaRun(8), stravaRun(3, { id: 9002, km: 6, min: 30 })];
    await fromGarmin();
    expect((await fromStrava()).synced).toBe(1);
    expect(inserts()).toBe(2);
  });

  it('found late: stored at its own time, nobody asked or told, awards recorded without a post', async () => {
    h.strava = [stravaRun(5 * 24)];
    expect((await fromStrava()).synced).toBe(1);
    expect(rows()[0].start_time.slice(0, 10)).toBe(at(5 * 24).slice(0, 10));
    expect(h.feedback).not.toHaveBeenCalled();
    expect(h.shoes).not.toHaveBeenCalled();
    expect(h.records).not.toHaveBeenCalled();
    expect(h.badges).toHaveBeenCalledWith(ATH, { privateCard: false, quiet: true });
    expect(h.challenges).toHaveBeenCalledWith(ATH, { privateCard: false, quiet: true });
  });

  it('found late through a Strava notification (no second source named): just as quiet', async () => {
    h.strava = [stravaRun(5 * 24)];
    expect((await fromStrava({})).synced).toBe(1);
    for (const f of [h.feedback, h.shoes, h.records]) expect(f).not.toHaveBeenCalled();
    expect(h.badges).toHaveBeenCalledWith(ATH, { privateCard: false, quiet: true });
    expect(h.challenges).toHaveBeenCalledWith(ATH, { privateCard: false, quiet: true });
  });

  it('ended within the day, through a Strava notification: awards are told as before', async () => {
    h.strava = [stravaRun(20)];
    await fromStrava({});
    expect(h.records).toHaveBeenCalledTimes(1);
    expect(h.badges).toHaveBeenCalledWith(ATH, { privateCard: false });
  });

  it('an old one beside today\'s: the question is about today, and awards are posted as usual', async () => {
    h.strava = [stravaRun(5 * 24), stravaRun(3, { id: 9002 })];
    await fromStrava();
    expect(h.feedback).toHaveBeenCalledWith({ athleteId: ATH, dateStr: at(3).slice(0, 10) });
    expect(h.badges).toHaveBeenCalledWith(ATH, { privateCard: false });
  });
});

describe('what a poll costs', () => {
  it('no profile request on a poll; one on a full sync', async () => {
    await fromStrava({ recentOnly: true });
    expect(h.profile).toBe(0);
    await fromStrava({});
    expect(h.profile).toBe(1);
  });

  it('laps for three runs a visit, and none after a 429', async () => {
    h.strava = Array.from({ length: 6 }, (_, i) => stravaRun(30 + i * 24, { id: 9100 + i }));
    await fromStrava();
    expect(h.enriched).toBe(3);

    h.db.tables.athlete_activities.length = 0; h.enriched = 0;
    h.enrich = (t) => t.onRateLimited();
    const body = await fromStrava();
    expect(h.enriched).toBe(1);
    expect(body.synced).toBe(6); // the runs themselves are all stored
    expect(body.results[0].rateLimited).toBe(true);
  });

  it('429 on the list: said in the answer, credential not marked', async () => {
    h.listError = Object.assign(new Error('Strava API error: 429'), { status: 429 });
    const body = await fromStrava();
    expect(body.results[0]).toMatchObject({ synced: 0, rateLimited: true });
    expect(h.db.tables.athletes[0].strava_auth_failed_at ?? null).toBeNull();
  });
});
