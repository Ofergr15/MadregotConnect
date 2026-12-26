import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';
import { clearHiddenAreas } from '@/lib/privacy/hidden-areas';

/**
 * ROLE-AUDIT S2, by id: a run its author marked "רק אני" (feed_items.visibility = 'private')
 * reads as not there to a teammate on every route that serves it by activity id — run detail,
 * stream, analysis, kudos (read and give) — and in run search. The author, staff and the super
 * user still get it. The real handlers run against a fake Supabase client; only the verified
 * caller and the DB are faked. Synthetic data only.
 */

type Op = [string, ...unknown[]];
type Q = { table: string; ops: Op[] };
const log: Q[] = [];

const OWNER = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const COACH = '33333333-3333-4333-8333-333333333333';
const ACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FEED_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const ROW = {
  id: ACT_ID, athlete_id: OWNER, source: 'garmin', strava_activity_id: null, garmin_activity_id: 987,
  activity_name: 'ריצה פרטית', activity_type: 'running', start_time: new Date(Date.now() - 86_400_000).toISOString(),
  distance: 2000, duration: 600, moving_duration: 600, average_pace: 300, average_hr: 150, max_hr: 170,
  calories: 150, elevation_gain: 5, start_lat: 32.1, start_lng: 34.8, avg_cadence: 172, avg_stride_length: 1.1,
  vo2max: 55, lap_count: 2, location_name: 'תל אביב', perceived_rpe: null, perceived_feel: null,
  gps_points: [{ lat: 32.1, lng: 34.8 }, { lat: 32.101, lng: 34.801 }],
  laps: [{ distance: 1000, duration: 300, averageHR: 148 }, { distance: 1000, duration: 300, averageHR: 152 }],
  splits: null, has_polyline: true, elapsed_duration: 640, workout_title: 'ריצה פרטית', executed_workout: null,
  athletes: { name: 'הבעלים', avatar_url: null }, shoes: null,
};
const SERIES = { t: [0, 300, 600], d: [0, 1000, 2000], hr: [140, 150, 160] };

let visibility: string = 'private';
let feedReadFails = false;
let areaCut = false;

function answer(q: Q): { data: unknown; error: unknown } {
  const sel = String(q.ops.find(([m]) => m === 'select')?.[1] ?? '');
  const single = q.ops.some(([m]) => m === 'maybeSingle' || m === 'single');
  if (q.table === 'athlete_activities') {
    if (sel.includes('activity_name') && !single) return { data: [ROW], error: null }; // search
    if (sel.trim() === 'executed_workout' || sel.trim() === 'training_effect') return { data: null, error: null };
    if (single) return { data: ROW, error: null };
    return { data: [], error: null };
  }
  if (q.table === 'feed_items') {
    if (sel.includes('visibility')) {
      if (feedReadFails) return { data: null, error: { message: 'boom' } };
      return { data: [{ activity_id: ACT_ID, visibility, payload: null, deleted_at: null }], error: null };
    }
    if (sel.includes('author_athlete_id')) return { data: { id: FEED_ID, author_athlete_id: OWNER }, error: null };
    if (sel.includes('like_count')) return { data: { like_count: 0, comment_count: 0 }, error: null };
    return { data: [], error: null };
  }
  if (q.table === 'feature_enablements') {
    return { data: areaCut ? [{ feature: 'route_area_cut', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true }] : [], error: null };
  }
  if (q.table === 'activity_streams') {
    return { data: { activity_id: ACT_ID, series: SERIES, sample_count: 3, interval_sec: 1, metrics: ['hr'], laps: null }, error: null };
  }
  if (q.table === 'athletes') {
    if (single) return { data: { approved: true, group_id: null }, error: null };
    return { data: [{ id: OWNER, name: 'הבעלים' }, { id: MATE, name: 'חבר' }], error: null };
  }
  return { data: single ? null : [], error: null };
}

function builder(table: string) {
  const q: Q = { table, ops: [] };
  log.push(q);
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'in', 'is', 'or', 'gt', 'gte', 'lt', 'lte', 'order', 'limit', 'not', 'ilike', 'upsert', 'insert']) {
    b[m] = (...args: unknown[]) => { q.ops.push([m, ...args]); return b; };
  }
  b.maybeSingle = async () => { q.ops.push(['maybeSingle']); return answer(q); };
  b.single = async () => { q.ops.push(['single']); return answer(q); };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer(q)).then(res, rej);
  return b;
}
const db = { from: (t: string) => builder(t), storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) } };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean };
let caller: Caller = { athleteId: MATE, isStaff: false, isSuperUser: false };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  mayActFor: (c: Caller, id: string | null) => !!c.isStaff || !!c.isSuperUser || (!!id && c.athleteId === id),
}));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({
  ...(await orig<typeof import('@/lib/athletes/test-accounts')>()),
  hiddenFromCaller: async () => false,
  testAccountIds: async () => new Set<string>(),
}));
vi.mock('@/lib/athletes/test-caller-scope', async (orig) => ({
  ...(await orig<typeof import('@/lib/athletes/test-caller-scope')>()),
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>() }),
}));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  isPendingAthlete: async () => false,
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/feed/notify', () => ({ notifyFeedInteraction: async () => {} }));
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => { void Promise.resolve().then(fn).catch(() => {}); },
}));

