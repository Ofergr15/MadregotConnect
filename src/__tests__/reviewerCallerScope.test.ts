import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { expectIosContract } from './helpers/ios-contract';

/**
 * App Review (01.12), security review HIGH: a TEST-ACCOUNT caller (the "Apple Reviewer") sees only
 * itself and the members of its demo group — never a real member's name, photo, GPS or birthday.
 * reviewerVisibility.test.ts covers the other direction (members never see the reviewer).
 *
 * One test per member-facing route: the reviewer's answer carries no real member, and a real
 * member's answer is unchanged (still names the club). The check is on the whole JSON body, so a
 * real name anywhere in it — a liker, an embedded athlete, an actor — fails the test.
 */

const COACH = '30f056a7-c651-490e-8356-615ea9eff097';
const REVIEWER = 'a99e0000-0000-4000-8000-000000000001';
const BUDDY = 'a99e0000-0000-4000-8000-0000000000b0';
const DANA = '00000000-0000-4000-8000-00000000da0a';
const ROY = '00000000-0000-4000-8000-0000000000e0';
const DEMO = 'a99e0000-0000-4000-8000-000000000002';
const G1 = '00000000-0000-4000-8000-0000000000g1'.replace('g', 'a');
const REAL = 'Roy Realmember';
/** The real member's feed item (feed_items[0], authored by Roy). */
const ITEM_REAL = '00000000-0000-4000-8000-00000000f000';
const BUDDY_NAME = 'Demo Buddy';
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
const REV_U: Caller = { athleteId: REVIEWER, isStaff: false, isSuperUser: false, role: 'runner', email: 'rev@x', canApprove: false, isCoreRunner: false };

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

const athlete = (id: string, name: string, group: string, extra: Row = {}): Row => ({
  id, name, avatar_url: `https://img/${id}.jpg`, group_id: group, status: 'active', coach_id: COACH, approved: true,
  role: 'runner', is_super_user: false, gender: 'male', birth_date: '1990-12-03', email: `${id}@x`, ...extra,
});

