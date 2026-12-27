import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * U21 youth closed world (set 13.12 C10, migration 414 `athletes.is_youth`). Both directions, per
 * member-facing route: an ADULT's answer carries no youth athlete (name, avatar, run, like,
 * comment, birthday, board row), and a YOUTH caller's answer carries no adult member — only other
 * youth and the staff. Data-based: no flag is consulted. The harness is the App Review one
 * (reviewerCallerScope.test.ts), with the test accounts emptied and two youth + a coach added.
 *
 * Plus: no GPS for youth (activity detail, feed projection, route trims, race-live writes and the
 * live board, run-together hosting), the notification fan-out, the shared club lists, and the fast
 * path — with no youth rows nothing changes for adults.
 */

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
  youthDown: false,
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
      for (const m of ['order', 'or', 'like', 'ilike', 'returns', 'filter', 'match', 'textSearch', 'overlaps']) b[m] = self;
      // The chat list reads every group's roster (manager seat: extra_roles contains …), so this filters for real.
      b.contains = (k: string, v: unknown[]) => { rows = rows.filter((r) => Array.isArray(r[k]) && v.every((x) => (r[k] as unknown[]).includes(x))); return b; };
      b.select = (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return b; };
      let down = false;
      b.eq = (k: string, v: unknown) => { down = down || (h.youthDown && k === 'is_youth'); rows = rows.filter((r) => !has(r, k) || r[k] === v); return b; };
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
        Promise.resolve(down ? { data: null, error: { code: '57014', message: 'timeout' } } : head ? { count: rows.length, data: null, error: null } : { data: rows.slice(0, lim), error: null }).then(res);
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
  role: 'runner', extra_roles: [], is_super_user: false, gender: 'male', birth_date: '1990-12-03', email: `${id}@x`, is_youth: false, ...extra,
});