const details = await import('@/app/api/activities/details/route');
const stream = await import('@/app/api/activities/stream/route');
const analysis = await import('@/app/api/activities/analysis/route');
const kudos = await import('@/app/api/activities/[id]/kudos/route');
const { searchRuns } = await import('@/lib/search/runs');

const req = (path: string, init?: RequestInit) => new Request(`http://x${path}`, { ...init, headers: { authorization: 'Bearer t', 'content-type': 'application/json' } });
const getDetails = () => details.GET(req(`/api/activities/details?activityId=${ACT_ID}`));
const getStream = () => stream.GET(req(`/api/activities/stream?activityId=${ACT_ID}`));
const getAnalysis = () => analysis.GET(req(`/api/activities/analysis?activityId=${ACT_ID}`));
const params = { params: Promise.resolve({ id: ACT_ID }) };
const getKudos = () => kudos.GET(req(`/api/activities/${ACT_ID}/kudos`), params);
const giveKudos = (athleteId: string) => kudos.POST(req(`/api/activities/${ACT_ID}/kudos`, { method: 'POST', body: JSON.stringify({ athleteId }) }), params);
const searchHits = async () => (await searchRuns(db as never, 'פרטית', caller)).runs.map((r) => r.id);
const kudosWrites = () => log.filter((q) => q.table === 'feed_likes' && q.ops.some(([m]) => m === 'upsert'));

const as = (c: Partial<Caller>) => { caller = { athleteId: null, isStaff: false, isSuperUser: false, ...c }; };

beforeEach(() => {
  log.length = 0;
  visibility = 'private';
  feedReadFails = false;
  as({ athleteId: MATE });
});

describe('S2 by id: a teammate gets 404 for a run marked "רק אני"', () => {
  it('details, stream and analysis', async () => {
    for (const res of [await getDetails(), await getStream(), await getAnalysis()]) {
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('ריצה פרטית');
    }
  });
  it('kudos read: the empty answer, no givers', async () => {
    const res = await getKudos();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 0, givenByMe: false, givers: [] });
    expect(log.some((q) => q.table === 'feed_likes')).toBe(false);
  });
  it('kudos give: 404 as if not in the feed, nothing written', async () => {
    const res = await giveKudos(MATE);
    expect(res.status).toBe(404);
    expect(kudosWrites()).toEqual([]);
  });
  it('search does not find it', async () => {
    expect(await searchHits()).toEqual([]);
  });
  it('a failed visibility read keeps the old answer (no 404 storm); search still masks the pace', async () => {
    feedReadFails = true;
    expect((await getDetails()).status).toBe(200);
    expect((await getStream()).status).toBe(200);
    const runs = (await searchRuns(db as never, 'פרטית', caller)).runs;
    expect(runs.map((r) => [r.id, r.pace])).toEqual([[ACT_ID, null]]);
  });
  it('the same failed read with route_area_cut on: not there for a teammate, still there for the author', async () => {
    vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40));
    clearHiddenAreas();
    areaCut = true;
    feedReadFails = true;
    for (const res of [await getDetails(), await getStream(), await getAnalysis()]) expect(res.status).toBe(404);
    as({ athleteId: OWNER });
    expect((await getDetails()).status).toBe(200);
    as({ athleteId: MATE });
    feedReadFails = false;
    visibility = 'club';
    expect((await getDetails()).status).toBe(200);
    clearHiddenAreas();
    areaCut = false;
    feedReadFails = true;
    expect((await getDetails()).status, 'switch off: as before').toBe(200);
    vi.unstubAllEnvs();
  });
});

describe('S2 by id: the author, staff and the super user still get it', () => {
  for (const [who, c] of [
    ['author', { athleteId: OWNER }],
    ['staff', { athleteId: COACH, isStaff: true }],
    ['super user', { athleteId: null, isSuperUser: true }],
  ] as const) {
    it(`${who}: details, stream, analysis, kudos, search`, async () => {
      as(c);
      expect((await getDetails()).status).toBe(200);
      expect((await getStream()).status).toBe(200);
      expect((await getAnalysis()).status).not.toBe(404);
      expect((await getKudos()).status).toBe(200);
      expect(log.some((q) => q.table === 'feed_likes')).toBe(true);
      expect(await searchHits()).toEqual([ACT_ID]);
    });
  }
  it('the author and staff never pay the visibility read on the by-id routes', async () => {
    as({ athleteId: OWNER });
    await getDetails();
    await getStream();
    expect(log.some((q) => q.table === 'feed_items' && String(q.ops.find(([m]) => m === 'select')?.[1]).includes('visibility'))).toBe(false);
  });
  it('the author may still give kudos to their own private run', async () => {
    as({ athleteId: OWNER });
    expect((await giveKudos(OWNER)).status).not.toBe(404);
  });
});

describe('a club or pack run is unchanged for a teammate', () => {
  for (const v of ['club', 'group']) {
    it(`visibility '${v}': details, stream, kudos and search answer as before`, async () => {
      visibility = v;
      expect((await getDetails()).status).toBe(200);
      expect((await getStream()).status).toBe(200);
      expect((await getAnalysis()).status).not.toBe(404);
      expect((await getKudos()).status).toBe(200);
      expect(log.some((q) => q.table === 'feed_likes')).toBe(true);
      expect(await searchHits()).toEqual([ACT_ID]);
    });
  }
});
