import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Every route that takes a feed item's id (or its run's) asks what the feed asks about the author: a youth's post is not
 * there for an adult member, whoever got hold of the id. The youth and the staff keep all of it. Synthetic data only.
 */

const ADULT = uid(), MATE = uid(), YOUTH = uid(), YOUTH2 = uid(), COACH = uid();
const Y_ITEM = uid(), M_ITEM = uid(), C_ITEM = uid(), CLUB = uid();
const Y_RUN = uid(), M_RUN = uid();
const WORDS = 'words of the coach';

type User = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; name: string; groupId: null };
const u = (athleteId: string | null, over: Partial<User> = {}): User => ({ athleteId, isStaff: false, isSuperUser: false, name: 'x', groupId: null, ...over });
const h = vi.hoisted(() => ({ user: null as unknown, broken: null as null | string, noSession: false }));
let db: ReturnType<typeof createMemoryDb>;
const pushed: unknown[] = [];

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: h.user }),
  requireAthlete: async () => ({ ok: true, user: h.user }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (h.noSession ? { denied: new Response(null, { status: 401 }), caller: null } : { denied: null, caller: h.user }),
}));
vi.mock('@/lib/auth/action-token', async (orig) => ({ ...(await orig<object>()), verifyActionToken: (t: string | null) => t === 'signed' }));
vi.mock('@/lib/feed/notify', async (orig) => ({
  ...(await orig<object>()),
  notifyFeedInteraction: async (x: unknown) => { pushed.push(x); },
  notifyMentions: async () => undefined,
  notifyThreadParticipants: async () => undefined,
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => Promise<void>) => { void fn(); } }));

const comments = await import('@/app/api/feed/comments/route');
const likes = await import('@/app/api/feed/likes/route');
const like = await import('@/app/api/feed/like/route');
const kudos = await import('@/app/api/activities/[id]/kudos/route');
const { clearYouthCache } = await import('@/lib/youth/world');

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://x${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const readComments = (id: string) => comments.GET(new Request(`http://x/api/feed/comments?itemId=${id}`));
const writeComment = (id: string) => comments.POST(post('/api/feed/comments', { itemId: id, body: 'hi' }));
const readLikes = (id: string) => likes.GET(new Request(`http://x/api/feed/likes?itemId=${id}`));
const giveLike = (id: string) => like.POST(post('/api/feed/like', { itemId: id, liked: true }));
const readKudos = (run: string) => kudos.GET(new Request(`http://x/api/activities/${run}/kudos`), ctx(run));
const giveKudos = async (run: string, by: string, headers: Record<string, string> = {}) =>
  kudos.POST(post(`/api/activities/${run}/kudos`, { athleteId: by }, headers), ctx(run));

const BY_ITEM: Array<[string, (id: string) => Promise<Response>]> = [
  ['GET /api/feed/comments', readComments], ['POST /api/feed/comments', writeComment],
  ['GET /api/feed/likes', readLikes], ['POST /api/feed/like', giveLike],
];
/** The route's answer for this item is, to the letter, its answer for an id that is nobody's. */
async function readsAsMissing(call: (id: string) => Promise<Response>, id: string) {
  const [res, missing] = [await call(id), await call(uid())];
  expect(res.status).toBe(missing.status);
  expect(await res.json()).toEqual(await missing.json());
}
/** Rows a write left behind, beyond the two each table starts with. */
const written = () => db.tables.feed_comments.length + db.tables.feed_likes.length - 4;

beforeEach(() => {
  clearYouthCache();
  h.user = u(ADULT); h.broken = null; h.noSession = false; pushed.length = 0;
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'avatar_url', 'role', 'extra_roles', 'is_youth', 'is_test_account', 'approved', 'group_id', 'status'],
      feed_items: ['id', 'type', 'activity_id', 'author_athlete_id', 'payload', 'visibility', 'deleted_at', 'like_count', 'comment_count', 'occurred_at'],
      feed_likes: ['id', 'feed_item_id', 'athlete_id', 'created_at'],
      feed_comments: ['id', 'feed_item_id', 'athlete_id', 'body', 'created_at', 'deleted_at'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
    },
    defaults: { feed_likes: () => ({ id: uid() }), feed_comments: () => ({ id: uid(), created_at: '2026-12-20T10:00:00Z' }) },
    fail: (q) => {
      if (h.broken === 'author' && q.table === 'feed_items' && q.columns === 'author_athlete_id') return { code: '57014', message: 'timeout' };
      if (h.broken === 'youth' && q.table === 'athletes' && q.columns === 'id, is_youth') return { code: '57014', message: 'timeout' };
      return null;
    },
  });
  const person = (id: string, role: string, youth = false) => ({ id, name: `n-${id.slice(-3)}`, avatar_url: null, role, extra_roles: [], is_youth: youth, is_test_account: false, approved: true, group_id: null, status: 'active' });
  db.tables.athletes.push(person(ADULT, 'runner'), person(MATE, 'runner'), person(YOUTH, 'u21', true), person(YOUTH2, 'u21', true), person(COACH, 'coach'));
  const item = (id: string, author: string | null, run: string | null) => ({
    id, type: run ? 'activity' : 'post', activity_id: run, author_athlete_id: author, payload: null, visibility: 'club', deleted_at: null, like_count: 1, comment_count: 1, occurred_at: '2026-12-20T06:00:00Z',
  });
  db.tables.feed_items.push(item(Y_ITEM, YOUTH, Y_RUN), item(M_ITEM, MATE, M_RUN), item(C_ITEM, COACH, null), item(CLUB, null, null));
  for (const id of [Y_ITEM, M_ITEM]) {
    db.tables.feed_comments.push({ id: uid(), feed_item_id: id, athlete_id: COACH, body: WORDS, created_at: '2026-12-20T07:00:00Z', deleted_at: null });
    db.tables.feed_likes.push({ id: uid(), feed_item_id: id, athlete_id: COACH, created_at: '2026-12-20T07:00:00Z' });
  }
});