let people: Row[] = [];
// The youth list is cached for 60 s per process; every test here builds its own roster.
beforeEach(async () => (await import('@/lib/youth/world')).clearYouthCache());
beforeEach(() => {
  h.testIds = new Set();
  h.youthDown = false;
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

describe('closed world, per route: adults never see youth, youth see only self + staff (F4)', () => {
  it('GET /api/feed', async () => {
    const { GET } = await import('@/app/api/feed/route');
    await worlds(() => GET(req('/api/feed?limit=20')), { youthSeesStaff: true });
  });

  it('GET /api/feed: the youth list not read is an error, not a page of the caller alone', async () => {
    const { GET } = await import('@/app/api/feed/route');
    h.user = DANA_U;
    h.youthDown = true;
    const res = await GET(req('/api/feed?limit=20'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Failed to load feed', code: 'internal' });
    // Their own list is whole either way, and staff do not need the youth list.
    for (const own of ['squad=mine', `athlete=${DANA}`]) {
      const mine = await GET(req(`/api/feed?limit=20&${own}`));
      expect(mine.status).toBe(200);
      expect((await mine.json()).items).toHaveLength(1);
    }
    h.user = STAFF_U;
    expect((await GET(req('/api/feed?limit=20'))).status).toBe(200);
  });

  it('GET /api/attendance/lineup', async () => {
    const { GET } = await import('@/app/api/attendance/lineup/route');
    await worlds(() => GET(req('/api/attendance/lineup?weekStart=2026-11-29&day=2')));
    vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));   // names=all: from today to the end of next week
    try {
      await worlds(() => GET(req('/api/attendance/lineup?weekStart=2026-11-29&day=2&names=all')));
    } finally {
      vi.useRealTimers();
    }
  });

  it('GET /api/events/[id]/registrations', async () => {
    const { GET } = await import('@/app/api/events/[id]/registrations/route');
    await worlds(() => GET(req('/api/events/ev1/registrations'), { params: Promise.resolve({ id: 'ev1' }) }));
  });

  it('GET /api/athletes (the roster)', async () => {
    const { GET } = await import('@/app/api/athletes/route');
    await worlds(() => GET(req('/api/athletes')));
  });

  it('GET /api/athletes/discover (also the @-mention candidates)', async () => {
    const { GET } = await import('@/app/api/athletes/discover/route');
    await worlds(() => GET(req('/api/athletes/discover')));
  });

  it('GET /api/search (people + runs, and ?start=1)', async () => {
    const { GET } = await import('@/app/api/search/route');
    await worlds(() => GET(req('/api/search?q=Roy')));
    await worlds(() => GET(req('/api/search?q=Youth')), { adultSeesClub: false });
    await worlds(() => GET(req('/api/search?q=morning')));
    await worlds(() => GET(req('/api/search?start=1')), { adultSeesClub: false });
  });

  it('GET /api/club/today', async () => {
    const { GET } = await import('@/app/api/club/today/route');
    await worlds(() => GET(req('/api/club/today')), { adultSeesClub: false });
  });

  it('GET /api/club/champions', async () => {
    const { GET } = await import('@/app/api/club/champions/route');
    await worlds(() => GET(req('/api/club/champions')), { adultSeesClub: false });
  });

  it('GET /api/notifications/inbox: no row from the other world', async () => {
    const { GET } = await import('@/app/api/notifications/inbox/route');
    h.user = DANA_U;
    const adult = JSON.stringify(await (await GET(req(`/api/notifications/inbox?athleteId=${DANA}`))).json());
    expect(adult).toContain(REAL);
    expect(adult).not.toContain(NOA_NAME);
    h.user = YOUTH_U;
    const youth = JSON.stringify(await (await GET(req(`/api/notifications/inbox?athleteId=${YAEL}`))).json());
    expect(youth).not.toContain(REAL);
    expect(youth, 'F4: no row from another youth either').not.toContain(NOA_NAME);
  });

  it('GET /api/notifications/inbox: the youth list not read is an error, not a list with the club left out', async () => {
    const { GET } = await import('@/app/api/notifications/inbox/route');
    h.user = DANA_U;
    h.youthDown = true;
    const res = await GET(req(`/api/notifications/inbox?athleteId=${DANA}`));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'Failed to load notifications', code: 'internal' });
  });

  it('GET /api/feed/likes and /api/feed/comments (an adult\'s item: the youth like is hidden; a youth can\'t read it)', async () => {
    const likes = await import('@/app/api/feed/likes/route');
    const comments = await import('@/app/api/feed/comments/route');
    await worlds(() => likes.GET(req(`/api/feed/likes?itemId=${ITEM_REAL}`)));
    await worlds(() => comments.GET(req(`/api/feed/comments?itemId=${ITEM_REAL}`)));
  });

  it('GET /api/feed/items/[id]: a youth item is not there for an adult or another youth; a coach item is', async () => {
    const { GET } = await import('@/app/api/feed/items/[id]/route');
    const get = (id: string) => GET(req(`/api/feed/items/${id}`), { params: Promise.resolve({ id }) });
    h.user = DANA_U;
    expect((await get(ITEM_REAL)).status).toBe(200);
    expect((await get(ITEM_YOUTH)).status).toBe(404);
    h.user = YOUTH_U;
    expect((await get(ITEM_REAL)).status).toBe(404);
    expect((await get(ITEM_YOUTH)).status, 'F4: another youth\'s item').toBe(404);
    expect((await get('00000000-0000-4000-8000-00000000f001')).status, 'a coach item reaches a youth').toBe(200);
    h.user = STAFF_U;
    expect((await get(ITEM_YOUTH)).status).toBe(200);
  });

  it('GET /api/athletes/[id]/public', async () => {
    const { GET } = await import('@/app/api/athletes/[id]/public/route');
    const get = (id: string) => GET(req(`/api/athletes/${id}/public`), { params: Promise.resolve({ id }) });
    h.user = DANA_U;
    expect((await get(ROY)).status).not.toBe(404);
    expect((await get(NOA)).status).toBe(404);
    h.user = YOUTH_U;
    expect((await get(ROY)).status).toBe(404);
    expect((await get(NOA)).status, 'F4: another youth').toBe(404);
    expect((await get(KOBI)).status).not.toBe(404);
  });

  it('GET /api/athletes/[id]/connections', async () => {
    const { GET } = await import('@/app/api/athletes/[id]/connections/route');
    const get = (id: string) => GET(req(`/api/athletes/${id}/connections`), { params: Promise.resolve({ id }) });
    h.user = DANA_U;
    const own = JSON.stringify(await (await get(DANA)).json());
    expect(own).toContain(REAL);
    expect(own).not.toContain(NOA_NAME);
    h.user = YOUTH_U;
    expect((await get(DANA)).status).toBe(404);
  });

  it('GET /api/groups/leaderboard: youth are not on the shared board; a youth gets it empty', async () => {
    const { GET } = await import('@/app/api/groups/leaderboard/route');
    await worlds(() => GET(req('/api/groups/leaderboard')));
  });

  it('GET /api/groups: an adult sees no youth group or member; a youth sees no other member', async () => {
    const { GET } = await import('@/app/api/groups/route');
    const { adult, youth } = await worlds(() => GET(req('/api/groups')), { adultSeesClub: false });
    expect(adult).not.toContain('"U21"');
    expect(youth).not.toContain('Group 1');
  });

  it('GET /api/club/upcoming: no youth birthday for an adult; nothing for a youth', async () => {
    const { GET } = await import('@/app/api/club/upcoming/route');
    const { israelToday } = await import('@/lib/utils');
    h.tables.athletes = h.tables.athletes.map((a) => ({ ...a, birth_date: `${String(a.birth_date).slice(0, 4)}-${israelToday().slice(5, 10)}` }));
    await worlds(() => GET(req('/api/club/upcoming')));
  });

  it('GET /api/photos, /api/photos/browse, /api/photos/tags', async () => {
    const photos = await import('@/app/api/photos/route');
    const browse = await import('@/app/api/photos/browse/route');
    const tags = await import('@/app/api/photos/tags/route');
    const { NextRequest } = await import('next/server');
    await worlds(() => photos.GET(new NextRequest('http://x/api/photos?date=2026-11-30')), { adultSeesClub: false });
    await worlds(() => browse.GET(req('/api/photos/browse')));
    await worlds(() => tags.GET(req(`/api/photos/tags?folderId=${FOLDER}`)));
  });

  it('GET /api/group-chat: a youth gets no chat shared with another athlete (F4: not even the youth group)', async () => {
    const { GET } = await import('@/app/api/group-chat/route');
    // The pack chat is on for the whole club, the youth too: only their age keeps them out, not the switch.
    h.tables.feature_enablements = [{ feature: 'native_pack_chat', scope_type: 'club', scope_id: '*', enabled: true }];
    h.user = YOUTH_U;
    const body = await (await GET(req('/api/group-chat'))).json() as { chats: Array<{ groupId: string }> };
    expect(body.chats.map((c) => c.groupId)).toEqual([]);
    h.user = DANA_U;
    const adult = await (await GET(req('/api/group-chat'))).json() as { chats: Array<{ groupId: string }> };
    expect(adult.chats.map((c) => c.groupId)).toEqual([G1]);
  });

  it('GET /api/feed/celebrations and /api/feed/pinned: empty for a youth', async () => {
    const cel = await import('@/app/api/feed/celebrations/route');
    const pin = await import('@/app/api/feed/pinned/route');
    h.tables.feed_items = [{ id: '00000000-0000-4000-8000-00000000917a', type: 'announcement', author_athlete_id: null, deleted_at: null,
      occurred_at: '2026-11-30T00:00:00Z', pinned_until: '2099-01-01T00:00:00Z', payload: { title: `Mazal tov ${REAL}` }, body: `Mazal tov ${REAL}`, like_count: 0, comment_count: 0 }];
    await worlds(() => pin.GET(req('/api/feed/pinned')));
    await worlds(() => cel.GET(req('/api/feed/celebrations')), { adultSeesClub: false });
  });

  it('GET /api/race-live/[eventId] and /results', async () => {
    const live = await import('@/app/api/race-live/[eventId]/route');
    const res = await import('@/app/api/race-live/[eventId]/results/route');
    const { NextRequest } = await import('next/server');
    await worlds(() => live.GET(new NextRequest('http://x/api/race-live/ev1'), { params: Promise.resolve({ eventId: 'ev1' }) }));
    await worlds(() => res.GET(new NextRequest('http://x/api/race-live/ev1/results'), { params: Promise.resolve({ eventId: 'ev1' }) }));
  });

  it('GET /api/club/records and /podium', async () => {
    const rec = await import('@/app/api/club/records/route');
    const pod = await import('@/app/api/club/records/podium/route');
    await worlds(() => rec.GET(req('/api/club/records')));
    await worlds(() => pod.GET(req('/api/club/records/podium')));
  });

  it('run-together: no meetup from the other world, and a youth can\'t publish one (no location)', async () => {
    const run = (id: string, host: string): Row => ({ id, host_athlete_id: host, visibility: 'club', audience: null, squad_id: null, date: '2099-01-01', start_time: '06:00', status: 'open', location: 'Park gate', capacity: null });
    h.tables.run_meetups = [run('mt-real', ROY), run('mt-youth', NOA)];
    h.tables.run_meetup_requests = [];
    h.tables.run_meetup_invites = [];
    const reqs = await import('@/app/api/runs/meetups/requests/route');
    const join = (u: Caller, meetupId: string) => {
      h.user = u;
      return reqs.POST(new Request('http://x/api/runs/meetups/requests', { method: 'POST', body: JSON.stringify({ meetupId }), headers: { 'content-type': 'application/json' } }));
    };
    expect((await join(YOUTH_U, 'mt-real')).status).toBe(404);
    expect((await join(DANA_U, 'mt-youth')).status).toBe(404);
    expect((await join(DANA_U, 'mt-real')).status).toBe(200);
    const meetups = await import('@/app/api/runs/meetups/route');
    h.user = YOUTH_U;
    const post = await meetups.POST(new Request('http://x/api/runs/meetups', { method: 'POST', body: JSON.stringify({ date: '2099-01-01', time: '06:00', location: 'home', lat: 32.1, lng: 34.8 }), headers: { 'content-type': 'application/json' } }));
    expect(post.status).toBe(403);
    expect((await post.json()).code).toBe('youth_no_location');
  });
});

