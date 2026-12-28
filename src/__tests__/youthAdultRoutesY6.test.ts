import { beforeEach, describe, expect, it, vi } from 'vitest';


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
  youthReadFails: false,
}));

const DANA_U: Caller = { athleteId: DANA, isStaff: false, isSuperUser: false, role: 'runner', email: 'dana@x', canApprove: false, isCoreRunner: false };
const YOUTH_U: Caller = { athleteId: YAEL, isStaff: false, isSuperUser: false, role: 'u21', email: 'yael@x', canApprove: false, isCoreRunner: false };
const ROY_U: Caller = { athleteId: ROY, isStaff: false, isSuperUser: false, role: 'runner', email: 'roy@x', canApprove: false, isCoreRunner: false };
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
      b.eq = (k: string, v: unknown) => {
        if (k === 'is_youth' && h.youthReadFails) return { then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(res) } as never;
        rows = rows.filter((r) => !has(r, k) || r[k] === v); return b;
      };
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
  h.youthReadFails = false;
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
 * Y6 (adults see nothing of youth): the routes the #570 sweep did not reach. Each one is asked as an
 * adult, a youth and (where it matters) staff. Harness copied from youthClosedWorld.test.ts.
 */
beforeEach(() => {
  // A pack with a youth in it and an adult leader (DANA), so the leader screens have someone to hide.
  people.find((p) => p.id === YAEL)!.group_id = G1;
  h.tables.pack_leaders = [{ pack_id: G1, athlete_id: DANA }, { pack_id: YG, athlete_id: DANA }];
  h.tables.pack_attendance = [];
  h.tables.pack_moments = [];
  h.tables.benchmark_results = [ROY, NOA, YAEL].map((a, i) => ({
    id: `b${i}`, test_name: '2000m', athlete_name: people.find((p) => p.id === a)!.name, athlete_id: a,
    time_seconds: 400 + i, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH,
  }));
});

const names = (s: string) => ({ roy: s.includes(REAL), noa: s.includes(NOA_NAME), yael: s.includes(YAEL_NAME) });

