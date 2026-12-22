import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * FU1 (after T121) — a staff message sent to three packs is three pack posts, one per pack. Staff read
 * all three, so the feed (and pinned) shows it ONCE, keyed by the originating message id. Members still
 * get only their own pack's copy. The real handlers run against a fake feed_items table.
 */

const PACK_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PACK_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PACK_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const IN_A = '11111111-1111-4111-8111-111111111111';
const IN_B = '22222222-2222-4222-8222-222222222222';
const COACH = '33333333-3333-4333-8333-333333333333';
const COPY_A = '00000000-0000-4000-8000-00000000000a';
const COPY_B = '00000000-0000-4000-8000-00000000000b';
const COPY_C = '00000000-0000-4000-8000-00000000000c';
const CLUB_POST = '00000000-0000-4000-8000-000000000002';
const MSG = 'msg-1';
const PIN = '2099-01-01T00:00:00.000Z';

type Row = { id: string; type: string; author_athlete_id: string | null; occurred_at: string; payload: Record<string, unknown> | null; deleted_at: null; pinned_until?: string; body: string };
const copy = (id: string, pack: string, ms: number): Row => ({
  id, type: 'announcement', author_athlete_id: null, occurred_at: `2026-12-12T08:00:00.${String(ms).padStart(3, '0')}Z`,
  payload: { message: true, messageId: MSG, audienceGroupId: pack }, deleted_at: null, pinned_until: PIN, body: 'כל הדבוקות — מחר 06:00',
});
let FEED: Row[] = [];
const baseFeed = (): Row[] => [
  copy(COPY_A, PACK_A, 3), copy(COPY_B, PACK_B, 2), copy(COPY_C, PACK_C, 1),
  { id: CLUB_POST, type: 'announcement', author_athlete_id: null, occurred_at: '2026-12-12T07:00:00.000Z', payload: { notificationId: 'n2' }, deleted_at: null, pinned_until: PIN, body: 'כל המועדון' },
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
const pinned = await import('@/app/api/feed/pinned/route');
const { oncePerMessage, packMessageKey } = await import('@/lib/feed/audience');

const ids = async (res: Response) => ((await res.json()) as { items: { id: string }[] }).items.map((i) => i.id);
const listFeed = () => feed.GET(new Request('http://x/api/feed'));
const staff = { athleteId: COACH, groupId: null, isStaff: true, isSuperUser: false, name: 'x', athleteStatus: 'active' };

beforeEach(() => {
  FEED = baseFeed();
  user = { athleteId: IN_A, groupId: PACK_A, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
});

describe('FU1: a message to three packs', () => {
  it('a staff caller sees it once (plus the club post)', async () => {
    user = staff;
    expect(await ids(await listFeed())).toEqual([COPY_A, CLUB_POST]);
  });

  it('a super user (not staff) sees it once too', async () => {
    user = { ...staff, isStaff: false, isSuperUser: true };
    expect(await ids(await listFeed())).toEqual([COPY_A, CLUB_POST]);
  });

  it('a member of pack A sees pack A\'s copy only', async () => {
    expect(await ids(await listFeed())).toEqual([COPY_A, CLUB_POST]);
  });

  it('a member of pack B gets B\'s copy and never A\'s', async () => {
    user = { ...user, athleteId: IN_B, groupId: PACK_B };
    const res = await listFeed();
    const text = await res.clone().text();
    expect(await ids(res)).toEqual([COPY_B, CLUB_POST]);
    expect(text).not.toContain(COPY_A);
  });

  it('pinned: staff get one pin for it, a member only their own pack\'s', async () => {
    user = staff;
    expect(await ids(await pinned.GET(new Request('http://x/api/feed/pinned')))).toEqual([COPY_A, CLUB_POST]);
    user = { athleteId: IN_B, groupId: PACK_B, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
    expect(await ids(await pinned.GET(new Request('http://x/api/feed/pinned')))).toEqual([COPY_B, CLUB_POST]);
  });

  it('two different messages to the same packs stay two items for staff', async () => {
    user = staff;
    FEED = [...baseFeed(), { ...copy('00000000-0000-4000-8000-0000000000d1', PACK_A, 0), payload: { messageId: 'msg-2', audienceGroupId: PACK_A } }];
    FEED.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
    expect((await ids(await listFeed())).length).toBe(3);
  });
});

describe('FU1: the key', () => {
  it('messageId first; else text + time; a club-wide row has none', () => {
    expect(packMessageKey({ payload: { audienceGroupId: PACK_A, messageId: 'm' } })).toBe('m:m');
    expect(packMessageKey({ payload: { audienceGroupId: PACK_A }, body: 'b', occurred_at: 't' })).toBe('t:t|b');
    expect(packMessageKey({ payload: { messageId: 'm' }, body: 'b', occurred_at: 't' })).toBeNull();
  });

  it('a scheduled send (no messageId, same cron tick) is one item for staff', () => {
    const rows = [PACK_A, PACK_B].map((p) => ({ payload: { notificationId: p, audienceGroupId: p }, body: 'b', occurred_at: 't' }));
    expect(oncePerMessage(rows, { athleteId: COACH, groupId: null, isStaff: true })).toHaveLength(1);
    expect(oncePerMessage(rows, { athleteId: IN_A, groupId: PACK_A, isStaff: false })).toHaveLength(2);
  });
});
