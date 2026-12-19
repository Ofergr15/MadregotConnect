import { beforeEach, describe, expect, it, vi } from 'vitest';
import { projectFeedItem, type FeedItem } from '@/lib/feed/project';
import { ranTogetherByItem, withRanTogether } from '@/lib/feed/group-runs';
import { AllowOnlyHidden } from '@/lib/athletes/test-accounts';

/**
 * #236 social layer: `kudos` (first 3 givers + count), `latestComment` and `ranTogether`.
 * The exposure rule under test: nobody the viewer can't see today — a blocked member, a test
 * account, a pending runner, a youth athlete for an adult, an adult for a youth caller — is
 * named, pictured or counted.
 */

// The hidden set (test accounts + pending + U21 youth, lib/athletes/test-caller-scope.ts) has
// its own suites; here it is a fixed set per test so the blocked half can be seen on its own.
let hiddenSet: Set<string> = new Set();
vi.mock('@/lib/feed/test-account-filter', async (orig) => ({
  ...(await orig<typeof import('@/lib/feed/test-account-filter')>()),
  hiddenInteractorsFor: async () => hiddenSet,
}));
vi.mock('@/lib/feed/plan-verdicts', () => ({ loadFeedPlanVerdicts: async () => new Map() }));
vi.mock('@/lib/activities/quality-name', () => ({ qualityNamesForPage: async () => new Map() }));

const { loadFeedContext, blockedBeyondHidden } = await import('@/lib/feed/context');

type Answer = { data: unknown; error: unknown };
function fakeDb(tables: Record<string, (filters: Array<[string, unknown]>) => Answer>) {
  const reads: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
  return {
    reads,
    client: {
      from(table: string) {
        const filters: Array<[string, unknown]> = [];
        reads.push({ table, filters });
        const b: Record<string, unknown> = {
          then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
            const h = tables[table];
            return Promise.resolve(h ? h(filters) : { data: [], error: null }).then(res, rej);
          },
        };
        for (const m of ['select', 'in', 'is', 'order', 'limit', 'eq', 'gte', 'lte']) {
          b[m] = (col: string, val: unknown) => { if (m === 'in' || m === 'eq') filters.push([col, val]); return b; };
        }
        return b;
      },
    },
  };
}

const like = (item: string, id: string, name = id) => ({ feed_item_id: item, athlete_id: id, created_at: '2026-12-01T07:00:00Z', athletes: { id, name, avatar_url: `https://cdn/${id}.jpg` } });
const comment = (item: string, id: string, at: string, body = `from ${id}`) => ({ id: `c-${id}-${at}`, feed_item_id: item, athlete_id: id, body, created_at: at, athletes: { id, name: id, avatar_url: null } });

// Newest first, as the real reads order them.
const LIKES = [like('i1', 'blocked'), like('i1', 'tester'), like('i1', 'a'), like('i1', 'b'), like('i1', 'c'), like('i1', 'd')];
const COMMENTS = [comment('i1', 'blocked', '2026-12-01T09:00:00Z'), comment('i1', 'tester', '2026-12-01T08:30:00Z'), comment('i1', 'a', '2026-12-01T08:00:00Z')];

function db(over: { blocks?: string[]; blockedLikesFail?: boolean } = {}) {
  return fakeDb({
    athlete_blocks: () => ({ data: (over.blocks ?? ['blocked']).map((b) => ({ blocked_athlete_id: b })), error: null }),
    feed_likes: (filters) => {
      // The blocked-givers count is the likes read filtered on athlete_id.
      const byAthlete = filters.find(([c]) => c === 'athlete_id');
      if (byAthlete) {
        if (over.blockedLikesFail) return { data: null, error: { message: 'boom' } };
        const ids = byAthlete[1] as string[];
        return { data: LIKES.filter((l) => ids.includes(l.athlete_id)), error: null };
      }
      return { data: LIKES, error: null };
    },
    feed_comments: () => ({ data: COMMENTS, error: null }),
  });
}

const ROW = { id: 'i1', type: 'post', author_athlete_id: 'author', body: 'x', media: [], payload: null, occurred_at: '2026-12-01T06:00:00Z', like_count: 6, comment_count: 3, athletes: { id: 'author', name: 'Author', avatar_url: null }, athlete_activities: null };
const viewer = { athleteId: 'me', isStaff: false };

beforeEach(() => { hiddenSet = new Set(['tester']); });

