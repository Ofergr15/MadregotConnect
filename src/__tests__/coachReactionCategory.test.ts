import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { isKindMuted, KIND_CATEGORY } from '@/lib/notifications/prefs';
import { foldInbox } from '@/lib/notifications/history';

/**
 * Q-012: a coach's ❤️ / comment on a runner's own run is the coach talking to the runner, so it goes out under
 * `coach` (its own kinds, so the badge and inbox agree with the push), not under the social `teammates`.
 */

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), sameWorldRecipients: async (_db: unknown, _a: string, ids: string[]) => ids }));
const pushed: Array<Record<string, unknown>> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: Record<string, unknown>) => {
    pushed.push(o);
    db.tables.scheduled_notifications.push({
      id: uid(), audience_type: 'athlete', audience_id: o.athleteId, actor_athlete_id: o.actorAthleteId, url: o.url, kind: o.kind,
    });
    return { subscriptions: 1, delivered: 1 };
  },
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => false }));
const session = { athleteId: '', name: 'Coach', isStaff: true };
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => ({ ok: true, user: session }),
  requireSession: async () => ({ ok: true, user: session }),
  authError: () => new Response(null, { status: 401 }),
}));
const deferred: Array<() => Promise<void>> = [];
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => { deferred.push(fn); },
}));

const { notifyFeedInteraction, notifyMentions } = await import('@/lib/feed/notify');
const { POST: postComment } = await import('@/app/api/feed/comments/route');

const RUNNER = uid(), MATE = uid(), COACH = uid(), ACADEMY_COACH = uid(), ADMIN = uid(), ITEM = uid();
const STAFF = { coach: COACH, academy_coach: ACADEMY_COACH, admin: ADMIN };

const react = (kind: 'like' | 'comment', actor: string, itemType: string | null = 'activity', author = RUNNER) =>
  notifyFeedInteraction({ feedItemId: ITEM, authorAthleteId: author, actorAthleteId: actor, actorName: 'X', kind, commentBody: 'nice', itemType });
const sent = () => pushed.map((p) => ({ to: p.athleteId, kind: p.kind, category: p.category }));

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'role', 'name', 'avatar_url', 'is_test_account', 'group_id', 'extra_roles', 'is_super_user', 'email', 'approved', 'is_youth'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      scheduled_notifications: ['id', 'audience_type', 'audience_id', 'actor_athlete_id', 'url', 'kind'],
      feed_comments: ['id', 'feed_item_id', 'athlete_id', 'body', 'created_at', 'deleted_at'],
      // visibility: migration 047; loadFeedItemMeta reads it for the "רק אני" rule (ROLE-AUDIT S2).
      feed_items: ['id', 'author_athlete_id', 'activity_id', 'type', 'payload', 'deleted_at', 'comment_count', 'visibility'],
    },
  });
  db.tables.athletes = [
    { id: RUNNER, role: 'runner' }, { id: MATE, role: 'core_runner' },
    { id: COACH, role: 'coach' }, { id: ACADEMY_COACH, role: 'academy_coach' }, { id: ADMIN, role: 'admin' },
  ];
  db.tables.athlete_blocks = [];
  db.tables.scheduled_notifications = [];
  db.tables.feed_comments = [];
  db.tables.feed_items = [{ id: ITEM, author_athlete_id: RUNNER, type: 'activity', payload: null, deleted_at: null, comment_count: 0, visibility: 'club' }];
  pushed.length = 0;
  deferred.length = 0;
});

