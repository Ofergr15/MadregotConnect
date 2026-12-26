import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const COACH = '30f056a7-c651-490e-8356-615ea9eff097';
const DANA = '00000000-0000-4000-8000-00000000da0a';
const ROY = '00000000-0000-4000-8000-0000000000e0';
const YAEL = '00000000-0000-4000-8000-0000000000a1';
const NOA = '00000000-0000-4000-8000-0000000000a2';
const KOBI = '00000000-0000-4000-8000-0000000000c0';
const G1 = '00000000-0000-4000-8000-0000000000a0';
const YG = '00000000-0000-4000-8000-0000000000b9';
const REAL = 'Roy Realmember';
const YAEL_NAME = 'Yael Youthone';
const NOA_NAME = 'Noa Youthtwo';
const KOBI_NAME = 'Kobi Coach';
const ITEM_REAL = '00000000-0000-4000-8000-00000000f000';
const ITEM_YOUTH = '00000000-0000-4000-8000-00000000f002';
const FOLDER = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';

type Row = Record<string, unknown>;
type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser?: boolean; role?: string; email?: string; canApprove?: boolean; isCoreRunner?: boolean };

const REAL_HOISTED = vi.hoisted(() => 'Roy Realmember');
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  user: { athleteId: '' as string | null, isStaff: false } as Caller,
  testIds: new Set<string>(),
  raceRunners: [] as Array<Record<string, unknown>>,
  snapshot: null as unknown,
}));

const DANA_U: Caller = { athleteId: DANA, isStaff: false, isSuperUser: false, role: 'runner', email: 'dana@x', canApprove: false, isCoreRunner: false };
const YOUTH_U: Caller = { athleteId: YAEL, isStaff: false, isSuperUser: false, role: 'u21', email: 'yael@x', canApprove: false, isCoreRunner: false };
const STAFF_U: Caller = { athleteId: KOBI, isStaff: true, isSuperUser: false, role: 'coach', email: 'kobi@x', canApprove: true, isCoreRunner: false };

