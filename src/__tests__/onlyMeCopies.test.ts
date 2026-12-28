import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** `only_me_everywhere`: the second copy (another source) of a run marked "רק אני", place by place through the real handlers; the badges, the place in the club and the squad line. Synthetic people. */
const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown }, snapshot: null as unknown, user: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user: h.user }), requireAthlete: async () => ({ ok: true, user: h.user }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }) }));
vi.mock('@/lib/records/gate', () => ({ recordsGate: async () => ({ out: null, caller: h.user }) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
vi.mock('@/lib/prs/club-records-store', async (orig) => ({
  ...(await orig<object>()), readClubRecords: async () => h.snapshot, getClubRecords: async () => ({ snapshot: h.snapshot, recomputed: false }),
}));
vi.mock('@/lib/records/server', async (orig) => ({
  ...(await orig<object>()), benchmarkBests: async () => [],
  readRoster: async () => ['ann', 'ben', 'cat'].map((id) => ({ id, name: id, avatarUrl: null, groupId: 'g1', groupIndex: 1, optOut: false, hidesPace: false, squadCompare: true })),
}));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set(), hiddenFromCaller: async () => false, hiddenPlus: (a: unknown) => a }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set(), sees: () => true }), isTestCaller: async () => false }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthWorldActive: async () => false, youthAthleteIds: async () => Object.assign(new Set(), { ids: new Set(), failed: false }) }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), isPendingAthlete: async () => false, pendingAthleteIds: async () => new Set() }));
vi.mock('@/lib/moderation/blocks', () => ({ blockedAuthorIds: async () => new Set() }));
vi.mock('@/lib/search/unlisted', () => ({ unlistedFor: async () => new Set() }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/activities/strength-feed', () => ({ strengthForFeed: async (_: unknown, items: unknown[]) => items, loadStrength: async () => ({}), strengthActivityIds: () => [], applyStrength: (items: unknown[]) => items }));
vi.mock('@/lib/feed/project', async (orig) => ({ ...(await orig<object>()), FEED_SELECT: '*', LIKER_SELECT: 'athlete_id', projectLike: () => null, projectFeedItem: (r: { id: string }) => ({ id: r.id }) }));
vi.mock('@/lib/feed/interaction-counts', async (orig) => ({ ...(await orig<object>()), likedByViewer: async () => new Set(), visibleInteractionCounts: async () => new Map() }));
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: async () => null }));

import { GET as detailsGet } from '@/app/api/activities/details/route';
import { GET as streamGet } from '@/app/api/activities/stream/route';
import { GET as analysisGet } from '@/app/api/activities/analysis/route';
import { POST as kudosPost } from '@/app/api/activities/[id]/kudos/route';
import { GET as statsGet } from '@/app/api/athletes/[id]/stats/route';
import { GET as badgesGet } from '@/app/api/athletes/badges/route';
import { GET as prsGet } from '@/app/api/athletes/prs/route';
import { GET as searchGet } from '@/app/api/search/route';
import { GET as todayGet } from '@/app/api/club/today/route';
import { GET as progressGet } from '@/app/api/records/progress/route';
import { GET as feedGet } from '@/app/api/feed/route';
import { GET as itemGet } from '@/app/api/feed/items/[id]/route';
import { POST as likePost } from '@/app/api/feed/like/route';
import { itemHiddenByAudience } from '@/lib/feed/audience';
import { recipientsWhoMaySee } from '@/lib/feed/author-gate';
import { onlyMeHidden } from '@/lib/feed/only-me';
import { searchRuns } from '@/lib/search/runs';