describe("a coach reacting to a runner's run", () => {
  it.each(Object.entries(STAFF))('%s: like and comment go out under coach', async (_role, actor) => {
    await react('like', actor);
    await react('comment', actor);
    expect(sent()).toEqual([
      { to: RUNNER, kind: 'coach_kudos', category: 'coach' },
      { to: RUNNER, kind: 'coach_comment', category: 'coach' },
    ]);
  });

  it("a teammate's stay social", async () => {
    await react('like', MATE);
    await react('comment', MATE);
    expect(sent()).toEqual([
      { to: RUNNER, kind: 'kudos', category: 'teammates' },
      { to: RUNNER, kind: 'comment', category: 'teammates' },
    ]);
  });

  it('on a post, not a run: social whoever it is', async () => {
    await react('like', COACH, 'post');
    await react('comment', COACH, 'post');
    expect(sent().map((s) => [s.kind, s.category])).toEqual([['like', 'teammates'], ['comment', 'teammates']]);
  });

  it('between two staff members: social, so the staff-quiet default still holds', async () => {
    await react('like', COACH, 'activity', ADMIN);
    expect(sent()).toEqual([{ to: ADMIN, kind: 'kudos', category: 'teammates' }]);
  });

  it('roles that cannot be read: still notified, as a social reaction', async () => {
    db.tables.athletes = [];
    await react('comment', COACH);
    expect(sent()).toEqual([{ to: RUNNER, kind: 'comment', category: 'teammates' }]);
  });

  it('a re-like is told once, also against a `kudos` row from before the change', async () => {
    await react('like', COACH);
    await react('like', COACH);
    expect(pushed).toHaveLength(1);
    db.tables.scheduled_notifications[0].kind = 'kudos';
    await react('like', COACH);
    expect(pushed).toHaveLength(1);
  });

  it("tagging the runner on their own run: theirs is the coach's, another tagged member's is a mention", async () => {
    await notifyMentions({
      feedItemId: ITEM, body: `@[R](${RUNNER}) @[M](${MATE}) great`, actorAthleteId: COACH, actorName: 'X', kind: 'comment',
      itemAuthorId: RUNNER, itemType: 'activity',
    });
    expect(sent()).toEqual([
      { to: RUNNER, kind: 'coach_comment', category: 'coach' },
      { to: MATE, kind: 'mention', category: 'teammates' },
    ]);
    // 27.12: the tag in a comment names the comments; the coach's comment keeps the url of the other comment rows.
    expect(pushed.map((p) => p.url)).toEqual([`/feed?item=${ITEM}`, `/feed?item=${ITEM}&comments=1`]);
  });

  it('a tag in a post itself keeps the bare item: there is no comment to open', async () => {
    await notifyMentions({ feedItemId: ITEM, body: `@[M](${MATE}) hi`, actorAthleteId: RUNNER, actorName: 'X', kind: 'post' });
    expect(pushed.map((p) => [p.kind, p.url])).toEqual([['mention', `/feed?item=${ITEM}`]]);
  });
});

describe('POST /api/feed/comments passes what the coach check needs', () => {
  const post = async (body: string) => {
    session.athleteId = COACH;
    const res = await postComment(new Request('http://x/api/feed/comments', { method: 'POST', body: JSON.stringify({ itemId: ITEM, body }) }));
    expect(res.status).toBe(200);
    for (const fn of deferred) await fn();
  };

  it('a plain comment', async () => {
    await post('great run');
    expect(sent()).toEqual([{ to: RUNNER, kind: 'coach_comment', category: 'coach' }]);
  });

  it("a comment that tags the runner: one push, still the coach's", async () => {
    await post(`@[R](${RUNNER}) great run`);
    expect(sent()).toEqual([{ to: RUNNER, kind: 'coach_comment', category: 'coach' }]);
  });
});

describe('badge and inbox', () => {
  it('follow the coach switch, not the social one', () => {
    for (const kind of ['coach_kudos', 'coach_comment']) {
      expect(KIND_CATEGORY[kind]).toBe('coach');
      expect(isKindMuted(kind, { teammates: false })).toBe(false);
      expect(isKindMuted(kind, { coach: false })).toBe(true);
    }
  });

  it("a coach's kudos still folds with the other likes", () => {
    const row = (id: string, kind: string) => ({ id, kind, title: id, body: '', url: '/feed', sentAt: new Date().toISOString(), unread: true });
    expect(foldInbox([row('a', 'coach_kudos'), row('b', 'kudos')])).toMatchObject([{ type: 'group', kind: 'likes' }]);
  });
});