describe('Y6: per route, an adult gets no youth row', () => {
  it('readRoster (pack page, champions, weekly, podium, progress): youth out with NO test accounts too', async () => {
    const { readRoster } = await import('@/lib/records/server');
    const ids = async (u: Caller) => (await readRoster(fakeDb() as never, '2026-12-14', { keepId: u.athleteId, viewer: u })).map((p) => p.id).sort();
    expect(await ids(DANA_U)).toEqual([DANA, ROY, KOBI].sort());
    expect(await ids(YOUTH_U), 'a youth: self + staff (F4)').toEqual([YAEL, KOBI].sort());
    expect(await ids(STAFF_U)).toContain(NOA);
  });

  it('GET /api/pack-page: no youth member for an adult, no other youth for a youth', async () => {
    const { GET } = await import('@/app/api/pack-page/route');
    h.user = DANA_U;
    const res = await GET(req(`/api/pack-page?slug=${G1}`));
    expect(res.status).toBe(200);
    expect(names(JSON.stringify(await res.json()))).toEqual({ roy: true, noa: false, yael: false });
    await worlds(() => GET(req(`/api/pack-page?slug=${YG}`)), { adultSeesClub: false });
  });

  it('GET /api/records/champions and /api/records/weekly', async () => {
    const champ = await import('@/app/api/records/champions/route');
    const weekly = await import('@/app/api/records/weekly/route');
    h.user = DANA_U;
    expect((await champ.GET(req('/api/records/champions'))).status).toBe(200);
    expect((await weekly.GET(req('/api/records/weekly'))).status).toBe(200);
    await worlds(() => champ.GET(req('/api/records/champions')), { adultSeesClub: false });
    await worlds(() => weekly.GET(req('/api/records/weekly')), { adultSeesClub: false });
  });

  it('GET /api/packs/[id]/home, /attendance, /leader-status: an adult pack leader never sees the youth member', async () => {
    const home = await import('@/app/api/packs/[id]/home/route');
    const att = await import('@/app/api/packs/[id]/attendance/route');
    const status = await import('@/app/api/packs/[id]/leader-status/route');
    const p = { params: Promise.resolve({ id: G1 }) };
    for (const run of [
      () => home.GET(req(`/api/packs/${G1}/home`), p),
      () => att.GET(req(`/api/packs/${G1}/attendance?date=2026-12-14`), p),
      () => status.GET(req(`/api/packs/${G1}/leader-status`), p),
    ]) {
      h.user = DANA_U;
      const res = await run();
      expect(res.status).toBe(200);
      expect(names(JSON.stringify(await res.json()))).toEqual({ roy: true, noa: false, yael: false });
      h.user = STAFF_U;
      expect(JSON.stringify(await (await run()).json()), 'staff still see the whole pack').toContain(YAEL_NAME);
    }
  });

  it('POST /api/packs/[id]/attendance: a leader cannot mark a youth member', async () => {
    const att = await import('@/app/api/packs/[id]/attendance/route');
    h.user = DANA_U;
    const res = await att.POST(new Request(`http://x/api/packs/${G1}/attendance`, {
      method: 'POST', body: JSON.stringify({ date: israelTodayForTest(), marks: [{ athleteId: YAEL, status: 'present' }] }),
    }), { params: Promise.resolve({ id: G1 }) });
    expect(JSON.stringify(await res.json())).not.toContain(YAEL_NAME);
  });

  it('GET /api/academy/benchmarks: a result with no account is on the adult board, not in a youth world', async () => {
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    h.tables.benchmark_results.push({ id: 'guest', test_name: '2000m', athlete_name: 'Guest Runner', athlete_id: null, time_seconds: 390, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH });
    const { adult, youth } = await worlds(() => GET(req('/api/academy/benchmarks?test=2000m')));
    expect(adult).toContain('Guest Runner');
    expect(youth).not.toContain('Guest Runner');
    expect(youth, 'the youth still gets their own result (a real answer, not an error)').toContain(YAEL_NAME);
    expect(await as(STAFF_U, () => GET(req('/api/academy/benchmarks?test=2000m'))), 'staff: as before').toContain('Guest Runner');
  });
  it('GET /api/academy/benchmarks: a test-account caller gets no result with no account', async () => {
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    h.tables.benchmark_results.push({ id: 'guest', test_name: '2000m', athlete_name: 'Guest Runner', athlete_id: null, time_seconds: 390, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH });
    h.tables.benchmark_results.push({ id: 'dana', test_name: '2000m', athlete_name: 'Dana Member', athlete_id: DANA, time_seconds: 420, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH });
    h.testIds = new Set([DANA]);
    h.user = DANA_U;
    const res = await GET(req('/api/academy/benchmarks?test=2000m'));
    expect(res.status).toBe(200);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('Guest Runner');
    expect(body, 'its own result is still there').toContain('Dana Member');
  });
  it('GET /api/academy/benchmarks: a name-only row submitted by a youth or a test account is not on the adult board', async () => {
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    h.tables.benchmark_results.push(
      { id: 'y-typed', test_name: '2000m', athlete_name: 'Typed By Youth', athlete_id: null, submitted_by: YAEL, time_seconds: 380, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH },
      { id: 't-typed', test_name: '2000m', athlete_name: 'Typed By Reviewer', athlete_id: null, submitted_by: DANA, time_seconds: 381, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH },
      { id: 'r-typed', test_name: '2000m', athlete_name: 'Typed By Roy', athlete_id: null, submitted_by: ROY, time_seconds: 382, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH },
    );
    h.testIds = new Set([DANA]);
    h.user = ROY_U;
    const res = await GET(req('/api/academy/benchmarks?test=2000m'));
    expect(res.status).toBe(200);
    const adult = JSON.stringify(await res.json());
    expect(adult).not.toContain('Typed By Youth');
    expect(adult).not.toContain('Typed By Reviewer');
    expect(adult, 'an adult\'s own typed row stays').toContain('Typed By Roy');
    const youth = await as(YOUTH_U, () => GET(req('/api/academy/benchmarks?test=2000m')));
    expect(youth, 'a youth sees what they submitted themselves').toContain('Typed By Youth');
    expect(youth).not.toContain('Typed By Roy');
    expect(youth).not.toContain('Typed By Reviewer');
    const staff = await as(STAFF_U, () => GET(req('/api/academy/benchmarks?test=2000m')));
    for (const n of ['Typed By Youth', 'Typed By Reviewer', 'Typed By Roy']) expect(staff, `staff: ${n}`).toContain(n);
    expect(await as(DANA_U, () => GET(req('/api/academy/benchmarks?test=2000m'))), 'the test account sees what it submitted').toContain('Typed By Reviewer');
  });
  it('GET /api/academy/benchmarks: a result a youth submitted under a member\'s name is not on the adult board, and no submitter id leaks', async () => {
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    h.tables.benchmark_results = [
      { id: 'b-roy', test_name: '2000m', athlete_name: REAL, athlete_id: ROY, submitted_by: YAEL, time_seconds: 300, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH },
      { id: 'b-roy2', test_name: '2000m', athlete_name: REAL, athlete_id: ROY, submitted_by: ROY, time_seconds: 410, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH },
    ];
    h.user = DANA_U;
    const res = await GET(req('/api/academy/benchmarks?test=2000m'));
    expect(res.status).toBe(200);
    const body = await res.json() as { results: Array<{ id: string; submitted_by: string | null }> };
    expect(body.results.map((r) => r.id)).toEqual(['b-roy2']);
    expect(JSON.stringify(body), 'another member\'s id as submitter').not.toContain(`"submitted_by":"${ROY}"`);
    expect(JSON.stringify(body)).not.toContain(YAEL);
    const staff = await (async () => { h.user = STAFF_U; return (await GET(req('/api/academy/benchmarks?test=2000m'))).json(); })() as { results: Array<{ id: string; submitted_by: string | null }> };
    expect(staff.results.find((r) => r.id === 'b-roy')?.submitted_by, 'staff keep the submitter').toBe(YAEL);
    h.user = ROY_U;
    const own = await (await GET(req('/api/academy/benchmarks?test=2000m'))).json() as { results: Array<{ id: string; submitted_by: string | null }> };
    expect(own.results.find((r) => r.id === 'b-roy2')?.submitted_by, 'the submitter keeps their own').toBe(ROY);
    expect(own.results.map((r) => r.id), 'nor on the board of the member it was linked to').toEqual(['b-roy2']);
    // The other way: an adult links a result to a youth; the youth does not get an adult-written row.
    h.tables.benchmark_results.push({ id: 'b-yael', test_name: '2000m', athlete_name: YAEL_NAME, athlete_id: YAEL, submitted_by: ROY, time_seconds: 420, notes: 'from roy', recorded_on: '2026-11-01', status: 'approved', coach_id: COACH });
    expect(await as(YOUTH_U, () => GET(req('/api/academy/benchmarks?test=2000m')))).not.toContain('from roy');
  });
  it('GET /api/academy/benchmarks: a failed youth read with nothing cached hides a result with no account (fails closed)', async () => {
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    h.tables.benchmark_results.push({ id: 'guest', test_name: '2000m', athlete_name: 'Guest Runner', athlete_id: null, time_seconds: 390, notes: null, recorded_on: '2026-11-01', status: 'approved', coach_id: COACH });
    h.youthReadFails = true;
    h.user = DANA_U;
    const res = await GET(req('/api/academy/benchmarks?test=2000m'));
    expect(res.status, 'the board still answers').toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain('Guest Runner');
  });
  it('GET /api/academy/benchmarks: the club board has no youth row and no gap in the ranks', async () => {
    const { GET } = await import('@/app/api/academy/benchmarks/route');
    h.user = DANA_U;
    const body = await (await GET(req('/api/academy/benchmarks?test=2000m'))).json() as { results: Array<{ athlete_id: string; rank: number }> };
    expect(body.results.map((r) => [r.athlete_id, r.rank])).toEqual([[ROY, 1]]);
    await worlds(() => GET(req('/api/academy/benchmarks')));
  });

  it('GET /api/public/stats: no youth result and no name on the public page', async () => {
    const { GET } = await import('@/app/api/public/stats/route');
    const body = await (await GET()).json();
    const s = JSON.stringify(body);
    expect(body.topResults.map((r: { timeSeconds: number }) => r.timeSeconds)).toEqual([400]);
    expect(s).not.toContain(REAL);
    expect(s).not.toContain(NOA_NAME);
    expect(s).not.toContain(YAEL_NAME);
  });
});

describe('Y6: fails closed', () => {
  const broken = () => {
    const base = fakeDb();
    return { ...base, from: (t: string) => {
      const b = base.from(t) as Record<string, any>;
      const eq = b.eq;
      b.eq = (k: string, v: unknown) => (k === 'is_youth' ? { then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(res) } : eq(k, v));
      return b;
    } };
  };

  it('a failed youth read: the roster and a pack list keep only the caller', async () => {
    const { readRoster } = await import('@/lib/records/server');
    const { packMembers } = await import('@/lib/packs/server');
    expect((await readRoster(broken() as never, '2026-12-14', { keepId: DANA, viewer: DANA_U })).map((p) => p.id)).toEqual([DANA]);
    expect((await packMembers(broken() as never, G1, DANA_U)).map((m) => m.athleteId)).toEqual([DANA]);
    expect((await packMembers(broken() as never, G1)).length, 'no viewer (staff / cron): unchanged').toBe(3);
  });
});

function israelTodayForTest(): string {
  return new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10);
}