const id = (n: number) => `00000000-0000-4000-8000-0000000000c${n}`;
const [MARKED, COPY, OPEN, BENS] = [1, 2, 3, 4].map(id);
const member = (who: string) => ({ athleteId: who, groupId: 'g1', isStaff: false, isSuperUser: false, name: who, role: 'runner', roles: ['runner'], athleteStatus: 'active' });
const COACH = { ...member('coach'), isStaff: true, role: 'coach', roles: ['coach'] };
let db: ReturnType<typeof createMemoryDb>;
let marksDown = false;
let shapesDown = false;
const run = (rid: string, who: string, start: string, distance: number, duration: number) => ({
  id: rid, athlete_id: who, activity_name: 'tempo', activity_type: 'running', start_time: start, distance, duration, elapsed_duration: duration, moving_duration: duration, average_pace: 220,
  max_hr: null, average_hr: null, start_lat: null, start_lng: null, laps: null, splits: null, executed_workout: null, training_effect: null, garmin_activity_id: 1, strava_activity_id: null, apple_workout_uuid: null,
  has_polyline: false, elevation_gain: null, calories: null, workout_title: null, source: 'garmin',
  avg_cadence: null, avg_stride_length: null, vo2max: null, lap_count: null, location_name: null, perceived_rpe: null, perceived_feel: null, gps_points: null, shoe_id: null,
});
// Ann ran once this morning and two sources hold it; the day before she ran 20:00. Ben has 19:10.
const RUNS = [
  run(MARKED, 'ann', '2026-12-15T06:00:00', 5000, 1100), run(COPY, 'ann', '2026-12-15T06:00:20', 5040, 1104),
  run(OPEN, 'ann', '2026-12-14T06:00:00', 5000, 1200), run(BENS, 'ben', '2026-12-13T06:00:00', 5000, 1150),
];
const turn = (enabled: boolean) => { db.tables.feature_enablements = [{ feature: 'only_me_everywhere', scope_type: 'club', scope_id: '*', enabled }]; };
const marksRead = () => db.log.filter((q) => q.table === 'feed_items' && /activity_id, author_athlete_id, athlete_activities/.test(q.columns ?? '')).length;
const get = async (who: Record<string, unknown>, ask: () => Promise<Response>) => { h.user = who; return ask(); };
const body = async (who: Record<string, unknown>, ask: () => Promise<Response>) => { const r = await get(who, ask); expect(r.status).toBe(200); return r.json(); };
const json = (b: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
const byId = (rid: string) => ({ params: Promise.resolve({ id: rid }) });

beforeEach(() => {
  marksDown = shapesDown = false;
  vi.useFakeTimers({ now: new Date('2026-12-15T10:00:00Z'), toFake: ['Date'] });
  db = createMemoryDb({
    schema: {
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
      feed_items: ['id', 'type', 'author_athlete_id', 'activity_id', 'visibility', 'payload', 'body', 'media', 'deleted_at', 'occurred_at', 'like_count', 'comment_count'],
      feed_likes: ['id', 'feed_item_id', 'athlete_id', 'created_at'],
      athlete_activities: Object.keys(RUNS[0]),
      athletes: ['id', 'name', 'avatar_url', 'group_id', 'coach_id', 'status', 'role', 'extra_roles', 'is_super_user', 'email', 'approved', 'hr_trace_public', 'default_hidden_fields', 'is_test_account'],
      athlete_pr_overrides: ['athlete_id', 'bucket_key', 'seconds', 'achieved_on', 'note', 'hidden'], athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
      groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'], coaches: ['id', 'name'],
      weekly_plans: ['athlete_id', 'week_start_date', 'status', 'created_at', 'parsed_workouts'], day_sessions: ['session_date', 'title', 'published_at'],
      shoes: ['id', 'name'],
      badges: ['id', 'code', 'name_he', 'name_en', 'description_he', 'description_en', 'icon', 'icon_url', 'rule_type', 'active', 'created_at'],
      athlete_badges: ['athlete_id', 'badge_id', 'awarded_at', 'context'],
    },
    fail: (q) => (marksDown && q.table === 'feed_items' && /activity_id, author_athlete_id, athlete_activities/.test(q.columns ?? '')) || (shapesDown && q.table === 'athlete_activities' && q.columns === 'id, start_time, distance, duration')
      ? { code: 'XX000', message: 'down' } : null,
  });
  h.db = db;
  const T = db.tables;
  T.athlete_activities.push(...RUNS.map((r) => ({ ...r })));
  T.feed_items.push(...RUNS.map((r) => ({
    id: `f-${r.id}`, type: 'activity', author_athlete_id: r.athlete_id, activity_id: r.id, visibility: r.id === MARKED ? 'private' : 'club', payload: null, body: null, media: null, deleted_at: null, occurred_at: `${r.start_time}Z`, like_count: 0, comment_count: 0,
  })));
  T.athletes.push(...['ann', 'ben', 'cat'].map((who) => ({ id: who, name: who, avatar_url: null, group_id: 'g1', coach_id: 'c1', status: 'active', role: 'runner', extra_roles: [], is_super_user: false, email: null, approved: true, hr_trace_public: true, default_hidden_fields: [], is_test_account: false })));
  T.groups.push({ id: 'g1', name: 'Pack 1', coach_id: 'c1', pace_profile: null, created_at: '2026-01-01' });
  const brk = (r: (typeof RUNS)[0]) => ({ date: r.start_time, seconds: r.duration, activityId: r.id, activityName: r.activity_name });
  const entry = (r: (typeof RUNS)[0]) => ({ ...brk(r), athleteId: r.athlete_id, name: r.athlete_id, groupId: 'g1', gender: null, fromSegment: false, source: 'auto', note: null });
  h.snapshot = {
    computedAt: new Date(Date.now() - Math.random() * 1e6).toISOString(), athleteCount: 3,
    buckets: [{ key: '5k', label: '5', meters: 5000, entries: [entry(RUNS[0]), entry(RUNS[3])] }], breaks: { '5k': { ann: [brk(RUNS[2]), brk(RUNS[0])], ben: [brk(RUNS[3])] } },
  };
  turn(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); });

/** Is this run in the answer that this reader gets? */
type Place = (who: Record<string, unknown>, rid: string) => Promise<boolean>;
const status = (ask: (rid: string) => Promise<Response>): Place => async (who, rid) => {
  const s = (await get(who, () => ask(rid))).status;
  expect(marksDown ? [200, 404, 500] : [200, 404]).toContain(s); // one post by id says 500 when the marks were not read
  return s === 200;
};
const PLACES: Record<string, Place> = {
  'the run page': status((rid) => detailsGet(new Request(`http://x/api/activities/details?activityId=${rid}`))),
  'its stream': status((rid) => streamGet(new Request(`http://x/api/activities/stream?activityId=${rid}`))),
  'its analysis': status((rid) => analysisGet(new Request(`http://x/api/activities/analysis?activityId=${rid}`))),
  'its card by id': status((rid) => itemGet(new Request(`http://x/api/feed/items/f-${rid}`), byId(`f-${rid}`))),
  'the comments and likes of its card': async (who, rid) => !(await itemHiddenByAudience(db.client as never, `f-${rid}`, who as never)),
  'the search for runs': async (who, rid) => (await searchRuns(db.client as never, 'tempo', who)).runs.concat().some((r) => r.id === rid),
};

describe.each(Object.entries(PLACES))('a second copy of a marked run: %s', (_name, there) => {
  it('off: there as before, and the marks are not read', async () => {
    turn(false);
    expect(await there(member('ben'), COPY)).toBe(true);
    expect(marksRead()).toBe(0);
  });
  it('on: not there for a teammate; their other run is; the runner and staff get all', async () => {
    expect([await there(member('ben'), MARKED), await there(member('ben'), COPY), await there(member('ben'), OPEN)]).toEqual([false, false, true]);
    for (const who of [member('ann'), COACH]) expect(await there(who, COPY)).toBe(true);
    db.tables.feed_items[0].visibility = 'club';
    expect(await there(member('ben'), COPY)).toBe(true);
  });
  it('on, the marks not read: no run of somebody else; your own stay', async () => {
    marksDown = true;
    expect(await there(member('ben'), COPY)).toBe(false);
    expect(await there(member('ann'), COPY)).toBe(true);
  });
});

describe('a second copy of a marked run in the lists', () => {
  it('kudos and a like: the run is not in the feed', async () => {
    const kudos = (rid: string) => get(member('ben'), () => kudosPost(new Request('http://x/k', json({ athleteId: 'ben' })), byId(rid)));
    const like = (rid: string) => get(member('ben'), () => likePost(new Request('http://x/l', json({ itemId: `f-${rid}`, liked: true }))));
    expect([(await kudos(COPY)).status, (await like(COPY)).status]).toEqual([404, 404]);
    expect(db.tables.feed_likes).toEqual([]);
    expect([(await kudos(OPEN)).status, (await like(OPEN)).status]).toEqual([200, 200]);
    turn(false);
    expect([(await kudos(COPY)).status, (await like(COPY)).status]).toEqual([200, 200]);
  });

  it('the feed: without its card, and no push about it; marks not read = no page', async () => {
    const list = async (who: Record<string, unknown>) => ((await body(who, () => feedGet(new Request('http://x/api/feed')))).items as Array<{ id: string }>).map((i) => i.id);
    expect((await list(member('ben'))).sort()).toEqual([OPEN, BENS].map((x) => `f-${x}`));
    expect(await list(member('ann'))).toContain(`f-${COPY}`);
    expect(await recipientsWhoMaySee(db.client as never, `f-${COPY}`, ['ann', 'ben'])).toEqual(['ann']);
    expect(await recipientsWhoMaySee(db.client as never, `f-${OPEN}`, ['ann', 'ben'])).toEqual(['ann', 'ben']);
    marksDown = true;
    expect((await get(member('ben'), () => feedGet(new Request('http://x/api/feed')))).status).toBe(500);
    expect(await recipientsWhoMaySee(db.client as never, `f-${OPEN}`, ['ann', 'ben'])).toEqual([]);
    turn(false); marksDown = false;
    expect(await list(member('ben'))).toContain(`f-${COPY}`);
  });

  it("a person's last run in the search is their last open one", async () => {
    const last = async (who: Record<string, unknown>) => (await body(who, () => searchGet(new Request('http://x/api/search?q=ann&part=people')))).members[0].lastRunId;
    expect(await last(member('ben'))).toBe(OPEN);
    expect(await last(COACH)).toBe(COPY);
    marksDown = true;
    expect(await last(member('ben'))).toBeNull();
    turn(false);
    expect(await last(member('ben'))).toBe(COPY);
  });

  it("the club's today", async () => {
    const today = async (who: Record<string, unknown>) => { const b = await body(who, () => todayGet(new Request('http://x/api/club/today'))); return [b.runners, b.km, b.top.map((t: { activityId: string }) => t.activityId)]; };
    expect(await today(member('ben'))).toEqual([0, 0, []]);
    expect((await today(member('ann')))[0]).toBe(1);
    turn(false);
    expect(await today(member('ben'))).toEqual([1, 5, [COPY]]);
  });

  it('a profile: the recent runs, the week and the last days; km stay', async () => {
    const stats = (who: Record<string, unknown>) => body(who, () => statsGet(new Request('http://x/api/athletes/ann/stats'), byId('ann')));
    const own = await stats(member('ann'));
    expect(JSON.stringify(own)).toContain(COPY);
    const seen = await stats(member('ben'));
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(`${MARKED}|${COPY}`));
    expect(seen.recentRuns.map((r: { id: string }) => r.id)).toEqual([OPEN]);
    expect(seen.totalKm).toBe(own.totalKm);
    marksDown = true;
    const unread = await stats(member('ben'));
    expect(unread).toMatchObject({ recentRuns: [], missing: ['marks'], totalKm: own.totalKm });
    expect(JSON.stringify(unread)).not.toMatch(new RegExp(`${MARKED}|${COPY}|${OPEN}`));
    marksDown = false; turn(false);
    expect((await stats(member('ben'))).recentRuns.map((r: { id: string }) => r.id)).toContain(COPY);
  });

  it('the copies are asked for only for runners with a mark, and hidden when they were not read', async () => {
    const hidden = async () => [...(await onlyMeHidden(db.client as never, member('cat'), [COPY, OPEN, BENS].map((rid) => ({ id: rid, athlete_id: rid === BENS ? 'ben' : 'ann' })))).ids];
    expect(await hidden()).toEqual([COPY]);
    expect(db.log.filter((q) => q.table === 'athlete_activities').map((q) => q.filters.join())).toEqual([expect.not.stringContaining(BENS)]);
    shapesDown = true;
    expect(await hidden()).toEqual([COPY, OPEN, BENS]);
    expect(db.log.every((q) => q.op === 'select')).toBe(true);
  });
});

