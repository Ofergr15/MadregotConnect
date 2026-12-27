import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ROLE-AUDIT S2 — a run marked "רק אני" (feed_items.visibility = 'private', written by PATCH
 * /api/feed/items/[id]) reaches its author, staff and the super user only, on every feed read path:
 * the list, the single item, pinned, comments, likes and the like/comment writes. Before this the
 * column was written and never read. Same harness as feedPackAudience.test.ts; synthetic data only.
 */

const AUTHOR = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const COACH = '33333333-3333-4333-8333-333333333333';
const PRIVATE_RUN = '00000000-0000-4000-8000-000000000011';
const CLUB_RUN = '00000000-0000-4000-8000-000000000012';
const GROUP_RUN = '00000000-0000-4000-8000-000000000013';

type Row = { id: string; type: string; author_athlete_id: string | null; occurred_at: string; payload: Record<string, unknown> | null; deleted_at: null; pinned_until?: string; body: string; visibility: string };
const FEED: Row[] = [
  { id: PRIVATE_RUN, type: 'activity', author_athlete_id: AUTHOR, occurred_at: '2026-12-12T08:00:00.000Z', payload: null, deleted_at: null, pinned_until: '2099-01-01T00:00:00.000Z', body: 'ריצה פרטית', visibility: 'private' },
  { id: CLUB_RUN, type: 'activity', author_athlete_id: MATE, occurred_at: '2026-12-12T07:00:00.000Z', payload: null, deleted_at: null, pinned_until: '2099-01-01T00:00:00.000Z', body: 'ריצה למועדון', visibility: 'club' },
  { id: GROUP_RUN, type: 'activity', author_athlete_id: AUTHOR, occurred_at: '2026-12-12T06:00:00.000Z', payload: null, deleted_at: null, body: 'ריצה לקבוצה', visibility: 'group' },
];

function builder(table: string) {
  const eqs: Array<[string, unknown]> = [];
  let single = false;
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'in', 'is', 'or', 'lt', 'gt', 'gte', 'order', 'limit', 'insert', 'update', 'delete']) {
    b[m] = () => b;
  }
  b.eq = (col: string, v: unknown) => { eqs.push([col, v]); return b; };
  b.maybeSingle = () => { single = true; return b; };
  b.single = () => { single = true; return b; };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    const rows = table === 'feed_items' ? FEED.filter((r) => eqs.every(([c, v]) => (r as Record<string, unknown>)[c] === v)) : [];
    return Promise.resolve({ data: single ? rows[0] ?? null : rows, error: null }).then(res, rej);
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));

let user = { athleteId: MATE, groupId: null as string | null, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user }),
  requireAthlete: async () => ({ ok: true, user }),
}));
vi.mock('@/lib/moderation/blocks', () => ({ blockedAuthorIds: async () => new Set<string>() }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/athletes/test-accounts', () => ({
  testAccountIds: async () => new Set<string>(),
  hiddenFromCaller: async () => false,
  hiddenPlus: (a: Set<string>) => a,
}));
vi.mock('@/lib/athletes/test-caller-scope', () => ({
  callerVisibility: async () => ({ scope: null, hidden: new Set<string>() }),
  isTestCaller: async () => false,
}));
vi.mock('@/lib/feed/test-account-filter', () => ({
  hiddenInteractorsFor: async () => new Set<string>(),
  withoutHiddenInteractors: <T,>(rows: T[]) => rows,
  visibleItemCount: async () => 0,
}));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/feed/project', () => ({
  FEED_SELECT: '*',
  LIKER_SELECT: '*',
  LIKE_PREVIEW_COUNT: 3,
  projectFeedItem: (row: Row) => ({ id: row.id, body: row.body }),
  projectLike: () => null,
}));
vi.mock('@/lib/activities/strength-feed', () => ({
  strengthForFeed: async (_db: unknown, items: unknown[]) => items,
  // #1306: the list route reads the strength columns beside the context and applies them itself.
  strengthActivityIds: () => [],
  loadStrength: async () => ({ viewerHasFlag: false, setsById: new Map(), extrasById: new Map() }),
  applyStrength: (items: unknown[]) => items,
}));
vi.mock('@/lib/features/server', () => ({ readEnablementRows: async () => ({ rows: [], failed: false }) }));

const feed = await import('@/app/api/feed/route');
const item = await import('@/app/api/feed/items/[id]/route');
const pinned = await import('@/app/api/feed/pinned/route');
const comments = await import('@/app/api/feed/comments/route');
const likes = await import('@/app/api/feed/likes/route');
const like = await import('@/app/api/feed/like/route');
const { visibleToViewer, withoutOtherPacks } = await import('@/lib/feed/audience');

const ids = async (res: Response) => ((await res.json()) as { items: { id: string }[] }).items.map((i) => i.id);
const listFeed = (qs = '') => feed.GET(new Request(`http://x/api/feed${qs}`));
const getItem = (id: string) => item.GET(new Request(`http://x/api/feed/items/${id}`), { params: Promise.resolve({ id }) });
const asAuthor = () => { user = { ...user, athleteId: AUTHOR }; };
const asStaff = () => { user = { ...user, athleteId: COACH, isStaff: true }; };
const asSuper = () => { user = { ...user, athleteId: null as unknown as string, isSuperUser: true }; };