// ── A PostgREST stand-in: plain rows, the filters these routes use, thenable ──
function fakeDb() {
  return {
    from(table: string) {
      let rows = [...(h.tables[table] || [])];
      let head = false;
      let lim = Infinity;
      const has = (r: Row, k: string) => Object.prototype.hasOwnProperty.call(r, k);
      const b: Record<string, unknown> = {};
      const self = () => b;
      for (const m of ['order', 'or', 'like', 'ilike', 'returns', 'filter', 'match', 'textSearch', 'overlaps', 'contains']) b[m] = self;
      b.select = (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return b; };
      b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => !has(r, k) || r[k] === v); return b; };
      b.neq = (k: string, v: unknown) => { rows = rows.filter((r) => !has(r, k) || r[k] !== v); return b; };
      b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => !has(r, k) || v.includes(r[k])); return b; };
      b.is = (k: string, v: unknown) => { rows = rows.filter((r) => !has(r, k) || (v === null ? r[k] == null : r[k] === v)); return b; };
      b.not = (k: string, op: string, v: unknown) => { if (op === 'is' && v === null) rows = rows.filter((r) => !has(r, k) || r[k] != null); return b; };
      b.gte = (k: string, v: string) => { rows = rows.filter((r) => !has(r, k) || String(r[k]) >= v); return b; };
      b.gt = (k: string, v: string) => { rows = rows.filter((r) => !has(r, k) || String(r[k]) > v); return b; };
      b.lt = (k: string, v: string) => { rows = rows.filter((r) => !has(r, k) || String(r[k]) < v); return b; };
      b.lte = (k: string, v: string) => { rows = rows.filter((r) => !has(r, k) || String(r[k]) <= v); return b; };
      b.limit = (n: number) => { lim = n; return b; };
      b.range = (a: number, z: number) => { rows = rows.slice(a, z + 1); return b; };
      b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      b.single = async () => (rows[0] ? { data: rows[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'none' } });
      b.insert = async () => ({ data: null, error: null });
      b.upsert = async () => ({ data: null, error: null });
      b.update = () => b;
      b.delete = () => b;
      b.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(head ? { count: rows.length, data: null, error: null } : { data: rows.slice(0, lim), error: null }).then(res);
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
  };
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({
  ...(await orig<typeof import('@/lib/athletes/test-accounts')>()),
  testAccountIds: async () => new Set(h.testIds),
}));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { ...h.user, roles: [h.user.role ?? 'runner'] } }),
  requireAthlete: async () => ({ ok: true, user: { ...h.user, roles: [h.user.role ?? 'runner'] } }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { ...h.user, roles: [h.user.role ?? 'runner'] } }),
  requireMember: async () => null,
}));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
  isPendingAthlete: async () => false,
}));
vi.mock('@/lib/feed/plan-verdicts', () => ({ loadFeedPlanVerdicts: async () => new Map() }));
vi.mock('@/lib/activities/quality-name', () => ({ qualityNames: async () => new Map(), qualityNamesForPage: async () => new Map() }));
vi.mock('next/cache', async (orig) => ({ ...(await orig<object>()), unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/auth/verify', async (orig) => ({
  ...(await orig<object>()),
  verifyRequest: async () => ({ athleteId: h.user.athleteId, role: h.user.isStaff ? 'admin' : 'runner', email: h.user.email }),
}));
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  getStreamServerClient: () => ({ queryChannels: async () => [] }),
}));
vi.mock('@/lib/photos/drive-browse', async (orig) => ({
  ...(await orig<object>()),
  listPhotoFolders: async () => [{ id: 'fold1', name: '2026-11-30', title: `${REAL_HOISTED} album`, date: '2026-11-30', covers: ['img1'], count: 3, photos: 3, videos: 0, videoCovers: [] }],
  listFolderPhotos: async () => ({ folder: { id: 'fold1', name: '2026-11-30', date: '2026-11-30', title: `${REAL_HOISTED} album` }, photos: [{ id: 'img1', name: 'a.jpg' }], videos: [] }),
}));
vi.mock('@/lib/photos/mirror', () => ({ mirroredUrls: async () => ({ thumb: {}, full: {}, lqip: {} }) }));
vi.mock('@/lib/race-live/spectator', () => ({ spectatorBoard: async () => null }));
vi.mock('@/lib/race-live/server', async (orig) => ({
  ...(await orig<object>()),
  liveBoard: async () => ({ runners: h.raceRunners, source: 'manual', updatedAt: null, active: true, mapOptIn: false, windowEnd: null, startAt: null }),
}));
vi.mock('@/lib/race-live/results', async (orig) => ({
  ...(await orig<object>()),
  loadRaceResults: async () => ({ date: '2026-11-30', runners: h.raceRunners }),
}));
vi.mock('@/lib/prs/club-records-store', async (orig) => ({
  ...(await orig<object>()),
  getClubRecords: async () => ({ snapshot: h.snapshot, recomputed: false }),
  readClubRecords: async () => h.snapshot,
}));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: async () => undefined }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  isFeatureEnabled: async () => true,
}));


const athlete = (id: string, name: string, group: string | null, extra: Row = {}): Row => ({
  id, name, avatar_url: `https://img/${id}.jpg`, group_id: group, status: 'active', coach_id: COACH, approved: true,
  role: 'runner', extra_roles: [], gender: 'male', birth_date: '1990-12-03', email: `${id}@x`, is_youth: false, ...extra,
});