describe('no GPS for youth', () => {
  it('GET /api/activities/details: no trace / start point on a youth run (staff included), none for a youth viewer', async () => {
    const { GET } = await import('@/app/api/activities/details/route');
    const get = async (u: Caller, id: string) => { h.user = u; const r = await GET(req(`/api/activities/details?activityId=${id}`)); return { status: r.status, body: await r.json() as Record<string, any> }; };
    const staffOnYouth = await get(STAFF_U, '00000000-0000-4000-8000-0000000ac701');
    expect(staffOnYouth.status).toBe(200);
    expect(staffOnYouth.body.gpsPoints).toEqual([]);
    expect(staffOnYouth.body.hasPolyline).toBe(false);
    expect(staffOnYouth.body.activity.start_lat ?? null).toBeNull();
    const youthOnOwn = await get(YOUTH_U, '00000000-0000-4000-8000-0000000ac702');
    expect(youthOnOwn.body.gpsPoints).toEqual([]);
    const youthOnCoach = await get(YOUTH_U, '00000000-0000-4000-8000-0000000ac704');
    expect(youthOnCoach.status).toBe(200);
    expect(youthOnCoach.body.gpsPoints).toEqual([]);
    // An adult on an adult run: unchanged (the start/finish trim applies as before).
    const adultOnOwn = await get(DANA_U, '00000000-0000-4000-8000-0000000ac703');
    expect(adultOnOwn.body.gpsPoints.length).toBeGreaterThan(0);
    expect((await get(DANA_U, '00000000-0000-4000-8000-0000000ac701')).status).toBe(404);
  });

  it('GET /api/activities (include=gps): stripped on a youth row', async () => {
    const { GET } = await import('@/app/api/activities/route');
    h.user = YOUTH_U;
    const body = await (await GET(req(`/api/activities?athleteId=${YAEL}&include=gps`))).json() as { activities: Array<Record<string, unknown>> };
    expect(body.activities.length).toBeGreaterThan(0);
    for (const a of body.activities) { expect(a.gps_points ?? null).toBeNull(); expect(a.start_lat ?? null).toBeNull(); }
    h.user = DANA_U;
    const adult = await (await GET(req(`/api/activities?athleteId=${DANA}&include=gps`))).json() as { activities: Array<Record<string, unknown>> };
    expect(adult.activities.some((a) => Array.isArray(a.gps_points))).toBe(true);
  });

  it('feed projection: no route preview on a youth run or for a youth viewer', async () => {
    const { projectFeedItem } = await import('@/lib/feed/project');
    const row = (owner: string) => ({ id: 'f', type: 'activity', author_athlete_id: owner, occurred_at: '2026-11-30', payload: {}, athletes: { name: 'x' },
      athlete_activities: { id: 'a', athlete_id: owner, distance: 5000, duration: 1500, route_preview: [{ lat: 1, lng: 1 }, { lat: 1.1, lng: 1.1 }], has_polyline: true } });
    const youth = { ids: new Set([NOA, YAEL]), failed: false };
    const ctx = (viewer: string, isStaff = false) => ({ viewerAthleteId: viewer, viewerIsStaff: isStaff, likedItemIds: new Set<string>(), youth });
    expect(projectFeedItem(row(NOA), ctx(KOBI, true)).activity?.routePreview).toBeNull();
    expect(projectFeedItem(row(NOA), ctx(NOA)).activity?.hasRoute).toBe(false);
    expect(projectFeedItem(row(KOBI), ctx(YAEL)).activity?.routePreview).toBeNull();
    expect(projectFeedItem(row(DANA), ctx(DANA)).activity?.routePreview).not.toBeNull();
    // No youth context (a caller that doesn't read it): as before.
    expect(projectFeedItem(row(NOA), { viewerAthleteId: NOA, viewerIsStaff: false, likedItemIds: new Set() }).activity?.routePreview).not.toBeNull();
  });

  it('routeForViewer with the youth read (birthday-year, athletes/[id]/runs, feed item full route)', async () => {
    const { routeForViewer } = await import('@/lib/privacy/route-trim');
    const pts = [{ lat: 32, lng: 34 }, { lat: 32.01, lng: 34.01 }, { lat: 32.02, lng: 34.02 }];
    const youth = { ids: new Set([NOA]), failed: false };
    expect(routeForViewer(pts, { athleteId: KOBI, isStaff: true }, NOA, youth, 'off')).toBeNull();
    expect(routeForViewer(pts, { athleteId: NOA, isStaff: false }, NOA, youth, 'off')).toBeNull();
    expect(routeForViewer(pts, { athleteId: NOA, isStaff: false }, KOBI, youth, 'off')).toBeNull();
    expect(routeForViewer(pts, { athleteId: DANA, isStaff: false }, DANA, youth, 'off')).toEqual(pts);
    expect(routeForViewer(pts, { athleteId: DANA, isStaff: false }, DANA, undefined, 'off')).toEqual(pts);
  });

  it('race-live: a youth position is never written, and the phone POST says so', async () => {
    const { writePosition } = await import('@/lib/race-live/server');
    const db = fakeDb() as never;
    const youthWrite = await writePosition(db, { event_id: 'ev1', athlete_id: NOA, lat: 1, lon: 1, source: 'phone' });
    expect((youthWrite.error as { code?: string }).code).toBe('youth_no_live_location');
    expect((await writePosition(db, { event_id: 'ev1', athlete_id: ROY, lat: 1, lon: 1, source: 'livetrack' })).error).toBeNull();
    const { POST } = await import('@/app/api/race-live/[eventId]/position/route');
    const { NextRequest } = await import('next/server');
    h.user = YOUTH_U;
    const r = await POST(new NextRequest('http://x/api/race-live/ev1/position', { method: 'POST', body: JSON.stringify({ lat: 1, lon: 1, distanceM: 10, elapsedSec: 5, at: new Date().toISOString() }) }), { params: Promise.resolve({ eventId: 'ev1' }) });
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe('youth_no_live_location');
  });

  it('pins: the live board drops youth positions and gives a youth viewer no map', () => {
    const src = readFileSync(join(__dirname, '..', 'lib/race-live/server.ts'), 'utf8');
    expect(src).toMatch(/noMapForViewer = youth\.failed \|\| \(!!viewerId && youth\.ids\.has\(viewerId\)\)/);
    expect(src).toMatch(/posRows = \(posRowsRaw \|\| \[\]\)\.filter\(\(r: \{ athlete_id: unknown \}\) => !youth\.ids\.has\(String\(r\.athlete_id\)\)\)/);
  });

  it('stripGps / gpsWithheld', async () => {
    const { stripGps, gpsWithheld } = await import('@/lib/youth/world');
    expect(stripGps({ id: 1, gps_points: [1], start_lat: 1, start_lng: 2, summary_polyline: 'x', has_polyline: true, distance: 5 }))
      .toEqual({ id: 1, gps_points: null, start_lat: null, start_lng: null, summary_polyline: null, has_polyline: false, distance: 5 });
    const y = { ids: new Set([NOA]), failed: false };
    expect(gpsWithheld(y, { athleteId: DANA, isStaff: false }, DANA)).toBe(false);
    expect(gpsWithheld(y, { athleteId: KOBI, isStaff: true }, NOA)).toBe(true);
    expect(gpsWithheld(y, { athleteId: NOA, isStaff: false }, KOBI)).toBe(true);
    expect(gpsWithheld({ ids: new Set(), failed: false }, { athleteId: NOA, isStaff: false }, NOA)).toBe(false);
    expect(gpsWithheld({ ids: new Set(), failed: true }, { athleteId: DANA, isStaff: false }, DANA)).toBe(true);
  });
});

