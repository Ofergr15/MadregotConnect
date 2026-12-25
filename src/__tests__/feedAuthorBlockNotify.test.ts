import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * An author who blocked someone used to still get "X commented on your post" / "X liked" / a kudos
 * from them — only the mention push checked athlete_blocks. notifyAthlete is what pushes AND writes
 * the inbox row (scheduled_notifications), so "not called" means no push and no inbox row.
 */

const h = vi.hoisted(() => ({
  blocks: [] as Array<{ blocker_athlete_id: string; blocked_athlete_id: string }>,
  inbox: [] as Array<{ audience_id: string; kind: string; actor_athlete_id: string }>,
}));

vi.mock('@/lib/push', () => ({
  notifyAthlete: async (n: { athleteId: string; kind: string; actorAthleteId: string }) => {
    h.inbox.push({ audience_id: n.athleteId, kind: n.kind, actor_athlete_id: n.actorAthleteId });
  },
}));
vi.mock('@/lib/athletes/test-accounts', () => ({ isTestAccount: async () => false }));
vi.mock('@/lib/youth/world', () => ({ sameWorldRecipients: async (_db: unknown, _a: string, ids: string[]) => ids }));
// Who may see the item is its own rule (feedPushAuthorGate.test.ts); here everyone may.
vi.mock('@/lib/feed/author-gate', () => ({ recipientsWhoMaySee: async (_db: unknown, _item: string, ids: string[]) => ids }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const f: Array<(r: Record<string, unknown>) => boolean> = [];
      const rows = () => (table === 'athlete_blocks' ? h.blocks : []) as Array<Record<string, unknown>>;
      const result = () => ({ data: rows().filter((r) => f.every((x) => x(r))), error: null });
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (k: string, v: unknown) => { f.push((r) => r[k] === v); return q; };
      q.in = (k: string, vs: unknown[]) => { f.push((r) => vs.includes(r[k])); return q; };
      q.limit = async () => result();
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return q;
    },
  }),
}));

import { notifyFeedInteraction, notifyMentions } from '@/lib/feed/notify';

const comment = (author: string, actor = 'dana') => notifyFeedInteraction({
  feedItemId: 'item-1', authorAthleteId: author, actorAthleteId: actor, actorName: actor, kind: 'comment', commentBody: 'nice',
});
const like = (author: string, itemType: string | null, actor = 'dana') => notifyFeedInteraction({
  feedItemId: 'item-1', authorAthleteId: author, actorAthleteId: actor, actorName: actor, kind: 'like', itemType,
});

describe('feed pushes to an author who blocked the actor', () => {
  beforeEach(() => {
    h.inbox = [];
    h.blocks = [{ blocker_athlete_id: 'author', blocked_athlete_id: 'dana' }];
  });

  it('comment: an author who blocked the commenter gets no push and no inbox row', async () => {
    await comment('author');
    expect(h.inbox).toEqual([]);
  });

  it('comment: an author who did not block the commenter still gets it', async () => {
    await comment('other-author');
    expect(h.inbox).toEqual([{ audience_id: 'other-author', kind: 'comment', actor_athlete_id: 'dana' }]);
  });

  it('comment: a block of someone else does not silence a different commenter', async () => {
    await comment('author', 'omer');
    expect(h.inbox).toHaveLength(1);
  });

  it('like on a post and kudos on a run: nothing to an author who blocked the liker', async () => {
    await like('author', 'post');
    await like('author', 'activity');
    expect(h.inbox).toEqual([]);
  });

  it('like and kudos still reach an author who did not block', async () => {
    await like('other-author', 'post');
    await like('other-author', 'activity', 'omer');
    expect(h.inbox.map((r) => r.kind)).toEqual(['like', 'kudos']);
  });

  it('mention (already gated): a blocker is skipped, the other tagged member is told', async () => {
    const A = '00000000-0000-4000-8000-00000000000a';
    const O = '00000000-0000-4000-8000-00000000000b';
    h.blocks = [{ blocker_athlete_id: A, blocked_athlete_id: 'dana' }];
    await notifyMentions({
      feedItemId: 'item-1',
      body: `hi @[Author](${A}) and @[Omer](${O})`,
      actorAthleteId: 'dana', actorName: 'dana', kind: 'comment',
    });
    expect(h.inbox.map((r) => r.audience_id)).toEqual([O]);
  });
});
