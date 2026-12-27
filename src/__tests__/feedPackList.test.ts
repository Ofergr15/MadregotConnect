import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isAfterFeedCursor } from '@/lib/feed/pagination';
import { packListFilter } from '@/lib/feed/squad-filter';

/**
 * Item 173: `?squad=<pack>` is the pack's runs and posts AND the messages sent to it. The real handler runs over a table that
 * answers the filters it is really given (both `or`s, the order and the limit). Whatever a list by pack shows, the club feed shows
 * the same person too: the checks are the same ones.
 */
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EMPTY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '11111111-1111-4111-8111-111111111112';
const OTHER = '22222222-2222-4222-8222-222222222222';
const WRITER = '33333333-3333-4333-8333-333333333333';

type Row = { id: string; type: string; author_athlete_id: string | null; occurred_at: string; payload: Record<string, unknown> | null; visibility?: string; deleted_at: string | null };
const h = vi.hoisted(() => ({
  feed: [] as unknown[], blocked: new Set<string>(), scope: null as null | { athleteIds: Set<string> }, hidden: new Set<string>(),
}));
const iid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let n = 0;
/** Newest first: every next row is a minute older, unless it says when. */
const row = (author: string | null, over: Partial<Row> = {}): Row => {
  n += 1;
  return { id: iid(n), type: author ? 'activity' : 'announcement', author_athlete_id: author, payload: null, deleted_at: null,
    occurred_at: new Date(Date.UTC(2026, 11, 20, 12) - n * 60_000).toISOString(), ...over };
};
const sentTo = (pack: string, over: Partial<Row> = {}) => row(null, { payload: { message: true, audienceGroupId: pack }, ...over });

/** What PostgREST does with one `or=(…)` of this route; anything else is an error, not a pass. */
function orTest(expr: string): (r: Row) => boolean {
  const after = /^occurred_at\.lt\.([^,]+),and\(occurred_at\.eq\.[^,]+,id\.lt\.([^)]+)\)$/.exec(expr);
  if (after) return (r) => isAfterFeedCursor(r, { time: after[1], id: after[2] });
  const pack = /^(?:author_athlete_id\.in\.\(([^)]+)\),)?payload->>audienceGroupId\.eq\.([0-9a-f-]{36})$/.exec(expr);
  if (!pack) throw new Error(`or=(${expr})`);
  const authors = (pack[1] ?? '').split(',').filter(Boolean);
  return (r) => (!!r.author_athlete_id && authors.includes(r.author_athlete_id)) || r.payload?.audienceGroupId === pack[2];
}
const MEMBERS = [{ id: ME, group_id: A }, { id: MATE, group_id: A }, { id: OTHER, group_id: B }];
function builder(table: string) {
  let rows = (table === 'feed_items' ? [...h.feed] : table === 'athletes' ? [...MEMBERS] : []) as Record<string, unknown>[];
  let max = Infinity;
  const b: Record<string, unknown> = {};
  const keep = (f: (r: Record<string, unknown>) => boolean) => { rows = rows.filter(f); return b; };
  b.select = () => b;
  b.order = () => b;
  b.is = (c: string, v: unknown) => keep((r) => r[c] === v);
  b.eq = (c: string, v: unknown) => keep((r) => r[c] === v);
  b.in = (c: string, vs: unknown[]) => keep((r) => vs.includes(r[c]));
  b.or = (e: string) => keep(orTest(e) as never);
  b.limit = (k: number) => { max = k; return b; };
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
    const cmp = (x: string, y: string) => (x === y ? 0 : x < y ? 1 : -1);
    if (table === 'feed_items') rows.sort((x, y) => cmp(x.occurred_at as string, y.occurred_at as string) || cmp(x.id as string, y.id as string));
    return Promise.resolve({ data: rows.slice(0, max), error: null }).then(ok, bad);
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));

const RUNNER = { athleteId: ME as string | null, groupId: A as string | null, isStaff: false, isSuperUser: false, name: 'x', athleteStatus: 'active' };
let user = RUNNER;
vi.mock('@/lib/auth-session', async (orig) => ({
  authError: (await orig<typeof import('@/lib/auth-session')>()).authError,
  requireSession: async () => ({ ok: true, user }),
}));
vi.mock('@/lib/moderation/blocks', () => ({ blockedAuthorIds: async () => h.blocked }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set<string>() }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: h.scope, hidden: h.hidden }) }));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (r: Row) => ({ id: r.id }) }));
vi.mock('@/lib/feed/group-runs', () => ({ withRanTogether: (items: unknown[]) => items }));
vi.mock('@/lib/activities/strength-feed', () => ({
  strengthActivityIds: () => [], applyStrength: (items: unknown[]) => items,
  loadStrength: async () => ({ viewerHasFlag: false, setsById: new Map(), extrasById: new Map() }),
}));

