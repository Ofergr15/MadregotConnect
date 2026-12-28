import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A comment, reply or tag push carries the words and a link, so it goes only to someone who may open the post. The coach
 * is in both worlds and may reach anyone, so checking the ACTOR alone let their comment on a youth's post out to adults.
 * notifyAthlete is what pushes AND writes the inbox row: "not called" is neither. Synthetic data only.
 */

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ broken: null as null | string }));
const sent: Array<{ athleteId: string }> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { athleteId: string }) => { sent.push(o); return { subscriptions: 1, delivered: 1 }; } }));

const { notifyFeedInteraction, notifyMentions, notifyThreadParticipants } = await import('@/lib/feed/notify');
const { recipientsWhoMaySee } = await import('@/lib/feed/author-gate');
const { hiddenFromCaller } = await import('@/lib/athletes/test-accounts');
const { visibleToViewer } = await import('@/lib/feed/audience');
const { clearYouthCache } = await import('@/lib/youth/world');

const PACK = uid(), OTHER_PACK = uid(), DEMO = uid();
const ADULT = uid(), MATE = uid(), YOUTH = uid(), YOUTH2 = uid(), COACH = uid(), COACH2 = uid(), OWNER = uid(), PENDING = uid(), TESTER = uid(), TESTER2 = uid(), TESTER3 = uid();
const Y_ITEM = uid(), M_ITEM = uid(), CLUB = uid(), C_ITEM = uid(), P_ITEM = uid(), T_ITEM = uid();
const EVERYONE = [ADULT, MATE, YOUTH, YOUTH2, COACH2, OWNER];

const actor = { actorAthleteId: COACH, actorName: 'Coach' };
const tag = (feedItemId: string, ids: string[], itemAuthorId: string | null) =>
  notifyMentions({ feedItemId, body: ids.map((id) => `@[N](${id})`).join(' '), ...actor, kind: 'comment', itemAuthorId, itemType: 'post' });
const reply = (feedItemId: string, authorAthleteId: string | null, audienceGroupId: string | null = null) =>
  notifyThreadParticipants({ feedItemId, authorAthleteId, audienceGroupId, ...actor, commentBody: 'words' });
const commented = (feedItemId: string, ids: string[]) => {
  for (const id of ids) db.tables.feed_comments.push({ id: uid(), feed_item_id: feedItemId, athlete_id: id, body: 'x', created_at: '2026-12-20T10:00:00Z', deleted_at: null });
};
const got = () => sent.map((s) => s.athleteId).sort();
const row = (id: string) => db.tables.feed_items.find((r) => r.id === id)!;

beforeEach(() => {
  clearYouthCache();
  h.broken = null;
  sent.length = 0;
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'role', 'extra_roles', 'is_super_user', 'email', 'is_youth', 'is_test_account', 'approved', 'group_id', 'status'],
      feed_items: ['id', 'type', 'author_athlete_id', 'activity_id', 'payload', 'visibility', 'deleted_at'],
      feed_comments: ['id', 'feed_item_id', 'athlete_id', 'body', 'created_at', 'deleted_at'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
    },
    fail: (q) => {
      const hit = h.broken === 'item' ? q.table === 'feed_items'
        : q.table === 'athletes' && q.columns === ({
          youth: 'id, is_youth', author: 'id, approved, role, extra_roles', tests: 'id, is_test_account',
          people: 'id, group_id, role, extra_roles, is_super_user, email',
        } as Record<string, string>)[h.broken ?? ''];
      return hit ? { code: '57014', message: 'timeout' } : null;
    },
  });
  const person = (id: string, over: object = {}) => ({
    id, role: 'runner', extra_roles: [], is_super_user: false, email: null, is_youth: false, is_test_account: false, approved: true, group_id: PACK, status: 'active', ...over,
  });
  db.tables.athletes.push(
    person(ADULT), person(MATE, { group_id: OTHER_PACK }), person(YOUTH, { role: 'u21', is_youth: true }), person(YOUTH2, { role: 'u21', is_youth: true }),
    person(COACH, { role: 'coach' }), person(COACH2, { extra_roles: ['coach'], group_id: null }), person(OWNER, { is_super_user: true, group_id: null }),
    person(PENDING, { approved: false }), person(TESTER, { is_test_account: true, group_id: DEMO }),
    person(TESTER2, { is_test_account: true, group_id: DEMO }), person(TESTER3, { is_test_account: true }),
  );
  const item = (id: string, author: string | null) => ({ id, type: 'post', author_athlete_id: author, payload: null, visibility: 'club', deleted_at: null });
  db.tables.feed_items.push(item(Y_ITEM, YOUTH), item(M_ITEM, MATE), item(CLUB, null), item(C_ITEM, COACH), item(P_ITEM, PENDING), item(T_ITEM, TESTER));
});

describe("a coach's comment on a youth's post", () => {
  it('tags: no adult and no other youth hears of it; the youth, the staff and the super user do', async () => {
    await tag(Y_ITEM, EVERYONE, YOUTH);
    expect(got()).toEqual([YOUTH, COACH2, OWNER].sort());
  });

  it('replies: an adult who commented on it earlier hears nothing; the staff in the thread do', async () => {
    commented(Y_ITEM, [ADULT, MATE, YOUTH2, COACH2]);
    expect(await reply(Y_ITEM, YOUTH)).toBe(1);
    expect(got()).toEqual([COACH2]);
  });

  it('the youth is still told of the comment itself', async () => {
    await notifyFeedInteraction({ feedItemId: Y_ITEM, authorAthleteId: YOUTH, ...actor, kind: 'comment', commentBody: 'words', itemType: 'post' });
    expect(got()).toEqual([YOUTH]);
  });
});

