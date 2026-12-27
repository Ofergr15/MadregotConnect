import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T121 — a coach's message to one pack (payload.audienceGroupId) is filtered on the SERVER, on every
 * feed read path: the feed list (incl. ?athlete=), the single item, pinned, comments, likes, and the
 * like/comment writes. The real handlers run against a fake feed_items table; side readers are stubbed.
 */

const PACK_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PACK_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const IN_A = '11111111-1111-4111-8111-111111111111';
const IN_B = '22222222-2222-4222-8222-222222222222';
const COACH = '33333333-3333-4333-8333-333333333333';
const PACK_POST = '00000000-0000-4000-8000-000000000001';
const CLUB_POST = '00000000-0000-4000-8000-000000000002';

type Row = { id: string; type: string; author_athlete_id: string | null; occurred_at: string; payload: Record<string, unknown> | null; deleted_at: null; pinned_until?: string; body: string };
const FEED: Row[] = [
  { id: PACK_POST, type: 'announcement', author_athlete_id: null, occurred_at: '2026-12-12T08:00:00.000Z', payload: { notificationId: 'n1', audienceGroupId: PACK_A }, deleted_at: null, pinned_until: '2099-01-01T00:00:00.000Z', body: 'דבוקה א — מחר 06:00' },
  { id: CLUB_POST, type: 'announcement', author_athlete_id: null, occurred_at: '2026-12-12T07:00:00.000Z', payload: { notificationId: 'n2' }, deleted_at: null, pinned_until: '2099-01-01T00:00:00.000Z', body: 'כל המועדון' },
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

let user = { athleteId: IN_A, groupId: PACK_A as string | null, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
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

beforeEach(() => {
  user = { athleteId: IN_A, groupId: PACK_A, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
});

describe('T121: the feed list', () => {
  it('a member of the pack gets the pack post in the feed JSON', async () => {
    const res = await listFeed();
    expect(res.status).toBe(200);
    expect(await ids(res)).toEqual([PACK_POST, CLUB_POST]);
  });

  it('a member of a different pack does not — not even its text', async () => {
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    const res = await listFeed();
    const text = await res.clone().text();
    expect(await ids(res)).toEqual([CLUB_POST]);
    expect(text).not.toContain(PACK_POST);
    expect(text).not.toContain('דבוקה א');
  });

  it('a caller with no pack does not (fails closed)', async () => {
    user = { ...user, athleteId: IN_B, groupId: null };
    expect(await ids(await listFeed())).toEqual([CLUB_POST]);
  });

  it('staff see it', async () => {
    user = { ...user, athleteId: COACH, groupId: null, isStaff: true };
    expect(await ids(await listFeed())).toEqual([PACK_POST, CLUB_POST]);
  });

  it('the types=announcement deck filters it too', async () => {
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    expect(await ids(await listFeed('?types=announcement'))).toEqual([CLUB_POST]);
  });
});

describe('T121: the single item', () => {
  it('404 for another pack, 200 for the pack and staff', async () => {
    expect((await getItem(PACK_POST)).status).toBe(200);
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    const res = await getItem(PACK_POST);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('דבוקה א');
    expect((await getItem(CLUB_POST)).status).toBe(200);
    user = { ...user, athleteId: COACH, groupId: null, isStaff: true };
    expect((await getItem(PACK_POST)).status).toBe(200);
  });
});

describe('T121: pinned', () => {
  it('another pack gets only the club pin', async () => {
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    expect(await ids(await pinned.GET(new Request('http://x/api/feed/pinned')))).toEqual([CLUB_POST]);
    user = { ...user, athleteId: IN_A, groupId: PACK_A };
    expect(await ids(await pinned.GET(new Request('http://x/api/feed/pinned')))).toEqual([PACK_POST, CLUB_POST]);
  });
});

describe('T121: comments, likes, like', () => {
  it('comments and likers of another pack\'s post read as not found', async () => {
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${PACK_POST}`))).status).toBe(404);
    expect((await likes.GET(new Request(`http://x/api/feed/likes?itemId=${PACK_POST}`))).status).toBe(404);
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${CLUB_POST}`))).status).toBe(200);
  });

  it('the pack itself reads them', async () => {
    expect((await comments.GET(new Request(`http://x/api/feed/comments?itemId=${PACK_POST}`))).status).toBe(200);
    expect((await likes.GET(new Request(`http://x/api/feed/likes?itemId=${PACK_POST}`))).status).toBe(200);
  });

  it('another pack cannot like or comment on it', async () => {
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    expect((await like.POST(new Request('http://x/api/feed/like', post({ itemId: PACK_POST })))).status).toBe(404);
    expect((await comments.POST(new Request('http://x/api/feed/comments', post({ itemId: PACK_POST, body: 'hi' })))).status).toBe(404);
  });
});

describe('T121: the rule', () => {
  it('a row without audienceGroupId is club-wide (no old post is ever hidden)', () => {
    expect(visibleToViewer({ payload: null }, { athleteId: IN_B, groupId: null, isStaff: false })).toBe(true);
    expect(visibleToViewer({ payload: { notificationId: 'x' } }, { athleteId: null, groupId: null, isStaff: false })).toBe(true);
  });

  it('the author always sees their own pack post', () => {
    expect(visibleToViewer({ payload: { audienceGroupId: PACK_A }, author_athlete_id: IN_B }, { athleteId: IN_B, groupId: PACK_B, isStaff: false })).toBe(true);
  });

  it('withoutOtherPacks keeps order', () => {
    const rows = [{ id: 1, payload: { audienceGroupId: PACK_B } }, { id: 2, payload: null }, { id: 3, payload: { audienceGroupId: PACK_A } }];
    expect(withoutOtherPacks(rows, { athleteId: IN_A, groupId: PACK_A, isStaff: false }).map((r) => r.id)).toEqual([2, 3]);
  });
});