describe('the gate itself (lib/youth/world.ts through callerVisibility / hiddenFromCaller / isTestCaller)', () => {
  it('callerVisibility: adult hides every youth; youth sees self + staff (F4); staff see all', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const db = fakeDb() as never;
    const adult = await callerVisibility(db, DANA_U);
    expect(adult.scope).toBeNull();
    expect([DANA, ROY, KOBI, YAEL, NOA].map(adult.sees)).toEqual([true, true, true, false, false]);
    const youth = await callerVisibility(db, YOUTH_U);
    expect([...youth.scope!.athleteIds].sort()).toEqual([YAEL, KOBI].sort());
    // The youth group holds another youth, so it is not the caller's alone.
    expect([...youth.scope!.groupIds]).toEqual([]);
    expect([DANA, ROY, KOBI, YAEL, NOA, 'unknown-id'].map(youth.sees)).toEqual([false, false, true, true, false, false]);
    expect(youth.hidden.has('unknown-id')).toBe(true);
    const staff = await callerVisibility(db, STAFF_U);
    expect(staff.hidden.size).toBe(0);
  });

  it('youthCallerVisibility (pure): a group whose only non-staff member is the caller stays; a coach marked youth is still staff', async () => {
    const { youthCallerVisibility } = await import('@/lib/youth/world');
    const { visibilityFromIds } = await import('@/lib/athletes/test-accounts');
    const base = await visibilityFromIds(fakeDb() as never, YOUTH_U, new Set());
    const SOLO = '00000000-0000-4000-8000-0000000000b8';
    const roster = [
      { id: YAEL, group_id: SOLO, status: 'active', role: 'u21' },
      { id: KOBI, group_id: SOLO, status: 'active', role: 'coach' },
      { id: NOA, group_id: YG, status: 'active', role: 'coach' },
      { id: ROY, group_id: G1, status: 'active', role: 'runner' },
    ];
    const v = youthCallerVisibility(base, new Set([YAEL, NOA]), roster, YAEL);
    expect([...v.scope!.groupIds]).toEqual([SOLO]);
    expect([YAEL, KOBI, NOA, ROY].map(v.sees)).toEqual([true, true, true, false]);
  });

  it('hiddenFromCaller', async () => {
    const { hiddenFromCaller } = await import('@/lib/athletes/test-accounts');
    const db = fakeDb() as never;
    expect(await hiddenFromCaller(db, DANA_U, ROY)).toBe(false);
    expect(await hiddenFromCaller(db, DANA_U, NOA)).toBe(true);
    expect(await hiddenFromCaller(db, YOUTH_U, NOA)).toBe(true);
    expect(await hiddenFromCaller(db, YOUTH_U, KOBI)).toBe(false);
    expect(await hiddenFromCaller(db, YOUTH_U, ROY)).toBe(true);
    expect(await hiddenFromCaller(db, YOUTH_U, YAEL)).toBe(false);
    expect(await hiddenFromCaller(db, STAFF_U, NOA)).toBe(false);
  });

  it('isTestCaller answers yes for a youth caller (the club-wide lists are empty for them)', async () => {
    const { isTestCaller } = await import('@/lib/athletes/test-caller-scope');
    const db = fakeDb() as never;
    expect(await isTestCaller(db, YOUTH_U)).toBe(true);
    expect(await isTestCaller(db, DANA_U)).toBe(false);
    expect(await isTestCaller(db, STAFF_U)).toBe(false);
  });

  it('fails CLOSED: a youth read error leaves a member with only themselves', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const base = fakeDb();
    const broken = { ...base, from: (t: string) => {
      const b = base.from(t) as Record<string, any>;
      const eq = b.eq;
      b.eq = (k: string, v: unknown) => (k === 'is_youth' ? { then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(res) } : eq(k, v));
      return b;
    } };
    const vis = await callerVisibility(broken as never, DANA_U);
    expect([DANA, ROY, NOA].map(vis.sees)).toEqual([true, false, false]);
  });

  it('a missing is_youth column (migration 414 not pasted) is NOT an error: nothing changes', async () => {
    const { youthAthleteIds } = await import('@/lib/youth/world');
    const db = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { code: '42703', message: 'column athletes.is_youth does not exist' } }) }) }) } as never;
    const r = await youthAthleteIds(db);
    expect(r.failed).toBe(false);
    expect(r.ids.size).toBe(0);
  });

  it('fast path: with no youth rows an adult\'s visibility is exactly what it was', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const { withPendingHidden } = await import('@/lib/athletes/test-caller-scope');
    const { visibilityFromIds } = await import('@/lib/athletes/test-accounts');
    h.tables.athletes = h.tables.athletes.map((a) => ({ ...a, is_youth: false, role: a.role === 'u21' ? 'runner' : a.role }));
    h.testIds = new Set([ROY]);
    const db = fakeDb() as never;
    const now = await callerVisibility(db, DANA_U);
    const before = withPendingHidden(await visibilityFromIds(db, DANA_U, new Set([ROY])), new Set(), DANA_U);
    expect(now.scope).toEqual(before.scope);
    expect([...now.hidden]).toEqual([...before.hidden]);
    expect([DANA, ROY, NOA, YAEL, KOBI].map(now.sees)).toEqual([DANA, ROY, NOA, YAEL, KOBI].map(before.sees));
  });

  it('sameWorldRecipients: nothing between two athletes when either is youth, youth↔youth included (staff excepted)', async () => {
    const { sameWorldRecipients } = await import('@/lib/youth/world');
    const db = fakeDb() as never;
    expect((await sameWorldRecipients(db, NOA, [YAEL, DANA, ROY, KOBI])).sort()).toEqual([KOBI]);
    expect(await sameWorldRecipients(db, NOA, [NOA])).toEqual([NOA]);
    expect((await sameWorldRecipients(db, ROY, [YAEL, DANA, KOBI])).sort()).toEqual([DANA, KOBI].sort());
    expect((await sameWorldRecipients(db, KOBI, [YAEL, DANA])).sort()).toEqual([YAEL, DANA].sort());
  });

  it('suppressedForActor (every member-to-member notification) blocks the crossing', async () => {
    const { suppressedForActor } = await import('@/lib/push');
    expect(await suppressedForActor(NOA, DANA)).toBe(true);
    expect(await suppressedForActor(ROY, YAEL)).toBe(true);
    expect(await suppressedForActor(NOA, YAEL), 'F4: youth to youth').toBe(true);
    expect(await suppressedForActor(KOBI, YAEL), 'staff reach a youth').toBe(false);
    expect(await suppressedForActor(ROY, DANA)).toBe(false);
    expect(await suppressedForActor(NOA, KOBI)).toBe(false);
  });

  it('clubHiddenIds: test accounts + youth; throws (fails closed) on a failed youth read', async () => {
    const { clubHiddenIds, clearYouthCache } = await import('@/lib/youth/world');
    const ids = await clubHiddenIds(fakeDb() as never, new Set(['t1']));
    expect([...ids].sort()).toEqual(['t1', NOA, YAEL].sort());
    // With no good list in the cache (a cold instance), a failed read fails closed.
    clearYouthCache();
    const broken = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) }) } as never;
    await expect(clubHiddenIds(broken, new Set())).rejects.toThrow();
  });
});