let people: Row[] = [];
// The youth list is cached for 60 s per process; every test here builds its own roster.
beforeEach(async () => (await import('@/lib/youth/world')).clearYouthCache());
beforeEach(() => {
  h.testIds = new Set();
  h.user = DANA_U;
  people = [
    athlete(DANA, 'Dana Member', G1),
    athlete(ROY, REAL, G1),
    athlete(YAEL, YAEL_NAME, YG, { is_youth: true, role: 'u21', birth_date: '2010-12-03' }),
    athlete(NOA, NOA_NAME, YG, { is_youth: true, role: 'u21', birth_date: '2011-12-03' }),
    athlete(KOBI, KOBI_NAME, null, { role: 'coach' }),
  ];
  const emb = (id: string) => { const a = people.find((p) => p.id === id)!; return { id, name: a.name, avatar_url: a.avatar_url }; };
  h.raceRunners = [ROY, YAEL, NOA].map((a) => ({ athleteId: a, name: emb(a).name, bib: null, goalSec: null, finishSec: 2400, source: 'manual', position: { lat: 32.1, lng: 34.8 } }));
  const entry = (a: string, sec: number) => ({ athleteId: a, name: emb(a).name, groupId: null, gender: 'male', seconds: sec, date: '2026-11-01', activityId: null, activityName: null, fromSegment: false, source: 'auto' });
  h.snapshot = { computedAt: '2026-11-30T00:00:00Z', athleteCount: 3, buckets: [{ key: '5k', label: '5K', meters: 5000, entries: [entry(ROY, 1100), entry(NOA, 1300)] }],
    breaks: { '5k': { [ROY]: [{ date: '2026-11-01', seconds: 1100, activityId: null, activityName: null }], [NOA]: [] } } };
  h.tables = {
    athletes: people,
    groups: [
      { id: G1, name: 'Group 1', coach_id: COACH, created_at: '2026-01-01', athletes: [DANA, ROY].map((a) => ({ ...emb(a), email: `${a}@x`, status: 'active' })) },
      { id: YG, name: 'U21', coach_id: COACH, created_at: '2026-01-02', athletes: [YAEL, NOA].map((a) => ({ ...emb(a), email: `${a}@x`, status: 'active' })) },
    ],
    feed_items: [ROY, KOBI, NOA, DANA].map((a, i) => ({
      id: `00000000-0000-4000-8000-00000000f00${i}`, type: 'activity', author_athlete_id: a, deleted_at: null,
      occurred_at: `2026-11-2${i}T06:00:00Z`, body: null, like_count: 0, comment_count: 0, payload: {}, athletes: emb(a),
    })),
    feed_likes: [ROY, NOA].map((a) => ({ feed_item_id: ITEM_REAL, athlete_id: a, created_at: '2026-11-30', athletes: emb(a) }))
      .concat([ROY, NOA].map((a) => ({ feed_item_id: ITEM_YOUTH, athlete_id: a, created_at: '2026-11-30', athletes: emb(a) }))),
    feed_comments: [ROY, NOA].map((a, i) => ({ id: `c${i}`, feed_item_id: ITEM_REAL, athlete_id: a, body: 'great run', created_at: '2026-11-30', deleted_at: null, athletes: emb(a) })),
    workout_attendance: [ROY, NOA, YAEL].map((a) => ({
      athlete_id: a, attending: true, week_start_date: '2026-11-29', day_of_week: 2, group_label: 'pack 1',
      athletes: { name: emb(a).name, avatar_url: emb(a).avatar_url, groups: { name: 'x' } },
    })),
    events: [{ id: 'ev1', capacity: null, kind: 'race', name: 'Club 10K', date: '2099-01-01', status: 'published' }],
    event_registrations: [ROY, NOA, YAEL].map((a) => ({ event_id: 'ev1', athlete_id: a, status: 'registered', created_at: '2026-11-01', athletes: emb(a) })),
    photo_tags: [ROY, NOA].map((a) => ({ photo_id: 'p1', folder_id: FOLDER, athlete_id: a, tagged_by: a, status: 'approved', athletes: emb(a) })),
    athlete_activities: [ROY, NOA, YAEL, DANA, KOBI].map((a, i) => ({
      id: `00000000-0000-4000-8000-0000000ac70${i}`, athlete_id: a, distance: 10000, duration: 3000, activity_type: 'running', start_time: `${new Date().toISOString().slice(0, 10)}T05:00:00`,
      activity_name: `${emb(a).name} morning`, average_pace: 300, garmin_activity_id: 1000 + i,
      start_lat: 32.1, start_lng: 34.8, has_polyline: true, summary_polyline: 'abc',
      gps_points: [{ lat: 32.1, lng: 34.8 }, { lat: 32.2, lng: 34.9 }, { lat: 32.3, lng: 35.0 }],
      athletes: emb(a),
    })),
    run_photos: [],
    athlete_follows: [ROY, NOA].map((a) => ({ follower_id: a, followee_id: DANA })),
    scheduled_notifications: [
      { id: 'n3', kind: 'like', title_he: `${REAL} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T08:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: DANA, actor_athlete_id: ROY, actor: emb(ROY) },
      { id: 'n5', kind: 'like', title_he: `${NOA_NAME} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T08:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: DANA, actor_athlete_id: NOA, actor: emb(NOA) },
      { id: 'n6', kind: 'like', title_he: `${NOA_NAME} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T08:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: YAEL, actor_athlete_id: NOA, actor: emb(NOA) },
      { id: 'n7', kind: 'like', title_he: `${REAL} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T08:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: YAEL, actor_athlete_id: ROY, actor: emb(ROY) },
    ],
  };
});