beforeEach(() => {
  user = { athleteId: MATE, groupId: null, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
});

describe('S2: the feed list', () => {
  it('a teammate does not get the private run — not even its text', async () => {
    const res = await listFeed();
    const text = await res.clone().text();
    expect(await ids(res)).toEqual([CLUB_RUN, GROUP_RUN]);
    expect(text).not.toContain(PRIVATE_RUN);
    expect(text).not.toContain('ריצה פרטית');
  });

  it('nor on the author\'s own page (?athlete=)', async () => {
    expect(await ids(await listFeed(`?athlete=${AUTHOR}`))).not.toContain(PRIVATE_RUN);
  });

  it('the author, staff and the super user do', async () => {
    asAuthor();
    expect(await ids(await listFeed())).toEqual([PRIVATE_RUN, CLUB_RUN, GROUP_RUN]);
    asStaff();
    expect(await ids(await listFeed())).toEqual([PRIVATE_RUN, CLUB_RUN, GROUP_RUN]);
    asSuper();
    expect(await ids(await listFeed())).toContain(PRIVATE_RUN);
  });
});

describe('S2: the single item', () => {
  it('404 for a teammate, 200 for the author and staff', async () => {
    const res = await getItem(PRIVATE_RUN);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('ריצה פרטית');
    expect((await getItem(CLUB_RUN)).status).toBe(200);
    asAuthor();
    expect((await getItem(PRIVATE_RUN)).status).toBe(200);
    asStaff();
    expect((await getItem(PRIVATE_RUN)).status).toBe(200);
  });
});

describe('S2: pinned', () => {
  // The fake table ignores the pinned_until filter, so only the private row's presence is asserted.
  it('a teammate does not get the private pin; the author does', async () => {
    const mate = await ids(await pinned.GET(new Request('http://x/api/feed/pinned')));
    expect(mate).toContain(CLUB_RUN);
    expect(mate).not.toContain(PRIVATE_RUN);
    asAuthor();
    expect(await ids(await pinned.GET(new Request('http://x/api/feed/pinned')))).toContain(PRIVATE_RUN);
  });
});

describe('S2: comments, likes, like', () => {
  const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

  it('a teammate reads its comments and likers as not found', async () => {
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${PRIVATE_RUN}`))).status).toBe(404);
    expect((await likes.GET(new Request(`http://x/api/feed/likes?itemId=${PRIVATE_RUN}`))).status).toBe(404);
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${CLUB_RUN}`))).status).toBe(200);
  });

  it('the author and staff read them', async () => {
    asAuthor();
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${PRIVATE_RUN}`))).status).toBe(200);
    expect((await likes.GET(new Request(`http://x/api/feed/likes?itemId=${PRIVATE_RUN}`))).status).toBe(200);
    asStaff();
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${PRIVATE_RUN}`))).status).toBe(200);
  });

  it('a teammate cannot like or comment on it', async () => {
    expect((await like.POST(new Request('http://x/api/feed/like', post({ itemId: PRIVATE_RUN })))).status).toBe(404);
    expect((await comments.POST(new Request('http://x/api/feed/comments', post({ itemId: PRIVATE_RUN, body: 'hi' })))).status).toBe(404);
  });
});

describe('S2: the rule', () => {
  const v = (over: Partial<{ athleteId: string | null; groupId: string | null; isStaff: boolean; isSuperUser: boolean }> = {}) =>
    ({ athleteId: MATE, groupId: null, isStaff: false, ...over });

  it('private: the author, staff, the super user; nobody else, and not a caller with no athlete', () => {
    const row = { visibility: 'private', author_athlete_id: AUTHOR, payload: null };
    expect(visibleToViewer(row, v())).toBe(false);
    expect(visibleToViewer(row, v({ athleteId: null }))).toBe(false);
    expect(visibleToViewer(row, v({ athleteId: AUTHOR }))).toBe(true);
    expect(visibleToViewer(row, v({ isStaff: true }))).toBe(true);
    expect(visibleToViewer(row, v({ athleteId: null, isSuperUser: true }))).toBe(true);
  });

  it('a private row with no author is hidden from members', () => {
    expect(visibleToViewer({ visibility: 'private', author_athlete_id: null }, v({ athleteId: null }))).toBe(false);
  });

  it('club, group (no pack id) and a row read without the column keep the old answer', () => {
    for (const visibility of ['club', 'group', undefined, null]) {
      expect(visibleToViewer({ visibility, author_athlete_id: AUTHOR, payload: null }, v())).toBe(true);
    }
  });

  it('a private pack post is still private (visibility wins over the pack)', () => {
    expect(visibleToViewer({ visibility: 'private', author_athlete_id: AUTHOR, payload: { audienceGroupId: 'p' } }, v({ groupId: 'p' }))).toBe(false);
  });
});