describe('kudos: first 3 givers + count, visible givers only', () => {
  it('a blocked giver and a hidden (test) giver are neither pictured nor counted', async () => {
    const { client } = db();
    const ctx = await loadFeedContext(client as never, [ROW], viewer);
    const item = projectFeedItem(ROW, ctx);
    expect(item.kudos?.givers.map((g) => g.athleteId)).toEqual(['a', 'b', 'c']);
    // 6 stored − 1 test account (likeCount) − 1 blocked.
    expect(item.likeCount).toBe(5);
    expect(item.kudos?.count).toBe(4);
    expect(JSON.stringify(item.kudos)).not.toMatch(/blocked|tester/);
  });

  it('the existing likePreview / likeCount are left exactly as they were (additive only)', async () => {
    const { client } = db();
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    expect(item.likePreview.map((l) => l.athleteId)).toEqual(['blocked', 'a', 'b']);
    expect(item.commentPreview.map((c) => c.author.athleteId)).toEqual(['a', 'blocked']);
  });

  it('a failed blocked-givers count ships no kudos at all rather than a count that may include them', async () => {
    const { client } = db({ blockedLikesFail: true });
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    expect(item.kudos).toBeUndefined();
    expect('kudos' in item).toBe(false);
  });

  it('nobody blocked: no extra likes read, and the count equals likeCount', async () => {
    hiddenSet = new Set();
    const { client, reads } = db({ blocks: [] });
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    const byAthleteList = reads.filter((r) => r.table === 'feed_likes' && r.filters.some(([c, v]) => c === 'athlete_id' && Array.isArray(v)));
    expect(byAthleteList).toHaveLength(0);
    expect(item.kudos?.count).toBe(item.likeCount);
  });

  it('a blocked member the hidden set already drops is subtracted once, not twice', async () => {
    const { client } = db({ blocks: ['blocked', 'tester'] });
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    expect(item.kudos?.count).toBe(4);
    expect(blockedBeyondHidden(new Set(['tester']), new Set(['blocked', 'tester', 'me']), 'me')).toEqual(['blocked']);
  });

  it('a youth caller (allow list = self + staff): nobody outside it is pictured or counted', async () => {
    hiddenSet = new AllowOnlyHidden(new Set(['me', 'a']), ['b', 'c', 'd', 'tester', 'blocked']);
    const { client } = db();
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    expect(item.kudos?.givers.map((g) => g.athleteId)).toEqual(['a']);
    expect(item.kudos?.count).toBe(1);
  });

  it('a freshly projected item with no resolved context carries no kudos / latestComment', () => {
    const item = projectFeedItem(ROW, { viewerAthleteId: 'me', viewerIsStaff: false, likedItemIds: new Set() });
    expect('kudos' in item).toBe(false);
    expect('latestComment' in item).toBe(false);
  });
});

describe('latestComment', () => {
  it('is the newest comment by someone the viewer can see: blocked and test commenters skipped', async () => {
    const { client } = db();
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    expect(item.latestComment?.author.athleteId).toBe('a');
    expect(item.latestComment?.body).toBe('from a');
  });

  it('is null when every comment is by someone hidden or blocked', async () => {
    hiddenSet = new Set(['tester', 'a']);
    const { client } = db();
    const item = projectFeedItem(ROW, await loadFeedContext(client as never, [ROW], viewer));
    expect(item.latestComment).toBeNull();
  });
});

// ─── ran together ────────────────────────────────────────────────────────────

const line = (lat0: number, n: number) => Array.from({ length: n }, (_, i) => ({ lat: lat0 + i * 0.001, lng: 34.78 }));
const ROUTE = line(32.08, 20);

function run(id: string, athleteId: string, over: { payload?: Record<string, unknown>; route?: typeof ROUTE | null; averagePace?: number | null } = {}): FeedItem {
  return {
    id, type: 'activity',
    author: { athleteId, name: `name-${athleteId}`, avatarUrl: `https://cdn/${athleteId}.jpg`, groupName: null, isStaff: false },
    body: null, media: [], payload: over.payload ?? null, occurredAt: '2026-12-01T06:00:00',
    likeCount: 0, commentCount: 0, likedByMe: false, likePreview: [], commentPreview: [], canDelete: false,
    activity: {
      id: `act-${id}`, athleteId, garminActivityId: null, activityName: null, activityType: 'running',
      startTime: '2026-12-01T06:00:00', distance: 10_000, duration: 3000, movingDuration: null,
      averagePace: over.averagePace === undefined ? 300 : over.averagePace, averageHr: 150, maxHr: 170, calories: 500,
      elevationGain: null, locationName: null, perceivedRpe: null, perceivedFeel: null,
      routePreview: over.route === undefined ? ROUTE : over.route, hasRoute: true, paceBands: null, planVerdict: null,
    },
  } as FeedItem;
}