const as = async (u: Caller, run: () => Promise<Response>) => { h.user = u; return JSON.stringify(await (await run()).json()); };

/**
 * An adult's answer names no youth (and still names the club); a youth's answer names no adult
 * and (F4, owner 13.12) no other youth either: a youth sees only themselves + the staff.
 */
async function worlds(run: () => Promise<Response>, opts: { youthSeesStaff?: boolean; adultSeesClub?: boolean } = {}) {
  const adult = await as(DANA_U, run);
  if (opts.adultSeesClub !== false) expect(adult, 'an adult still sees the club').toContain(REAL);
  expect(adult, 'an adult sees no youth').not.toContain(NOA_NAME);
  expect(adult).not.toContain(YAEL_NAME);
  expect(adult).not.toContain(`img/${NOA}`);
  const youth = await as(YOUTH_U, run);
  expect(youth, 'a youth sees no adult member').not.toContain(REAL);
  expect(youth).not.toContain('Dana Member');
  expect(youth).not.toContain(`img/${ROY}`);
  expect(youth, 'a youth sees no other youth (F4)').not.toContain(NOA_NAME);
  expect(youth).not.toContain(`img/${NOA}`);
  if (opts.youthSeesStaff) expect(youth, 'the staff still reach a youth').toContain(KOBI_NAME);
  return { adult, youth };
}

const req = (path: string) => new Request(`http://x${path}`);

/**
 * Y5 (location off for youth): the gaps #570 left — no LiveTrack link stored for a youth, no live-map
 * opt-in for a youth, no GPX / Garmin detail trace / place of a youth's run, no route in a youth's week
 * story or academy sheet, nothing to the run-chat model. Owner policy: no map for anyone (the youth
 * and staff included). Harness copied from youthClosedWorld.test.ts.
 */
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async getActivityFull() { return { startLatitude: 32.1, startLongitude: 34.8, endLatitude: 32.2, endLongitude: 34.9, locationName: 'Yarkon Park', summaryDTO: {} }; }
    async getActivityDetails() { return { geoPolylineDTO: { polyline: [{ lat: 32.1, lon: 34.8 }, { lat: 32.2, lon: 34.9 }] } }; }
    async getActivitySplits() { return { lapDTOs: [] }; }
  },
}));