const { GET } = await import('@/app/api/feed/route');
type Page = { items: { id: string }[]; nextCursor: string | null };
const read = async (qs: string): Promise<Page> => {
  const res = await GET(new Request(`http://x/api/feed?${qs}`));
  expect(res.status).toBe(200);
  return res.json();
};
const ids = async (qs: string) => (await read(`limit=40&${qs}`)).items.map((i) => i.id);
/** Page after page to the end. */
async function walk(qs: string, limit: number) {
  const out: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const page: Page = await read(`limit=${limit}&${qs}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    out.push(...page.items.map((x) => x.id));
    cursor = page.nextCursor;
    if (!cursor) return out;
  }
  throw new Error('never ends');
}
const put = (...rows: Row[]) => { h.feed = rows; return rows.map((r) => r.id); };

beforeEach(() => { n = 0; user = { ...RUNNER }; h.blocked = new Set(); h.scope = null; h.hidden = new Set(); });

describe('the list of a pack', () => {
  it('has its runners and the messages sent to it, and nothing else', async () => {
    const [mine, toA, , , mate] = put(row(ME), sentTo(A), sentTo(B), row(OTHER), row(MATE), row(null));
    expect(await ids(`squad=${A}`)).toEqual([mine, toA, mate]);
  });

  it('keeps `types` and what was deleted', async () => {
    const [, toA] = put(row(ME), sentTo(A), sentTo(A, { deleted_at: '2026-12-20T00:00:00Z' }));
    expect(await ids(`squad=${A}&types=announcement`)).toEqual([toA]);
    expect(await ids(`squad=${A}&types=activity`)).toEqual([iid(1)]);
  });

  it('a pack with no runners still has its messages; one that was never written to is empty', async () => {
    const [toEmpty] = put(sentTo(EMPTY), row(ME));
    user = { ...RUNNER, athleteId: WRITER, groupId: EMPTY };
    expect(await ids(`squad=${EMPTY}`)).toEqual([toEmpty]);
    put(row(ME));
    expect(await read(`squad=${EMPTY}`)).toEqual({ items: [], nextCursor: null });
  });

  it('one runner (`athlete`) is still that runner alone', async () => {
    put(row(ME), sentTo(A), row(MATE));
    expect(await ids(`athlete=${MATE}&squad=${A}`)).toEqual([iid(3)]);
  });
});

describe('nobody reads more than the club feed shows them', () => {
  /** The pack's list is always a part of the club feed of the same person. */
  const partOfTheClub = async (pack: string) => {
    const club = new Set(await ids(''));
    const list = await ids(`squad=${pack}`);
    for (const id of list) expect(club.has(id), id).toBe(true);
    return list;
  };

  it("another pack's list never has its messages", async () => {
    const [, theirs] = put(sentTo(B), row(OTHER), sentTo(A));
    expect(await partOfTheClub(B)).toEqual([theirs]);
    user = { ...RUNNER, groupId: null };
    expect(await partOfTheClub(A)).toEqual([]);
  });

  it('staff and the one who wrote it see it', async () => {
    const [toB] = put(sentTo(B, { author_athlete_id: WRITER }));
    user = { ...RUNNER, athleteId: WRITER, groupId: null };
    expect(await partOfTheClub(B)).toEqual([toB]);
    user = { ...RUNNER, groupId: null, isStaff: true };
    expect(await partOfTheClub(B)).toEqual([toB]);
  });

  it('a message by somebody this person blocked is left out', async () => {
    const [, club] = put(sentTo(A, { author_athlete_id: WRITER }), sentTo(A));
    h.blocked = new Set([WRITER]);
    expect(await partOfTheClub(A)).toEqual([club]);
  });

  it('a run only its runner and staff may see stays so', async () => {
    const [secret, open] = put(row(MATE, { visibility: 'private' }), row(MATE));
    expect(await partOfTheClub(A)).toEqual([open]);
    user = { ...RUNNER, isStaff: true };
    expect(await partOfTheClub(A)).toEqual([secret, open]);
  });

  it('a birthday for the circles only is not in the list', async () => {
    put(sentTo(A, { payload: { audienceGroupId: A, circleOnly: true } }));
    expect(await partOfTheClub(A)).toEqual([]);
  });

  it('a closed world (under-21, a review account) reads its own people and no message without a writer', async () => {
    const [mine] = put(row(ME), sentTo(A), row(MATE), sentTo(A, { author_athlete_id: WRITER }));
    h.scope = { athleteIds: new Set([ME]) };
    expect(await partOfTheClub(A)).toEqual([mine]);
    expect(await partOfTheClub(B)).toEqual([]);
  });

  it('and nobody outside it reads one of its people', async () => {
    const [, club] = put(row(MATE), sentTo(A), sentTo(A, { author_athlete_id: MATE }));
    h.hidden = new Set([MATE]);
    expect(await partOfTheClub(A)).toEqual([club]);
  });
});

describe('page after page', () => {
  it('gives every row once, in order, also when many are of the same moment', async () => {
    const at = '2026-12-20T09:00:00.123456+00:00';
    const all = put(...Array.from({ length: 23 }, (_, i) => {
      const same = i > 5 && i < 14 ? { occurred_at: at } : {};
      return i % 3 === 0 ? sentTo(A, same) : i % 3 === 1 ? row(ME, same) : row(MATE, same);
    }), row(OTHER), sentTo(B));
    const whole = await ids(`squad=${A}`);
    expect([...whole].sort()).toEqual(all.slice(0, 23).sort());
    for (const limit of [1, 2, 4, 7]) expect(await walk(`squad=${A}`, limit), String(limit)).toEqual(whole);
  });

  it('a page of messages this person may not see does not hide what is behind it', async () => {
    const rows = put(...Array.from({ length: 5 }, () => sentTo(B)), row(OTHER));
    expect((await read(`squad=${B}&limit=2`)).items.map((i) => i.id)).toEqual([rows[5]]);
    expect(await walk(`squad=${B}`, 1)).toEqual([rows[5]]);
  });
});

it('the filter itself', () => {
  expect(packListFilter(A, [ME, MATE])).toBe(`author_athlete_id.in.(${ME},${MATE}),payload->>audienceGroupId.eq.${A}`);
  expect(packListFilter(A, [])).toBe(`payload->>audienceGroupId.eq.${A}`);
});