describe('ranTogether', () => {
  it('lists the other runners on the same run, identity only, viewer first', () => {
    const items = withRanTogether([run('r1', 'x'), run('r2', 'me'), run('r3', 'y')], 'me');
    expect(items[0].ranTogether?.map((r) => r.athleteId)).toEqual(['me', 'y']);
    expect(items[1].ranTogether).toEqual([
      { athleteId: 'x', name: 'name-x', avatarUrl: 'https://cdn/x.jpg', itemId: 'r1' },
      { athleteId: 'y', name: 'name-y', avatarUrl: 'https://cdn/y.jpg', itemId: 'r3' },
    ]);
    // No stats ride along (maskHiddenStats stays the only source of those).
    expect(JSON.stringify(items[1].ranTogether)).not.toMatch(/pace|Hr|calories|distance|route/i);
  });

  it('an athlete whose card is not on the page (blocked, pending, test, youth — filtered upstream) never appears', () => {
    // The blocked runner ran the very same route at the same minute, but the route dropped
    // their card before projection, so it is not in `items`: the list cannot name them.
    const byItem = ranTogetherByItem([run('r1', 'x'), run('r3', 'y')], 'me');
    for (const list of byItem.values()) expect(list.map((r) => r.athleteId)).not.toContain('blocked');
    expect(byItem.get('r1')?.map((r) => r.athleteId)).toEqual(['y']);
  });

  it('an athlete who opted this run out of grouping (noGroupRun) is not listed and lists nobody', () => {
    const items = withRanTogether([run('r1', 'x'), run('r2', 'shy', { payload: { noGroupRun: true } }), run('r3', 'y')], 'me');
    expect(items[0].ranTogether?.map((r) => r.athleteId)).toEqual(['y']);
    expect(items[1].ranTogether).toEqual([]);
  });

  it('a youth run with its GPS withheld (projected for an adult) has no route and is never grouped', () => {
    const row = (id: string, athlete: string) => ({
      id, type: 'activity', author_athlete_id: athlete, body: null, media: [], payload: null, occurred_at: '2026-12-01T06:00:00Z',
      like_count: 0, comment_count: 0, athletes: { id: athlete, name: athlete, avatar_url: null },
      athlete_activities: {
        id: `act-${id}`, athlete_id: athlete, garmin_activity_id: null, activity_name: null, activity_type: 'running',
        start_time: '2026-12-01T06:00:00', distance: 10_000, duration: 3000, moving_duration: null, average_pace: 300,
        average_hr: null, max_hr: null, calories: null, elevation_gain: null, location_name: null, perceived_rpe: null,
        perceived_feel: null, route_preview: line(32.08, 40), has_polyline: true, splits: null,
      },
    });
    const ctx = { viewerAthleteId: 'me', viewerIsStaff: false, likedItemIds: new Set<string>(), youth: { ids: new Set(['kid']), failed: false } };
    const items = withRanTogether([row('r1', 'x'), row('r2', 'kid'), row('r3', 'y')].map((r) => projectFeedItem(r, ctx)), 'me');
    expect(items[1].activity?.routePreview).toBeNull();
    for (const it of items) expect(it.ranTogether?.map((r) => r.athleteId)).not.toContain('kid');
    expect(items[1].ranTogether).toEqual([]);
    expect(items[0].ranTogether?.map((r) => r.athleteId)).toEqual(['y']);
  });

  it('a runner who hid pace is still listed by name, and nothing of the hidden stat travels', () => {
    const items = withRanTogether([run('r1', 'x', { averagePace: null }), run('r2', 'y')], 'me');
    expect(items[1].ranTogether?.map((r) => r.athleteId)).toEqual(['x']);
    expect(Object.keys(items[1].ranTogether![0]).sort()).toEqual(['athleteId', 'avatarUrl', 'itemId', 'name']);
  });

  it('a solo run gets [], posts get no field at all', () => {
    const post = { ...run('p1', 'x'), type: 'post' as const, activity: null };
    const items = withRanTogether([run('r1', 'x'), post], 'me');
    expect(items[0].ranTogether).toEqual([]);
    expect('ranTogether' in items[1]).toBe(false);
  });
});
