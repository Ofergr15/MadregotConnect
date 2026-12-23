import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Task 18: GET /api/feed as the native app calls it — the club feed (`limit=30`), the Week
 * screen's own-feed pages (WeekClients.ownFeedQuery: `athlete=<me>&limit=40[&cursor=]`) and the
 * filtered feed (`types=`, `squad=`). feedContract.test.ts pins the item shape, limit clamp and
 * the basic cursor; this file adds the athlete/squad/types edges, cursor hardening and the
 * empty-page body the decoder relies on. Same harness as feedContract: real route, real
 * projection, faked session + DB + the two side readers with their own suites.
 */

type Op = [string, ...unknown[]];
type Q = { table: string; ops: Op[] };
const log: Q[] = [];
let answer: (q: Q) => { data: unknown; error: unknown } = () => ({ data: null, error: null });
function builder(table: string) {
  const q: Q = { table, ops: [] };
  log.push(q);
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'lt', 'gte', 'lte', 'order', 'limit', 'not', 'neq']) {
    b[m] = (...args: unknown[]) => { q.ops.push([m, ...args]); return b; };
  }
  b.maybeSingle = async () => answer(q);
  b.single = async () => answer(q);
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer(q)).then(res, rej);
  return b;
}
const db = { from: (t: string) => builder(t) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));

type User = { athleteId: string | null; isStaff: boolean; name: string; athleteStatus: string };
let session: { ok: true; user: User } | { ok: false; status: number; error: string } = { ok: false, status: 401, error: 'Missing bearer token' };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth-session')>()),
  requireSession: async () => session,
}));
const verdictViewers: unknown[] = [];
vi.mock('@/lib/feed/plan-verdicts', () => ({
  loadFeedPlanVerdicts: async (_db: unknown, _rows: unknown, viewer: unknown) => { verdictViewers.push(viewer); return new Map(); },
}));
vi.mock('@/lib/activities/quality-name', () => ({ qualityNames: async () => new Map(), qualityNamesForPage: async () => new Map() }));

const feed = await import('@/app/api/feed/route');

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const GROUP = '33333333-3333-4333-8333-333333333333';
const member = (over: Partial<User> = {}): typeof session => ({ ok: true, user: { athleteId: ME, isStaff: false, name: 'אני', athleteStatus: 'active', ...over } });

const ROW = (i: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, type: 'post', author_athlete_id: ME, body: 'בוקר', media: [],
  payload: null, occurred_at: new Date(Date.UTC(2026, 11, 20, 6) - i * 60_000).toISOString().replace('Z', '+00:00'),
  like_count: 0, comment_count: 0, athletes: { id: ME, name: 'אני', avatar_url: null, groups: null }, athlete_activities: null, ...over,
});
let feedRows: unknown[] = [];
let pending: string[] = [];
let blocked: string[] = [];
let favorites: string[] = [];
const hasOp = (q: Q, ...op: unknown[]) => q.ops.some((o) => JSON.stringify(o) === JSON.stringify(op));
function feedDb(q: Q) {
  if (q.table === 'feed_items') return { data: feedRows, error: null };
  if (q.table === 'athletes' && hasOp(q, 'eq', 'approved', false)) return { data: pending.map((id) => ({ id })), error: null };
  if (q.table === 'athlete_blocks') return { data: blocked.map((blocked_athlete_id) => ({ blocked_athlete_id })), error: null };
  if (q.table === 'athlete_favorites') return { data: favorites.map((favorite_athlete_id) => ({ favorite_athlete_id })), error: null };
  if (q.table === 'athletes') return { data: [], error: null };
  return { data: [], error: null };
}
const get = (qs = '', headers: Record<string, string> = { authorization: 'Bearer t' }) => feed.GET(new Request(`http://x/api/feed${qs}`, { headers }));
const feedQueries = () => log.filter((q) => q.table === 'feed_items');

beforeEach(() => {
  log.length = 0; verdictViewers.length = 0;
  session = member();
  feedRows = []; pending = []; blocked = []; favorites = [];
  answer = feedDb;
});

describe('GET /api/feed — auth (native Bearer)', () => {
  it('a bad / expired token → 401 { error, code } and no DB read', async () => {
    session = { ok: false, status: 401, error: 'Invalid token' };
    const res = await get('?limit=30');
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'Invalid token', code: expect.any(String) });
    expect(log).toEqual([]);
  });
});

describe('GET /api/feed — empty pages the decoder must read as "nothing", not an error', () => {
  it('an empty club → { items: [], nextCursor: null } (null present, not absent) and fits the iOS contract', async () => {
    const res = await get('?limit=30');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ items: [], nextCursor: null });
    expectIosContract('feed', body);
  });
  it('squad=mine for a staff account with no athlete row → empty, and no feed read', async () => {
    session = member({ athleteId: null, isStaff: true });
    expect(await (await get('?squad=mine')).json()).toEqual({ items: [], nextCursor: null });
    expect(feedQueries()).toEqual([]);
  });
  it('squad=favorites with no favourites → empty, no feed read', async () => {
    expect(await (await get('?squad=favorites')).json()).toEqual({ items: [], nextCursor: null });
    expect(feedQueries()).toEqual([]);
  });
  it('a squad uuid nobody is in → empty, no feed read', async () => {
    expect(await (await get(`?squad=${GROUP}`)).json()).toEqual({ items: [], nextCursor: null });
    expect(feedQueries()).toEqual([]);
  });
});