describe('what tells of a marked run without showing it', () => {
  it('badges: other members get no run, date or time with a badge; the rest of it stays', async () => {
    db.tables.badges.push(...['pr', 'km', 'none'].map((b, i) => ({ id: b, code: b, name_he: b, name_en: b, icon: 'i', rule_type: 'x', active: true, created_at: `2026-01-0${i + 1}` })));
    const pr = { activityId: MARKED, date: '2026-12-15', seconds: 1100 };
    db.tables.athlete_badges.push({ athlete_id: 'ann', badge_id: 'pr', awarded_at: '2026-12-15T07:00:00Z', context: pr }, { athlete_id: 'ann', badge_id: 'km', awarded_at: '2026-12-01T07:00:00Z', context: { raceCount: 3, activityId: MARKED } });
    const contexts = async (who: Record<string, unknown>) => (await body(who, () => badgesGet(new Request('http://x/api/athletes/badges?athleteId=ann')))).badges.map((b: { context: unknown }) => b.context);
    expect(await contexts(member('ben'))).toEqual([{}, { raceCount: 3 }, null]);
    for (const who of [member('ann'), COACH]) expect((await contexts(who))[0]).toEqual(pr);
    turn(false);
    expect((await contexts(member('ben')))[0]).toEqual(pr);
  });

  it('the place in the club on my records: on the table I get; none when the marks were not read', async () => {
    const rank = async (who: Record<string, unknown>) => (await body(who, () => prsGet(new Request('http://x/api/athletes/prs?athleteId=ben')))).distanceBests.find((b: { key: string }) => b.key === '5k').clubRank;
    expect(await rank(member('ben'))).toBe(1); // Ann's next best is 20:00
    expect(await rank(COACH)).toBe(2);
    marksDown = true;
    expect(await rank(member('ben'))).toBeNull();
    turn(false);
    expect(await rank(member('ben'))).toBe(2);
  });

  it('the squad line: without the marked run; not sent when the marks were not read', async () => {
    const progress = (who: Record<string, unknown>) => body(who, () => progressGet(new Request('http://x/api/records/progress?distance=5k')));
    const median = async (who: Record<string, unknown>) => (await progress(who)).squad?.median.at(-1);
    expect(await median(member('ben'))).toBe(1200);
    marksDown = true;
    const unread = await progress(member('ben'));
    expect(unread.squad).toBeNull();
    expect(unread.mine[0]).toMatchObject({ key: '5k', seconds: 1150 });
    turn(false);
    expect(await median(member('ben'))).toBe(1100);
  });
});
