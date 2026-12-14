import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Task 233: the real handlers of the iOS routes added to docs/contracts/ios-routes.json
 * that no per-route test ran against the schema yet — kudos (read + give), comment
 * post/delete, feed item edit and the Strava login handoff. Only auth, the database
 * and the side effects (pushes, session minting) are faked; projection is real.
 * The rest of the new contracts are checked inside their own route tests:
 * device token/revoke (deviceApiContract), u21 register (u21RegisterContract),
 * public signup (publicSignupMemberRecord), Strava login URL (stravaAuthorizeScope),
 * email-code send (emailCodeWhoOracle).
 */

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';

/** table → what every terminal (await / single / maybeSingle) of a query on it answers. */
let answers: Record<string, unknown> = {};
const chainFor = (table: string) => {
  const result = () => ({ data: answers[table] ?? null, error: null, count: null });
  const first = () => {
    const r = result();
    return { ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data };
  };
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gt', 'gte', 'lte', 'order', 'limit', 'range', 'not', 'update', 'insert', 'upsert', 'delete']) c[m] = () => c;
  c.single = () => Promise.resolve(first());
  c.maybeSingle = () => Promise.resolve(first());
  c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad);
  return c;
};
const fakeDb = { from: (table: string) => chainFor(table) };

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeDb }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
const user = { athleteId: ME, isStaff: false, name: 'אני', role: 'runner', athleteStatus: 'active' };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireSession: async () => ({ ok: true, user }),
  requireAthlete: async () => ({ ok: true, user }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner' } }),
}));
vi.mock('@/lib/feed/likes', async (orig) => ({
  ...(await orig<object>()),
  feedItemForActivity: async () => ({ id: 'fi-run', authorAthleteId: MATE }),
}));
vi.mock('@/lib/feed/notify', async (orig) => ({
  ...(await orig<object>()),
  notifyFeedInteraction: async () => {},
  notifyMentions: async () => {},
  loadFeedItemMeta: async () => ({ authorAthleteId: MATE, type: 'activity' }),
}));
vi.mock('@/lib/feed/test-account-filter', async (orig) => ({
  ...(await orig<object>()),
  hiddenInteractorsFor: async () => new Set(),
  visibleItemCount: async (_db: unknown, _t: string, _id: string, n: number | null | undefined) => n ?? 0,
}));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({ likedItemIds: new Set() }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), hiddenFromCaller: async () => false }));
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async () => ({ error: null, session: { access_token: 'at', refresh_token: 'rt', expires_at: 1 } }),
}));

const kudos = await import('@/app/api/activities/[id]/kudos/route');
const comments = await import('@/app/api/feed/comments/route');
const item = await import('@/app/api/feed/items/[id]/route');
const claim = await import('@/app/api/auth/claim-login/route');

const req = (url: string, method = 'GET', body?: unknown) =>
  new Request(`http://x${url}`, {
    method,
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ok = async (res: Response) => {
  expect(res.status).toBe(200);
  return res.json();
};
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const LIKER = (id: string, name: string) => ({ feed_item_id: 'fi-run', created_at: '2026-11-19T07:00:00Z', athletes: { id, name, avatar_url: null } });
const COMMENT = { id: 'c1', feed_item_id: 'fi-run', athlete_id: ME, body: 'יפה', created_at: '2026-11-19T08:00:00Z', athletes: { id: ME, name: 'אני', avatar_url: null } };
const POST_ROW = {
  id: 'fi-post', type: 'post', author_athlete_id: ME, body: 'בוקר טוב', media: [], payload: null, deleted_at: null, activity_id: null,
  occurred_at: '2026-11-18T20:00:00+00:00', like_count: 0, comment_count: 1,
  athletes: { id: ME, name: 'אני', avatar_url: null, groups: null }, athlete_activities: null,
};

beforeEach(() => { answers = {}; });

describe('real write/read handlers fit the iOS contract', () => {
  it('GET /api/activities/[id]/kudos', async () => {
    answers.feed_items = { like_count: 2 };
    answers.feed_likes = [LIKER(ME, 'אני'), LIKER(MATE, 'חבר')];
    const body = await ok(await kudos.GET(req(`/api/activities/act-1/kudos?athleteId=${ME}`), params('act-1')));
    expect(body).toMatchObject({ count: 2, givenByMe: true });
    expectIosContract('activities.kudos', body);
  });

  it('POST /api/activities/[id]/kudos', async () => {
    answers.feed_likes = [];
    const body = await ok(await kudos.POST(req('/api/activities/act-1/kudos', 'POST', { athleteId: ME }), params('act-1')));
    expect(body).toEqual({ given: true });
    expectIosContract('activities.kudos.give', body);
  });

  it('POST /api/feed/comments', async () => {
    answers.feed_comments = COMMENT;
    answers.feed_items = { comment_count: 1 };
    const body = await ok(await comments.POST(req('/api/feed/comments', 'POST', { itemId: 'fi-run', body: 'יפה' })));
    expect(body.commentCount).toBe(1);
    expectIosContract('feed.comments.post', body);
  });

  it('DELETE /api/feed/comments', async () => {
    answers.feed_comments = { id: 'c1', athlete_id: ME, feed_item_id: 'fi-run', deleted_at: null };
    answers.feed_items = { comment_count: 0 };
    const body = await ok(await comments.DELETE(req('/api/feed/comments?id=c1', 'DELETE')));
    expect(body).toEqual({ success: true, commentCount: 0 });
    expectIosContract('feed.comments.delete', body);
  });

  it('PATCH /api/feed/items/[id]', async () => {
    answers.feed_items = POST_ROW;
    const body = await ok(await item.PATCH(req('/api/feed/items/fi-post', 'PATCH', { body: 'ערב טוב' }), params('fi-post')));
    expect(body.item.id).toBe('fi-post');
    expectIosContract('feed.item.edit', body);
  });

  it('POST /api/auth/claim-login', async () => {
    answers.login_handoffs = { auth_email: 'member@example.com' };
    const body = await ok(await claim.POST(req('/api/auth/claim-login', 'POST', { verifier: 'v'.repeat(43) }) as never));
    expect(body).toEqual({ session: { access_token: 'at', refresh_token: 'rt' } });
    expectIosContract('auth.claim-login', body);
  });

  it('a body missing a contracted field fails the check (the gate bites)', () => {
    expect(() => expectIosContract('activities.kudos', { count: 1, givers: [] })).toThrow();
  });
});