describe('GET /api/feed — athlete= (the Week screen own-feed pages)', () => {
  it('athlete=<me>&limit=40 → one author filter, 41 rows asked, and the body fits the contract', async () => {
    feedRows = [ROW(0)];
    const body = await (await get(`?athlete=${ME}&limit=40`)).json();
    const [q] = feedQueries();
    expect(q.ops).toContainEqual(['in', 'author_athlete_id', [ME]]);
    expect(q.ops).toContainEqual(['limit', 41]);
    expect(body.items).toHaveLength(1);
    expectIosContract('feed', body);
  });
  it('a non-uuid athlete → 400 { error: "Invalid athlete" } before the page read', async () => {
    for (const bad of ['me', `${ME})`, `${ME},${MATE}`, '1 or 1=1']) {
      log.length = 0;
      const res = await get(`?athlete=${encodeURIComponent(bad)}`);
      expect(res.status, bad).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid athlete' });
      expect(feedQueries(), bad).toEqual([]);
    }
  });
  it('athlete= wins over squad=, and favourites are never read for it', async () => {
    await get(`?athlete=${MATE}&squad=favorites`);
    expect(log.some((q) => q.table === 'athlete_favorites')).toBe(false);
    expect(feedQueries()[0].ops).toContainEqual(['in', 'author_athlete_id', [MATE]]);
  });
  it("a teammate's items: plan verdicts are still graded for the CALLER, never as the named athlete", async () => {
    feedRows = [ROW(0, { author_athlete_id: MATE, athletes: { id: MATE, name: 'חבר', avatar_url: null, groups: null } })];
    await get(`?athlete=${MATE}`);
    expect(verdictViewers).toEqual([{ athleteId: ME, isStaff: false }]);
  });
  it('a pending or blocked teammate stays hidden through athlete= (narrowing never un-hides)', async () => {
    const mate = ROW(0, { author_athlete_id: MATE, athletes: { id: MATE, name: 'חבר', avatar_url: null, groups: null } });
    feedRows = [mate];
    pending = [MATE];
    expect((await (await get(`?athlete=${MATE}`)).json()).items).toEqual([]);
    pending = []; blocked = [MATE];
    expect((await (await get(`?athlete=${MATE}`)).json()).items).toEqual([]);
  });
  it('my own pending account still sees my own items', async () => {
    feedRows = [ROW(0)];
    pending = [ME];
    expect((await (await get(`?athlete=${ME}`)).json()).items).toHaveLength(1);
  });
});

describe('GET /api/feed — squad=favorites is the session\'s list, never the query string\'s', () => {
  it('reads favourites by the session athlete; an athleteId in the URL changes nothing', async () => {
    favorites = [MATE];
    await get(`?squad=favorites&athleteId=${MATE}&athlete_id=${MATE}`);
    const fav = log.find((q) => q.table === 'athlete_favorites')!;
    expect(fav.ops).toContainEqual(['eq', 'athlete_id', ME]);
    expect(feedQueries()[0].ops).toContainEqual(['in', 'author_athlete_id', [MATE]]);
  });
});

describe('GET /api/feed — types= whitelist', () => {
  it('unknown types are dropped; a known one is kept', async () => {
    await get('?types=post,secret_type,announcement');
    expect(feedQueries()[0].ops).toContainEqual(['in', 'type', ['post', 'announcement']]);
  });
  it('types naming nothing valid → the full feed (no type filter), not "match none"', async () => {
    await get('?types=bogus,,%20');
    expect(feedQueries()[0].ops.some(([m, c]) => m === 'in' && c === 'type')).toBe(false);
  });
});

describe('GET /api/feed — cursor hardening and round trip', () => {
  it('a cursor that tries to add PostgREST conditions → 400 and no feed read', async () => {
    for (const bad of [
      '2026-12-20T06:00:00Z,abc)',
      `2026-12-20T06:00:00Z),id.gt.0,${ME}`,
      `2026-12-20T06:00:00Z,${ME},extra`,
      `not-a-time,${ME}`,
    ]) {
      log.length = 0;
      const res = await get(`?cursor=${encodeURIComponent(bad)}`);
      expect(res.status, bad).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid cursor' });
      expect(feedQueries(), bad).toEqual([]);
    }
  });
  it('nextCursor has no "+" (UTC written as Z), and handing it back reads strictly after the last item', async () => {
    feedRows = Array.from({ length: 41 }, (_, i) => ROW(i));
    const first = await (await get(`?athlete=${ME}&limit=40`)).json();
    expect(first.items).toHaveLength(40);
    expect(first.nextCursor).not.toMatch(/\+/);
    const last = feedRows[39] as { occurred_at: string; id: string };
    expect(first.nextCursor).toBe(`${last.occurred_at.replace('+00:00', 'Z')},${last.id}`);
    log.length = 0;
    feedRows = [ROW(40)];
    const second = await (await get(`?athlete=${ME}&limit=40&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    const t = last.occurred_at.replace('+00:00', 'Z');
    expect(feedQueries()[0].ops).toContainEqual(['or', `occurred_at.lt.${t},and(occurred_at.eq.${t},id.lt.${last.id})`]);
    expect(second.nextCursor).toBeNull();
    expectIosContract('feed', second);
  });
  it('an unencoded "+00:00" offset (arrives as a space) is put back, not a 400', async () => {
    const res = await get(`?cursor=2026-12-20T06:00:00 00:00,${ME}`.replace(/ /g, '%20'));
    expect(res.status).toBe(200);
    expect(feedQueries()[0].ops).toContainEqual(['or', `occurred_at.lt.2026-12-20T06:00:00+00:00,and(occurred_at.eq.2026-12-20T06:00:00+00:00,id.lt.${ME})`]);
  });
  it('the exact last page (limit rows, no extra) → nextCursor null', async () => {
    feedRows = Array.from({ length: 30 }, (_, i) => ROW(i));
    const body = await (await get('?limit=30')).json();
    expect(body.items).toHaveLength(30);
    expect(body.nextCursor).toBeNull();
  });
});