describe('source pins: the shared club lists and the fan-outs leave the youth out', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  it.each([
    ['app/api/groups/leaderboard/route.ts', /clubHiddenIds\(supabase, testAccountIds\(supabase\)\)/],
    ['app/api/groups/standings/route.ts', /clubHiddenIds\(supabase, testAccountIds\(supabase\)\)/],
    ['lib/prs/club-records-store.ts', /clubHiddenIds\(supabase as never, testAccountIds\(supabase as never\)\)/],
    ['lib/feed/club-stories.ts', /clubHiddenIds\(db, testAccountIds\(db\)\)/],
    ['lib/feed/birthday-publish.ts', /clubHiddenIds\(supabase, testAccountIds\(supabase\)\)/],
    ['app/api/club/upcoming/route.ts', /clubHiddenIds\(supabase, testAccountIds\(supabase\)\)/],
    ['app/api/groups/route.ts', /forYouthWorld\(forCaller\(body, auth\.user, testIds\), auth\.user, youth\)/],
    ['lib/push.ts', /sameWorldRecipients\(supabase, activity\.athleteId/],
    ['lib/feed/notify.ts', /sameWorldRecipients\(createServerClient\(\), actorAthleteId, \[authorAthleteId\]\)/],
    ['lib/feed/context.ts', /youth: await youthRead/],
    ['app/api/pack-stories/route.ts', /youth/],
  ])('%s', (file, pin) => {
    expect(read(file)).toMatch(pin);
  });
});