const put = (path: string, body: unknown) => new Request(`http://x${path}`, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const LT = 'https://livetrack.garmin.com/session/11111111-2222-3333-4444-555555555555/token/ABCDEF123456';

describe('Y5: no live location in races for youth', () => {
  it('PUT /api/race-live/[eventId]/entries: a youth LiveTrack link is refused (self or staff); an adult\'s is stored; clearing is allowed', async () => {
    const { PUT } = await import('@/app/api/race-live/[eventId]/entries/route');
    const { NextRequest } = await import('next/server');
    const call = (body: unknown) => PUT(new NextRequest(put('/api/race-live/ev1/entries', body)), { params: Promise.resolve({ eventId: 'ev1' }) });
    h.user = YOUTH_U;
    const res = await call({ livetrackUrl: LT });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('youth_no_live_location');
    expect((await call({ livetrackUrl: null })).status, 'a youth may clear it').toBe(200);
    h.user = STAFF_U;
    expect((await call({ athleteId: NOA, livetrackUrl: LT })).status, 'staff cannot set one for a youth').toBe(403);
    h.user = DANA_U;
    expect((await call({ livetrackUrl: LT })).status).toBe(200);
  });

  it('PUT /api/race-live/[eventId]/map: a youth cannot opt in to the live map', async () => {
    const { PUT } = await import('@/app/api/race-live/[eventId]/map/route');
    const { NextRequest } = await import('next/server');
    const call = (on: boolean) => PUT(new NextRequest(put('/api/race-live/ev1/map', { on })), { params: Promise.resolve({ eventId: 'ev1' }) });
    h.user = YOUTH_U;
    expect((await call(true)).status).toBe(403);
    expect((await call(false)).status).toBe(200);
    h.user = DANA_U;
    expect((await call(true)).status).toBe(200);
  });
});

describe('Y5: a youth run\'s map goes to nobody', () => {
  const runOf = (a: string) => (h.tables.athlete_activities as Row[]).find((r) => r.athlete_id === a)!;

  it('GET /api/activities/gpx: a youth\'s own GPX is refused', async () => {
    const { GET } = await import('@/app/api/activities/gpx/route');
    runOf(YAEL).strava_gpx_url = 'gpx/yael.gpx';
    runOf(DANA).strava_gpx_url = 'gpx/dana.gpx';
    h.user = YOUTH_U;
    const res = await GET(req(`/api/activities/gpx?activityId=${runOf(YAEL).id}`));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('youth_no_location');
    h.user = DANA_U;
    const adult = await GET(req(`/api/activities/gpx?activityId=${runOf(DANA).id}`));
    expect(adult.status === 404 ? (await adult.json()).code : 'ok', 'an adult still reaches the file').not.toBe('youth_no_location');
  });

  it('GET /api/garmin/activity-details: no trace, start/end point or place for a youth run (staff included)', async () => {
    const { GET } = await import('@/app/api/garmin/activity-details/route');
    (h.tables.athletes as Row[]).forEach((p) => { p.garmin_auth = { token: 'x' }; });
    const body = async (u: Caller, a: string) => { h.user = u; return await (await GET(req(`/api/garmin/activity-details?activityId=1001&athleteId=${a}`))).json(); };
    for (const [u, a] of [[YOUTH_U, YAEL], [STAFF_U, NOA]] as const) {
      const b = await body(u, a);
      expect(b.gpsPoints).toEqual([]);
      expect(b.summary.startLatitude).toBeNull();
      expect(b.summary.locationName).toBeNull();
    }
    const adult = await body(DANA_U, DANA);
    expect(adult.gpsPoints.length).toBeGreaterThan(0);
    expect(adult.summary.locationName).toBe('Yarkon Park');
  });

  it('source pins: week story long run, academy workout sheet, run-chat model + run cards', () => {
    const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
    expect(src('src/lib/week-story/server.ts')).toMatch(/youth\.failed \|\| youth\.ids\.has\(athleteId\)\) delete long\.route/);
    expect(src('src/app/api/academy/workout/route.ts')).toMatch(/route: noGps \? null/);
    expect(src('src/app/api/academy/workout/route.ts')).toMatch(/locationName: noGps \? null/);
    const ai = src('src/app/api/run-chat/[chatId]/ai/route.ts');
    expect(ai).toMatch(/if \(noGps\) return JSON\.stringify\(\{ route: null/);
    expect(ai).toMatch(/route_points: \[\],/);
    expect(ai).not.toMatch(/downsampleRoute/);
    const seed = src('src/lib/run-chat/seed-chat.ts');
    expect(seed).toMatch(/noRoute\(row\) && stored\?\.length \? \[\] : stored/);
    expect(seed).not.toMatch(/downsampleRoute/);
  });
});

describe('Y5: fails closed', () => {
  it('a failed youth read: no LiveTrack link is stored for anyone', async () => {
    const { PUT } = await import('@/app/api/race-live/[eventId]/entries/route');
    const { NextRequest } = await import('next/server');
    const world = await import('@/lib/youth/world');
    const spy = vi.spyOn(world, 'youthAthleteIds').mockResolvedValue({ ids: new Set(), failed: true });
    h.user = DANA_U;
    const res = await PUT(new NextRequest(put('/api/race-live/ev1/entries', { livetrackUrl: LT })), { params: Promise.resolve({ eventId: 'ev1' }) });
    expect(res.status).toBe(403);
    spy.mockRestore();
  });

  it('gpsWithheld on a failed read withholds for everyone', async () => {
    const { gpsWithheld } = await import('@/lib/youth/world');
    expect(gpsWithheld({ ids: new Set(), failed: true }, DANA_U, DANA)).toBe(true);
  });
});
