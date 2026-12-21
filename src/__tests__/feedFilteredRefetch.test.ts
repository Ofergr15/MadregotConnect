import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T106 — GET /api/feed:
 * (a) a page the server-side filters (blocks, pending, test accounts) emptied, with more behind it, is
 *     re-read from its own end, at most MAX_EXTRA_FEED_READS times, instead of answering `items: []`
 *     with a nextCursor;
 * (b) a 500 answers the fixed body, never the raw error.
 * The real route runs against a fake feed_items table; the side readers are stubbed.
 */

type Row = { id: string; occurred_at: string; author_athlete_id: string | null; type: string; payload: null };
let feedRows: Row[] = [];
let feedError: unknown = null;
const feedReads: unknown[][][] = [];

function builder(table: string) {
  const ops: unknown[][] = [];
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'lt', 'order', 'limit']) {
    b[m] = (...args: unknown[]) => { ops.push([m, ...args]); return b; };
  }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    if (table !== 'feed_items') return Promise.resolve({ data: [], error: null }).then(res, rej);
    feedReads.push(ops);
    if (feedError) return Promise.resolve({ data: null, error: feedError }).then(res, rej);
    // Keyset: rows strictly after the cursor's id in the (fixture-sorted) order, then the limit.
    const or = ops.find((o) => o[0] === 'or')?.[1] as string | undefined;
    const afterId = or ? /id\.lt\.([0-9a-f-]+)\)/.exec(or)?.[1] : undefined;
    const start = afterId ? feedRows.findIndex((r) => r.id === afterId) + 1 : 0;
    const limit = ops.find((o) => o[0] === 'limit')?.[1] as number;
    return Promise.resolve({ data: feedRows.slice(start, start + limit), error: null }).then(res, rej);
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));

const ME = '11111111-1111-4111-8111-111111111111';
const BLOCKED = '22222222-2222-4222-8222-222222222222';
const MATE = '33333333-3333-4333-8333-333333333333';
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user: { athleteId: ME, isStaff: false, name: 'me', athleteStatus: 'active' } }),
}));
vi.mock('@/lib/moderation/blocks', () => ({ blockedAuthorIds: async () => new Set([BLOCKED]) }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set<string>() }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set<string>() }) }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (row: Row) => ({ id: row.id }) }));
vi.mock('@/lib/activities/strength-feed', () => ({
  strengthForFeed: async (_db: unknown, items: unknown[]) => items,
  strengthActivityIds: () => [],
  loadStrength: async () => ({ viewerHasFlag: false, setsById: new Map(), extrasById: new Map() }),
  applyStrength: (items: unknown[]) => items,
}));

const { GET, MAX_EXTRA_FEED_READS } = await import('@/app/api/feed/route');

/** `n` rows by `author`, newest first, continuing the minute countdown from `from`. */
const rows = (n: number, author: string, from: number): Row[] =>
  Array.from({ length: n }, (_, i) => {
    const k = from + i;
    return {
      id: `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`,
      occurred_at: new Date(Date.UTC(2026, 11, 11, 12, 0) - k * 60_000).toISOString(),
      author_athlete_id: author,
      type: 'activity',
      payload: null,
    };
  });

const get = async (qs = 'limit=2') => {
  const res = await GET(new Request(`http://x/api/feed?${qs}`));
  return { status: res.status, body: (await res.json()) as { items?: { id: string }[]; nextCursor?: string | null; error?: string; code?: string } };
};

beforeEach(() => {
  feedRows = [];
  feedError = null;
  feedReads.length = 0;
});

describe('feed: a fully filtered page is re-read (T106)', () => {
  it('re-reads past a blocked-only page and returns the next real items', async () => {
    feedRows = [...rows(2, BLOCKED, 0), ...rows(3, MATE, 2)];
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(feedReads).toHaveLength(2);
    // The re-read starts strictly after the last row of the emptied page.
    expect(feedReads[1].find((o) => o[0] === 'or')?.[1]).toContain(`id.lt.${feedRows[1].id}`);
    expect(body.items!.map((i) => i.id)).toEqual([feedRows[2].id, feedRows[3].id]);
    expect(body.nextCursor).toContain(feedRows[3].id);
  });

  it(`stops after ${MAX_EXTRA_FEED_READS} extra reads and hands back the cursor`, async () => {
    expect(MAX_EXTRA_FEED_READS).toBe(2);
    feedRows = [...rows(10, BLOCKED, 0), ...rows(2, MATE, 10)];
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(feedReads).toHaveLength(1 + MAX_EXTRA_FEED_READS);
    expect(body.items).toEqual([]);
    // The cursor walks the raw order: the end of the third read, so the client keeps paging from there.
    expect(body.nextCursor).toContain(feedRows[5].id);
  });

  it('does not re-read a partially filtered page', async () => {
    feedRows = [...rows(1, BLOCKED, 0), ...rows(4, MATE, 1)];
    const { body } = await get();
    expect(feedReads).toHaveLength(1);
    expect(body.items!.map((i) => i.id)).toEqual([feedRows[1].id]);
    expect(body.nextCursor).toContain(feedRows[1].id);
  });

  it('does not re-read a fully filtered last page (hasMore false)', async () => {
    feedRows = rows(2, BLOCKED, 0);
    const { body } = await get();
    expect(feedReads).toHaveLength(1);
    expect(body).toEqual({ items: [], nextCursor: null });
  });
});

describe('feed: the 500 body is fixed (T106)', () => {
  it('answers Failed to load feed + code internal, never the raw error', async () => {
    feedError = { message: 'column feed_items.secret_col does not exist', code: '42703' };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { status, body } = await get();
    err.mockRestore();
    expect(status).toBe(500);
    expect(body).toEqual({ error: 'Failed to load feed', code: 'internal' });
    expect(JSON.stringify(body)).not.toContain('secret_col');
  });
});
