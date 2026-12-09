import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { countsFromHidden, likedByViewer, visibleInteractionCounts } from '@/lib/feed/interaction-counts';
import { visibleCount } from '@/lib/feed/test-account-filter';

/**
 * Task 257 (after #257 / #311): one run's kudos and comment counts are the same number on the
 * feed card, the run detail, the ❤️ toggle's answer and the notification inbox's 👍 state —
 * all from lib/feed/interaction-counts (+ visible-count). A run with 25 kudos (one from a test
 * account) and 4 comments (one by a test account, one deleted), seen by a member whose kudos is
 * the OLDEST one (past every preview cap).
 */

const ITEM = uid();
const ACTIVITY = uid();
const OWNER = uid();
const VIEWER = uid();
const TESTER = uid();
const GIVERS = Array.from({ length: 23 }, () => uid());

const h = vi.hoisted(() => ({ testIds: new Set<string>(), caller: { athleteId: '', isStaff: false, isSuperUser: false } }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({
  ...(await orig<typeof import('@/lib/athletes/test-accounts')>()),
  testAccountIds: async () => h.testIds,
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

function seed() {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'avatar_url'],
      feed_items: ['id', 'type', 'activity_id', 'author_athlete_id', 'like_count', 'comment_count', 'deleted_at', 'occurred_at'],
      feed_likes: ['id', 'feed_item_id', 'athlete_id', 'created_at'],
      feed_comments: ['id', 'feed_item_id', 'athlete_id', 'body', 'deleted_at', 'created_at'],
    },
    defaults: { feed_likes: () => ({ id: uid() }) },
  });
  for (const id of [OWNER, VIEWER, TESTER, ...GIVERS]) db.tables.athletes.push({ id, name: `n-${id.slice(-4)}`, avatar_url: null });
  // like_count / comment_count are the trigger's totals: every live row, test account included.
  db.tables.feed_items.push({ id: ITEM, type: 'activity', activity_id: ACTIVITY, author_athlete_id: OWNER, like_count: 25, comment_count: 3, deleted_at: null, occurred_at: '2026-11-28T06:00:00Z' });
  const at = (i: number) => new Date(Date.parse('2026-11-28T07:00:00Z') + i * 60_000).toISOString();
  db.tables.feed_likes.push({ id: uid(), feed_item_id: ITEM, athlete_id: VIEWER, created_at: at(0) }); // the oldest
  db.tables.feed_likes.push({ id: uid(), feed_item_id: ITEM, athlete_id: TESTER, created_at: at(1) });
  GIVERS.forEach((g, i) => db.tables.feed_likes.push({ id: uid(), feed_item_id: ITEM, athlete_id: g, created_at: at(i + 2) }));
  db.tables.feed_comments.push(
    { id: uid(), feed_item_id: ITEM, athlete_id: GIVERS[0], body: 'יפה', deleted_at: null, created_at: at(30) },
    { id: uid(), feed_item_id: ITEM, athlete_id: TESTER, body: 'test', deleted_at: null, created_at: at(31) },
    { id: uid(), feed_item_id: ITEM, athlete_id: GIVERS[1], body: 'כל הכבוד', deleted_at: null, created_at: at(32) },
    { id: uid(), feed_item_id: ITEM, athlete_id: GIVERS[2], body: 'x', deleted_at: '2026-11-28T08:00:00Z', created_at: at(33) },
  );
}

beforeEach(() => {
  seed();
  h.testIds = new Set([TESTER]);
  h.caller = { athleteId: VIEWER, isStaff: false, isSuperUser: false };
});

const viewer = { athleteId: VIEWER, isStaff: false };

describe('one source', { timeout: 60_000 }, () => {
  it('the shared numbers: 24 kudos and 2 comments for a member; staff see the stored totals', async () => {
    const row = db.tables.feed_items[0] as { id: string; like_count: number; comment_count: number };
    expect((await visibleInteractionCounts(db.client, [row], viewer)).get(ITEM)).toEqual({ likes: 24, comments: 2 });
    expect((await visibleInteractionCounts(db.client, [row], { athleteId: null, isStaff: true })).get(ITEM)).toEqual({ likes: 25, comments: 3 });
    // the feed card's projection uses the same pure arithmetic on the hidden maps it already has
    expect(countsFromHidden(row, new Map([[ITEM, 1]]), new Map([[ITEM, 1]]))).toEqual({ likes: 24, comments: 2 });
    expect(visibleCount(1, 5)).toBe(0);
  });

  it('run detail (GET /api/activities/{id}/kudos) = the shared count, and "given by me" is exact for the oldest kudos', async () => {
    const { GET } = await import('@/app/api/activities/[id]/kudos/route');
    const res = await GET(new Request(`http://x/api/activities/${ACTIVITY}/kudos?athleteId=${VIEWER}`), { params: Promise.resolve({ id: ACTIVITY }) });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.count).toBe(24);
    expect(body.givenByMe).toBe(true);
    expect(body.givers).toHaveLength(20);
    expect(JSON.stringify(body)).not.toContain(TESTER.slice(-4));
  });

  it('the ❤️ toggle answers the same count (unlike → 23, like again → 24)', async () => {
    vi.doMock('@/lib/auth-session', async (orig) => ({
      ...(await orig<object>()),
      requireAthlete: async () => ({ ok: true, user: { athleteId: VIEWER, name: 'v', isStaff: false } }),
    }));
    vi.doMock('@/lib/feed/notify', async (orig) => ({
      ...(await orig<object>()),
      loadFeedItemMeta: async () => ({ authorAthleteId: OWNER, type: 'activity' }),
      notifyFeedInteraction: async () => {},
    }));
    vi.resetModules();
    const { POST } = await import('@/app/api/feed/like/route');
    const toggle = async (likeCountAfter: number) => {
      db.tables.feed_items[0].like_count = likeCountAfter; // the trigger's job
      return (await POST(new Request('http://x/api/feed/like', { method: 'POST', body: JSON.stringify({ itemId: ITEM }) }))).json();
    };
    expect(await toggle(24)).toMatchObject({ liked: false, likeCount: 23 });
    expect(await toggle(25)).toMatchObject({ liked: true, likeCount: 24 });
    vi.doUnmock('@/lib/auth-session');
    vi.doUnmock('@/lib/feed/notify');
  });

  it('"liked by me" (feed card + inbox) is the same exact lookup', async () => {
    expect(await likedByViewer(db.client, [ITEM], VIEWER)).toEqual(new Set([ITEM]));
    expect(await likedByViewer(db.client, [ITEM], uid())).toEqual(new Set());
    expect(await likedByViewer(db.client, [ITEM], null)).toEqual(new Set());
    const { likedActivityIds } = await import('@/lib/feed/likes');
    expect(await likedActivityIds(db.client, VIEWER, [ACTIVITY])).toEqual(new Set([ACTIVITY]));
  });
});