describe.each(BY_ITEM)('%s', (_name, call) => {
  it("a youth's item answers an adult as one that does not exist, and nothing is written or sent", async () => {
    await readsAsMissing(call, Y_ITEM);
    expect(await (await call(Y_ITEM)).text()).not.toContain(WORDS);
    expect(written()).toBe(0);
    expect(pushed).toEqual([]);
  });

  it("nor does a youth's post for a pack or for themselves only give itself away", async () => {
    const row = db.tables.feed_items.find((r) => r.id === Y_ITEM)!;
    row.visibility = 'private';
    await readsAsMissing(call, Y_ITEM);
    Object.assign(row, { visibility: 'group', payload: { audienceGroupId: uid() } });
    await readsAsMissing(call, Y_ITEM);
    expect(written()).toBe(0);
  });

  it('another youth neither (F4)', async () => {
    h.user = u(YOUTH2);
    await readsAsMissing(call, Y_ITEM);
    expect(written()).toBe(0);
  });

  it('the youth, the staff and the super user keep it', async () => {
    const missing = await (await call(uid())).text();
    for (const who of [u(YOUTH), u(COACH, { isStaff: true }), u(MATE, { isSuperUser: true })]) {
      h.user = who;
      const res = await call(Y_ITEM);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toBe(missing);
    }
  });

  it("an adult's item for adults, a coach's for a youth, and a club post for both are as before", async () => {
    expect((await call(M_ITEM)).status).toBe(200);
    expect((await call(CLUB)).status).toBe(200);
    h.user = u(YOUTH);
    expect((await call(C_ITEM)).status).toBe(200);
    expect((await call(CLUB)).status).toBe(200);
  });

  it('the author could not be read: an error, not "allowed"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.broken = 'author';
    for (const id of [Y_ITEM, M_ITEM]) expect((await call(id)).status).toBe(500);
    expect(written()).toBe(0);
  });

  it('who is a youth could not be read: not there', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.broken = 'youth';
    await readsAsMissing(call, Y_ITEM);
    expect(written()).toBe(0);
  });
});

describe('/api/activities/[id]/kudos (the same likes, by the run)', () => {
  const EMPTY = { count: 0, givenByMe: false, givers: [] };

  it("GET: a youth's run reads as one with no kudos; without a session no run is read", async () => {
    expect(await (await readKudos(Y_RUN)).json()).toEqual(EMPTY);
    h.noSession = true;
    for (const run of [Y_RUN, M_RUN]) expect((await readKudos(run)).status).toBe(401);
  });

  it("GET: the youth, the staff, and an adult's run as before", async () => {
    expect((await (await readKudos(M_RUN)).json()).givers).toHaveLength(1);
    for (const who of [u(YOUTH), u(COACH, { isStaff: true })]) {
      h.user = who;
      expect((await (await readKudos(Y_RUN)).json()).givers).toHaveLength(1);
    }
  });

  it('POST: 404 for an adult, from the app and from a push, and nothing is written or sent', async () => {
    const { ACTION_TOKEN_HEADER } = await import('@/lib/auth/action-token');
    expect((await giveKudos(Y_RUN, ADULT)).status).toBe(404);
    expect((await giveKudos(Y_RUN, ADULT, { [ACTION_TOKEN_HEADER]: 'signed' })).status).toBe(404);
    expect(written()).toBe(0);
    expect(pushed).toEqual([]);
    expect((await giveKudos(M_RUN, ADULT)).status).toBe(200);
  });

  it("POST: a coach's 👍 on a youth's run still counts, also from a push (the token does not say who is staff)", async () => {
    const { ACTION_TOKEN_HEADER } = await import('@/lib/auth/action-token');
    db.tables.feed_likes.length = 0;
    h.noSession = true;
    expect((await giveKudos(Y_RUN, COACH, { [ACTION_TOKEN_HEADER]: 'signed' })).status).toBe(200);
    expect(db.tables.feed_likes.map((l) => l.athlete_id)).toEqual([COACH]);
  });
});