beforeEach(() => {
  h.raceRunners = [ROY, BUDDY, REVIEWER].map((a) => ({ athleteId: a, name: a === ROY ? REAL : a === BUDDY ? BUDDY_NAME : 'Apple Reviewer', bib: null, goalSec: null, finishSec: 2400, source: 'manual', position: { lat: 32.1, lng: 34.8 } }));
  const entry = (a: string, sec: number) => ({ athleteId: a, name: a === ROY ? REAL : BUDDY_NAME, groupId: null, gender: 'male', seconds: sec, date: '2026-11-01', activityId: null, activityName: null, fromSegment: false, source: 'auto' });
  h.snapshot = { computedAt: '2026-11-30T00:00:00Z', athleteCount: 3, buckets: [{ key: '5k', label: '5K', meters: 5000, entries: [entry(ROY, 1100), entry(BUDDY, 1300)] }],
    breaks: { '5k': { [ROY]: [{ date: '2026-11-01', seconds: 1100, activityId: null, activityName: null }], [BUDDY]: [] } } };
  h.testIds = new Set([REVIEWER, BUDDY]);
  h.user = DANA_U;
  const people = [
    athlete(DANA, 'Dana Member', G1),
    athlete(ROY, REAL, G1),
    athlete(REVIEWER, 'Apple Reviewer', DEMO, { is_test_account: true }),
    athlete(BUDDY, BUDDY_NAME, DEMO, { is_test_account: true }),
  ];
  const emb = (id: string) => { const a = people.find((p) => p.id === id)!; return { id, name: a.name, avatar_url: a.avatar_url }; };
  h.tables = {
    athletes: people,
    groups: [{ id: G1, name: 'Group 1', coach_id: COACH }, { id: DEMO, name: 'Review Demo', coach_id: COACH }],
    feed_items: [ROY, BUDDY, REVIEWER, DANA].map((a, i) => ({
      id: `00000000-0000-4000-8000-00000000f00${i}`, type: 'activity', author_athlete_id: a, deleted_at: null,
      occurred_at: `2026-11-2${i}T06:00:00Z`, body: null, like_count: 0, comment_count: 0, payload: {}, athletes: emb(a),
    })),
    feed_likes: [ROY, BUDDY].map((a) => ({ feed_item_id: ITEM_REAL, athlete_id: a, created_at: '2026-11-30', athletes: emb(a) })),
    feed_comments: [ROY, BUDDY].map((a, i) => ({ id: `c${i}`, feed_item_id: ITEM_REAL, athlete_id: a, body: 'great run', created_at: '2026-11-30', deleted_at: null, athletes: emb(a) })),
    workout_attendance: [ROY, BUDDY, REVIEWER].map((a) => ({
      athlete_id: a, attending: true, week_start_date: '2026-11-29', day_of_week: 2, group_label: 'pack 1',
      athletes: { name: emb(a).name, avatar_url: emb(a).avatar_url, groups: { name: 'x' } },
    })),
    events: [{ id: 'ev1', capacity: null, kind: 'race', name: 'Club 10K', date: '2099-01-01', status: 'published' }],
    event_registrations: [ROY, BUDDY, REVIEWER].map((a) => ({ event_id: 'ev1', athlete_id: a, status: 'registered', created_at: '2026-11-01', athletes: emb(a) })),
    photo_tags: [ROY, BUDDY].map((a) => ({ photo_id: 'p1', folder_id: FOLDER, athlete_id: a, tagged_by: a, status: 'approved', athletes: emb(a) })),
    race_results: [ROY, BUDDY].map((a, i) => ({ id: `rr${i}`, athlete_id: a, distance: '10k', seconds: 2400 + i, race_name: 'Club 10K', race_date: '2026-11-01', status: 'approved', approved: true })),
    athlete_activities: [ROY, BUDDY, REVIEWER, DANA].map((a, i) => ({
      id: `act${i}`, athlete_id: a, distance: 10000, duration: 3000, activity_type: 'running', start_time: `${new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10)}T05:00:00`,
      activity_name: `${a === ROY ? REAL : 'run'} morning`, average_pace: 300, garmin_activity_id: 1000 + i,
    })),
    // Dana's followers: Roy (real) and the demo buddy.
    run_photos: [{ id: 'p1', run_date: '2026-11-30', taken_at: '2026-11-30T06:00:00Z', drive_url: 'd', thumbnail_url: 't', filename: 'a.jpg',
      detected_faces: [ROY, BUDDY].map((a) => ({ id: `f-${a}`, athlete_id: a, athletes: emb(a) })) }],
    // Celebrations (a birthday circle for Roy) and a pinned club post that names him.
    ...{},
    athlete_follows: [ROY, BUDDY].map((a) => ({ follower_id: a, followee_id: DANA })).concat([ROY, BUDDY].map((a) => ({ follower_id: a, followee_id: REVIEWER }))),
    scheduled_notifications: [
      { id: 'n1', kind: 'run', title_he: `${REAL} finished a run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T06:00:00Z', status: 'sent', audience_type: 'all', audience_id: null, actor_athlete_id: ROY, actor: emb(ROY) },
      { id: 'n2', kind: 'like', title_he: `${BUDDY_NAME} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T07:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: REVIEWER, actor_athlete_id: BUDDY, actor: emb(BUDDY) },
      { id: 'n3', kind: 'like', title_he: `${REAL} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T08:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: DANA, actor_athlete_id: ROY, actor: emb(ROY) },
      { id: 'n4', kind: 'like', title_he: `${REAL} liked your run`, body_he: '', url: '/feed', last_sent_at: '2026-11-30T08:00:00Z', status: 'sent', audience_type: 'athlete', audience_id: REVIEWER, actor_athlete_id: ROY, actor: emb(ROY) },
    ],
  };
});

const as = async (u: Caller, run: () => Promise<Response>) => { h.user = u; return JSON.stringify(await (await run()).json()); };

/** The reviewer's answer names no real member; a real member's answer still does. */
async function scoped(run: () => Promise<Response>, opts: { buddy?: boolean } = {}) {
  const member = await as(DANA_U, run);
  expect(member, 'a real member still sees the club').toContain(REAL);
  const reviewer = await as(REV_U, run);
  expect(reviewer, 'the reviewer sees no real member').not.toContain(REAL);
  expect(reviewer).not.toContain('Dana Member');
  expect(reviewer).not.toContain(`img/${ROY}`);
  if (opts.buddy) expect(reviewer, 'its demo group is still there').toContain(BUDDY_NAME);
  return { member, reviewer };
}

const req = (path: string) => new Request(`http://x${path}`);

describe('a test-account caller sees only itself + its demo group', () => {
  it('GET /api/feed', async () => {
    const { GET } = await import('@/app/api/feed/route');
    await scoped(() => GET(req('/api/feed?limit=20')), { buddy: true });
  });

  it('GET /api/attendance/lineup', async () => {
    const { GET } = await import('@/app/api/attendance/lineup/route');
    await scoped(() => GET(req('/api/attendance/lineup?weekStart=2026-11-29&day=2')), { buddy: true });
    vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));   // names=all: from today to the end of next week
    try {
      await scoped(() => GET(req('/api/attendance/lineup?weekStart=2026-11-29&day=2&names=all')), { buddy: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('GET /api/events/[id]/registrations', async () => {
    const { GET } = await import('@/app/api/events/[id]/registrations/route');
    await scoped(() => GET(req('/api/events/ev1/registrations'), { params: Promise.resolve({ id: 'ev1' }) }), { buddy: true });
  });

  it('GET /api/athletes (the roster)', async () => {
    const { GET } = await import('@/app/api/athletes/route');
    await scoped(() => GET(req('/api/athletes')), { buddy: true });
  });

  it('GET /api/club/champions', async () => {
    const { GET } = await import('@/app/api/club/champions/route');
    await scoped(() => GET(req('/api/club/champions')), { buddy: true });
  });

  it('GET /api/athletes/discover', async () => {
    const { GET } = await import('@/app/api/athletes/discover/route');
    await scoped(() => GET(req('/api/athletes/discover')), { buddy: true });
  });

  it('GET /api/search (people + runs) and ?start=1 (pack)', async () => {
    const { GET } = await import('@/app/api/search/route');
    await scoped(() => GET(req('/api/search?q=re')));
    await scoped(() => GET(req('/api/search?q=morning')));
  });

  it('GET /api/club/today', async () => {
    const { GET } = await import('@/app/api/club/today/route');
    await scoped(() => GET(req('/api/club/today')), { buddy: true });
  });

  it('GET /api/notifications/inbox: own one-to-one rows from the demo group only', async () => {
    const { GET } = await import('@/app/api/notifications/inbox/route');
    h.user = DANA_U;
    expect(JSON.stringify(await (await GET(req(`/api/notifications/inbox?athleteId=${DANA}`))).json())).toContain(REAL);
    h.user = REV_U;
    const body = JSON.stringify(await (await GET(req(`/api/notifications/inbox?athleteId=${REVIEWER}`))).json());
    expect(body).not.toContain(REAL);
    expect(body).toContain(BUDDY_NAME);
  });

  it('GET /api/search?start=1 (the pack)', async () => {
    const { GET } = await import('@/app/api/search/route');
    await scoped(() => GET(req('/api/search?start=1')));
  });

  it('GET /api/feed/likes and /api/feed/comments on a real member\'s item', async () => {
    const likes = await import('@/app/api/feed/likes/route');
    const comments = await import('@/app/api/feed/comments/route');
    await scoped(() => likes.GET(req(`/api/feed/likes?itemId=${ITEM_REAL}`)));
    await scoped(() => comments.GET(req(`/api/feed/comments?itemId=${ITEM_REAL}`)));
    // The item itself is not there for the reviewer (feed/items/[id]), so neither is anything under it.
    h.user = REV_U;
    expect(await (await likes.GET(req(`/api/feed/likes?itemId=${ITEM_REAL}`))).json()).toEqual({ likers: [] });
    expect(await (await comments.GET(req(`/api/feed/comments?itemId=${ITEM_REAL}`))).json()).toEqual({ comments: [] });
  });

  it('GET /api/feed/items/[id]: a real member\'s item is not there for the reviewer', async () => {
    const { GET } = await import('@/app/api/feed/items/[id]/route');
    const get = () => GET(req(`/api/feed/items/${ITEM_REAL}`), { params: Promise.resolve({ id: ITEM_REAL }) });
    h.user = DANA_U;
    const ok = await get();
    expect(ok.status).toBe(200);
    expectIosContract('feed.item', await ok.json());
    h.user = REV_U;
    expect((await get()).status).toBe(404);
    // A club post (no author) neither.
    h.tables.feed_items.push({ id: '00000000-0000-4000-8000-00000000c1ab', type: 'announcement', author_athlete_id: null, deleted_at: null, occurred_at: '2026-11-30', payload: {} });
    expect((await GET(req('/api/feed/items/x'), { params: Promise.resolve({ id: '00000000-0000-4000-8000-00000000c1ab' }) })).status).toBe(404);
  });

  it('GET /api/athletes/[id]/connections: a real profile is not there; its own list names only the demo group', async () => {
    const { GET } = await import('@/app/api/athletes/[id]/connections/route');
    const get = (id: string) => GET(req(`/api/athletes/${id}/connections`), { params: Promise.resolve({ id }) });
    h.user = DANA_U;
    expect(JSON.stringify(await (await get(DANA)).json())).toContain(REAL);
    h.user = REV_U;
    expect((await get(DANA)).status).toBe(404);
    const own = JSON.stringify(await (await get(REVIEWER)).json());
    expect(own).not.toContain(REAL);
    expect(own).toContain(BUDDY_NAME);
  });

  it('GET /api/athletes/[id]/public: a real member\'s profile is not there', async () => {
    const { GET } = await import('@/app/api/athletes/[id]/public/route');
    const get = (id: string) => GET(req(`/api/athletes/${id}/public`), { params: Promise.resolve({ id }) });
    h.user = DANA_U;
    expect((await get(ROY)).status).not.toBe(404);
    h.user = REV_U;
    expect((await get(ROY)).status).toBe(404);
    expect((await get(BUDDY)).status).not.toBe(404);
  });

  it('GET /api/groups/leaderboard: the cached club board is not served to the reviewer', async () => {
    const { GET } = await import('@/app/api/groups/leaderboard/route');
    await scoped(() => GET(req('/api/groups/leaderboard')));
  });

  it('GET /api/club/upcoming: no real member\'s birthday', async () => {
    const { GET } = await import('@/app/api/club/upcoming/route');
    const { israelToday } = await import('@/lib/utils');
    h.tables.athletes = h.tables.athletes.map((a) => ({ ...a, birth_date: `1990-${israelToday().slice(5, 10)}` }));
    await scoped(() => GET(req('/api/club/upcoming')));
  });

  it('GET /api/photos?date=: no club photos (real faces) for the reviewer', async () => {
    const { GET } = await import('@/app/api/photos/route');
    const { NextRequest } = await import('next/server');
    await scoped(() => GET(new NextRequest('http://x/api/photos?date=2026-11-30')));
  });

  it('GET /api/photos/browse and /api/photos/browse/folder: no club albums for the reviewer', async () => {
    const browse = await import('@/app/api/photos/browse/route');
    const folder = await import('@/app/api/photos/browse/folder/route');
    await scoped(() => browse.GET(req('/api/photos/browse')));
    h.user = DANA_U;
    expect((await folder.GET(req('/api/photos/browse/folder?id=fold1'))).status).toBe(200);
    h.user = REV_U;
    expect((await folder.GET(req('/api/photos/browse/folder?id=fold1'))).status).toBe(404);
  });

  it('GET /api/group-chat: only the demo group\'s chat', async () => {
    const { GET } = await import('@/app/api/group-chat/route');
    // The pack chat is on for the whole club: what the reviewer does not get is left out by who they are, not by the switch.
    h.tables.feature_enablements = [{ feature: 'native_pack_chat', scope_type: 'club', scope_id: '*', enabled: true }];
    h.user = REV_U;
    const body = await (await GET(req('/api/group-chat'))).json() as { chats: Array<{ groupId: string }> };
    expect(body.chats.map((c) => c.groupId)).toEqual([DEMO]);
    // Even moved into a real group, the reviewer gets no real group's chat.
    h.tables.athletes = h.tables.athletes.map((a) => (a.id === REVIEWER ? { ...a, group_id: G1 } : a));
    const moved = await (await GET(req('/api/group-chat'))).json() as { chats: Array<{ groupId: string }> };
    expect(moved.chats).toEqual([]);
    h.user = DANA_U;
    const member = await (await GET(req('/api/group-chat'))).json() as { chats: Array<{ groupId: string }> };
    expect(member.chats.map((c) => c.groupId)).toEqual([G1]);
  });

  it('GET /api/feed/celebrations: no real member\'s birthday circle', async () => {
    const { GET } = await import('@/app/api/feed/celebrations/route');
    const { israelToday } = await import('@/lib/utils');
    h.tables.feed_items.push({ id: '00000000-0000-4000-8000-0000000b1d0a', type: 'announcement', author_athlete_id: null, deleted_at: null,
      occurred_at: new Date().toISOString(), payload: { birthdayOf: ROY, date: israelToday() }, like_count: 0, comment_count: 0 });
    await scoped(() => GET(req('/api/feed/celebrations')));
  });

  it('GET /api/feed/pinned: no club post for the reviewer', async () => {
    const { GET } = await import('@/app/api/feed/pinned/route');
    h.tables.feed_items = [{ id: '00000000-0000-4000-8000-00000000917a', type: 'announcement', author_athlete_id: null, deleted_at: null,
      occurred_at: '2026-11-30T00:00:00Z', pinned_until: '2099-01-01T00:00:00Z', payload: { title: `Mazal tov ${REAL}` }, body: `Mazal tov ${REAL}`, like_count: 0, comment_count: 0 }];
    await scoped(() => GET(req('/api/feed/pinned')));
  });

  it('GET /api/race-live/[eventId] (the live board: names + positions)', async () => {
    const { GET } = await import('@/app/api/race-live/[eventId]/route');
    const { NextRequest } = await import('next/server');
    await scoped(() => GET(new NextRequest('http://x/api/race-live/ev1'), { params: Promise.resolve({ eventId: 'ev1' }) }), { buddy: true });
  });

  it('GET /api/race-live/[eventId]/results', async () => {
    const { GET } = await import('@/app/api/race-live/[eventId]/results/route');
    const { NextRequest } = await import('next/server');
    await scoped(() => GET(new NextRequest('http://x/api/race-live/ev1/results'), { params: Promise.resolve({ eventId: 'ev1' }) }), { buddy: true });
  });

  it('GET /api/club/records (tables, history, buckets view)', async () => {
    const { GET } = await import('@/app/api/club/records/route');
    await scoped(() => GET(req('/api/club/records')), { buddy: true });
    await scoped(() => GET(req('/api/club/records?view=buckets')), { buddy: true });
  });

  it('GET /api/club/records/podium', async () => {
    const { GET } = await import('@/app/api/club/records/podium/route');
    await scoped(() => GET(req('/api/club/records/podium')), { buddy: true });
  });

  it('GET /api/records/weekly (the km board: readRoster with the viewer)', async () => {
    const weekly = await import('@/app/api/records/weekly/route');
    await scoped(() => weekly.GET(req('/api/records/weekly?period=month')), { buddy: true });
  });

  it('readRoster({ viewer }) — the roster behind records/champions, records/progress, club/records and the podium', async () => {
    const { readRoster } = await import('@/lib/records/server');
    const ids = async (viewer: Caller) => (await readRoster(fakeDb() as never, '2026-12-01', { keepId: viewer.athleteId, viewer })).map((p) => p.id).sort();
    expect(await ids(DANA_U)).toEqual([DANA, ROY].sort());
    expect(await ids(REV_U)).toEqual([REVIEWER, BUDDY].sort());
    expect(await ids({ athleteId: null, isStaff: true })).toEqual([DANA, ROY].sort());
  });

  // Run-together (meetups): the board and detail already hide a real host's run from the reviewer;
  // these two take a meetup id directly, so they must apply the same rule.
  const meetups = () => {
    const run = (id: string, host: string): Row => ({ id, host_athlete_id: host, visibility: 'club', audience: null, squad_id: null, date: '2099-01-01', start_time: '06:00', status: 'open', location: 'Park gate', capacity: null });
    h.tables.run_meetups = [run('mt-real', ROY), run('mt-demo', BUDDY)];
    h.tables.run_meetup_requests = [];
    h.tables.run_meetup_invites = [];
    for (const a of h.tables.athletes) a.phone = '0501234567';
  };

  it('GET /api/runs/meetups/[id]/wa: never a real member\'s WhatsApp number for the reviewer', async () => {
    meetups();
    const { GET } = await import('@/app/api/runs/meetups/[id]/wa/route');
    const wa = (u: Caller, id: string, to: string) => { h.user = u; return GET(req(`/api/runs/meetups/${id}/wa?to=${to}`), { params: Promise.resolve({ id }) }); };
    const member = await wa(DANA_U, 'mt-real', ROY);
    expect(member.status).toBe(200);
    expect((await member.json()).url).toContain('972501234567');
    // The reviewer: a real host's run doesn't exist, whoever it names.
    const rev = await wa(REV_U, 'mt-real', ROY);
    expect(rev.status).toBe(404);
    expect(JSON.stringify(await rev.json())).not.toMatch(/972|Roy/);
    // Its demo group's run still opens a chat to the demo buddy.
    expect((await wa(REV_U, 'mt-demo', BUDDY)).status).toBe(200);
    // And the other direction: a real member can't reach a test host's run.
    expect((await wa(DANA_U, 'mt-demo', BUDDY)).status).toBe(404);
  });

  it('POST /api/runs/meetups/requests: the reviewer can\'t join (and push) a real member\'s run', async () => {
    meetups();
    const { POST } = await import('@/app/api/runs/meetups/requests/route');
    const join = (u: Caller, meetupId: string) => {
      h.user = u;
      return POST(new Request('http://x/api/runs/meetups/requests', { method: 'POST', body: JSON.stringify({ meetupId }), headers: { 'content-type': 'application/json' } }));
    };
    expect((await join(REV_U, 'mt-real')).status).toBe(404);
    expect((await join(DANA_U, 'mt-real')).status).toBe(200);
    expect((await join(REV_U, 'mt-demo')).status).toBe(200);
    expect((await join(DANA_U, 'mt-demo')).status).toBe(404);
  });

  it('GET /api/photos/tags', async () => {
    const { GET } = await import('@/app/api/photos/tags/route');
    await scoped(() => GET(req(`/api/photos/tags?folderId=${FOLDER}`)), { buddy: true });
  });
});

describe('the gate itself (lib/athletes/test-accounts + test-caller-scope)', () => {
  it('callerVisibility: a member hides only test accounts; the reviewer sees only itself + the demo group; staff see all', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const db = fakeDb() as never;
    const member = await callerVisibility(db, DANA_U);
    expect(member.scope).toBeNull();
    expect([DANA, ROY, REVIEWER, BUDDY].map(member.sees)).toEqual([true, true, false, false]);
    const rev = await callerVisibility(db, REV_U);
    expect([...rev.scope!.athleteIds].sort()).toEqual([REVIEWER, BUDDY].sort());
    expect([...rev.scope!.groupIds]).toEqual([DEMO]);
    expect([DANA, ROY, REVIEWER, BUDDY, 'deleted-athlete'].map(rev.sees)).toEqual([false, false, true, true, false]);
    // `has` is an allow list: an id the roster read never returned is still hidden, and size is never 0.
    expect(rev.hidden.has('deleted-athlete')).toBe(true);
    expect(rev.hidden.size).toBeGreaterThan(0);
    const staff = await callerVisibility(db, { athleteId: null, isStaff: true });
    expect(staff.hidden.size).toBe(0);
  });

  it('callerVisibility fails CLOSED for the reviewer: no roster read → itself only', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const broken = { from: () => { throw new Error('db down'); } } as never;
    const rev = await callerVisibility(broken, REV_U, new Set([REVIEWER, BUDDY]));
    expect([REVIEWER, BUDDY, ROY].map(rev.sees)).toEqual([true, false, false]);
  });

  it('hiddenFromCaller — the per-athlete gate behind feed/items/[id], activities/details|stream|analysis, athletes/[id]/public|stats|runs|records/run, athletes/badges, birthday-year', async () => {
    const { hiddenFromCaller } = await import('@/lib/athletes/test-accounts');
    const db = fakeDb() as never;
    expect(await hiddenFromCaller(db, DANA_U, ROY)).toBe(false);
    expect(await hiddenFromCaller(db, DANA_U, REVIEWER)).toBe(true);
    expect(await hiddenFromCaller(db, REV_U, ROY)).toBe(true);
    expect(await hiddenFromCaller(db, REV_U, DANA)).toBe(true);
    expect(await hiddenFromCaller(db, REV_U, BUDDY)).toBe(false);
    expect(await hiddenFromCaller(db, REV_U, REVIEWER)).toBe(false);
    expect(await hiddenFromCaller(db, { athleteId: null, isStaff: true }, REVIEWER)).toBe(false);
  });

  it('hiddenPlus keeps an allow list an allow list (feed comments: + blocked members)', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const { hiddenPlus } = await import('@/lib/athletes/test-accounts');
    const rev = await callerVisibility(fakeDb() as never, REV_U);
    const both = hiddenPlus(rev.hidden, [BUDDY]);
    expect([ROY, BUDDY, REVIEWER, 'unknown'].map((id) => both.has(id))).toEqual([true, true, false, true]);
    expect([...hiddenPlus(new Set(['a']), ['b'])]).toEqual(['a', 'b']);
  });

  it('hiddenCountsByItem never ships the reviewer\'s roster-sized hidden set into the URL', async () => {
    const { callerVisibility } = await import('@/lib/athletes/test-caller-scope');
    const { hiddenCountsByItem } = await import('@/lib/feed/test-account-filter');
    const inCalls: string[] = [];
    const db = fakeDb();
    const spy = { from: (t: string) => { const b = db.from(t) as Record<string, (...a: unknown[]) => unknown>; const orig = b.in; b.in = (k: unknown, v: unknown) => { inCalls.push(String(k)); return orig(k, v); }; return b; } };
    const rev = await callerVisibility(fakeDb() as never, REV_U);
    const counts = await hiddenCountsByItem(spy as never, 'feed_likes', [ITEM_REAL], rev.hidden);
    expect(inCalls).toEqual(['feed_item_id']);
    expect(counts.get(ITEM_REAL)).toBe(1); // Roy's like; the buddy's stays visible
  });
});

describe('every member-facing route the reviewer can call goes through the gate (source pins)', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  // Behaviour is tested above or in the named file; these pin the call so a refactor can't drop it.
  it.each([
    ['app/api/activities/details/route.ts', /hiddenFromCaller\(supabase, caller, r\.athlete_id\)/],
    ['app/api/activities/stream/route.ts', /hiddenFromCaller\(supabase, caller, row\.athlete_id\)/],
    ['app/api/activities/analysis/route.ts', /hiddenFromCaller\(supabase, caller, row\.athlete_id\)/],
    ['app/api/athletes/[id]/stats/route.ts', /hiddenFromCaller\(supabase, caller, id\)/],
    ['app/api/athletes/[id]/runs/route.ts', /hiddenFromCaller\(supabase, caller, id\)/],
    ['app/api/athletes/[id]/records/run/[activityId]/route.ts', /hiddenFromCaller\(supabase, caller, id\)/],
    ['app/api/athletes/badges/route.ts', /hiddenFromCaller\(createServerClient\(\), caller, athleteId\)/],
    ['app/api/birthday-year/route.ts', /if \(await hiddenFromCaller\(supabase, caller, athleteId\)\) return NextResponse\.json\(\{ story: null \}\)/],
    ['lib/week-story/server.ts', /callerVisibility\(db as never, \{ athleteId, isStaff: false \}\)[\s\S]*?filter\(\(p\) => sees\(p\.id\)\)/],
    ['app/api/runs/meetups/route.ts', /callerVisibility\(db, \{ athleteId: viewerId/],
    ['app/api/runs/meetups/[id]/route.ts', /callerVisibility\(db, \{ athleteId: viewerId, isStaff \}, testIds\)/],
    ['app/api/runs/meetups/group-runs/route.ts', /callerVisibility\(db, \{ athleteId: viewerId/],
    ['app/api/runs/meetups/[id]/wa/route.ts', /callerVisibility\(db, \{ athleteId: me, isStaff: auth\.user\.isStaff \}\)/],
    ['app/api/runs/meetups/requests/route.ts', /callerVisibility\(db, \{ athleteId: me, isStaff: auth\.user\.isStaff \}\)\)\.sees\(meetup\.host_athlete_id\)/],
    ['app/api/surveys/[id]/route.ts', /callerVisibility\(supabase, caller\)/],
    ['app/api/records/champions/route.ts', /readRoster\(db, today, \{ keepId: caller\.athleteId, viewer: caller \}\)/],
    ['app/api/records/progress/route.ts', /readRoster\(db, today, \{ viewer: caller \}\)/],
    ['app/api/activities/[id]/kudos/route.ts', /const viewer = \{ athleteId: caller\.athleteId \?\? null,/],
    ['app/api/groups/route.ts', /if \(testCaller\) \{/],
  ])('%s', (file, pin) => {
    expect(read(file)).toMatch(pin);
  });
});