describe("on an adult's post", () => {
  it('tags: the adults, the staff and the super user, and no youth', async () => {
    await tag(M_ITEM, EVERYONE, MATE);
    expect(got()).toEqual([ADULT, MATE, COACH2, OWNER].sort());
  });

  it('replies: an adult still hears, a youth does not', async () => {
    commented(M_ITEM, [ADULT, YOUTH]);
    await reply(M_ITEM, MATE);
    expect(got()).toEqual([ADULT]);
  });
});

describe('posts everyone sees', () => {
  it.each([['a club post with no author', CLUB, null], ["the coach's own post", C_ITEM, COACH]] as const)('%s: everyone tagged, youth included', async (_n, id, author) => {
    await tag(id, EVERYONE, author);
    expect(got()).toEqual([...EVERYONE].sort());
  });

  it('a new post by the coach (no author passed) too', async () => {
    await notifyMentions({ feedItemId: C_ITEM, body: `@[A](${ADULT}) @[Y](${YOUTH})`, ...actor, kind: 'post' });
    expect(got()).toEqual([ADULT, YOUTH].sort());
  });
});

describe("the feed's other reasons to leave a post out", () => {
  it.each([['a pending runner', P_ITEM, PENDING], ['a test account', T_ITEM, TESTER]] as const)("%s's post: only its author and the staff", async (_n, id, author) => {
    await tag(id, [ADULT, YOUTH, COACH2, author], author);
    expect(got()).toEqual([COACH2, author].sort());
  });

  it('a run marked for its author only', async () => {
    row(M_ITEM).visibility = 'private';
    commented(M_ITEM, [ADULT, COACH2]);
    await tag(M_ITEM, [ADULT, MATE], MATE);
    await reply(M_ITEM, MATE);
    expect(got()).toEqual([MATE, COACH2].sort());
  });

  it("a pack's post: a tag does not reach another pack", async () => {
    Object.assign(row(CLUB), { payload: { audienceGroupId: PACK }, visibility: 'group' });
    await tag(CLUB, [ADULT, MATE, COACH2], null);
    expect(got()).toEqual([ADULT, COACH2].sort());
  });

  it('a post deleted in the meantime: nobody', async () => {
    row(M_ITEM).deleted_at = '2026-12-20T11:00:00Z';
    commented(M_ITEM, [ADULT]);
    await tag(M_ITEM, [ADULT, MATE], MATE);
    await reply(M_ITEM, MATE);
    expect(sent).toEqual([]);
  });
});

describe('a check that cannot be read sends nothing', () => {
  it.each(['item', 'author', 'tests', 'people'])('%s', async (what) => {
    commented(M_ITEM, [ADULT]);
    h.broken = what;
    await tag(M_ITEM, [ADULT, COACH2], MATE);
    await reply(M_ITEM, MATE);
    expect(sent).toEqual([]);
  });

  it('youth: only the people that list does not decide for', async () => {
    commented(M_ITEM, [ADULT]);
    h.broken = 'youth';
    await tag(M_ITEM, [ADULT, YOUTH, COACH2, MATE], MATE);
    await reply(M_ITEM, MATE);
    expect(got()).toEqual([COACH2, MATE].sort());
  });
});

it('only ever narrows: a subset of who was asked about, in order, and an unknown id is dropped', async () => {
  expect(await recipientsWhoMaySee(db.client as never, M_ITEM, [MATE, uid(), ADULT])).toEqual([MATE, ADULT]);
  expect(await recipientsWhoMaySee(db.client as never, M_ITEM, [])).toEqual([]);
});

it('gives the answer the feed gives, for every kind of reader and author', async () => {
  const people = db.tables.athletes.map((a) => a.id as string);
  const pairs: string[] = [];
  for (const author of people) {
    row(M_ITEM).author_athlete_id = author;
    const mine = await recipientsWhoMaySee(db.client as never, M_ITEM, people);
    const feeds: string[] = [];
    for (const id of people) {
      const viewer = { athleteId: id, groupId: null, isStaff: [COACH, COACH2].includes(id), isSuperUser: id === OWNER };
      const hidden = !viewer.isSuperUser && await hiddenFromCaller(db.client as never, viewer, author);
      if (!hidden && visibleToViewer(row(M_ITEM), viewer)) feeds.push(id);
    }
    expect(mine).toEqual(feeds);
    pairs.push(...mine.map((id) => `${id} reads ${author}`));
  }
  // The demo group's two see each other; a test account outside it is seen by neither.
  expect(pairs).toContain(`${TESTER2} reads ${TESTER}`);
  expect(pairs).not.toContain(`${TESTER} reads ${TESTER3}`);
});

it('reads each fact once, so no second read can fail and five people cost what one does', async () => {
  const before = db.log.length;
  await recipientsWhoMaySee(db.client as never, M_ITEM, [ADULT, YOUTH, MATE, COACH2, OWNER]);
  expect(db.log.slice(before).map((q) => q.columns).sort()).toEqual([
    'author_athlete_id, payload, visibility, activity_id',
    'id, approved, role, extra_roles', 'id, group_id, role, extra_roles, is_super_user, email', 'id, is_test_account', 'id, is_youth',
  ].sort());
});
