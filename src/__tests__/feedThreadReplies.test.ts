import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { FEATURES } from '@/lib/features/flags';
import { threadReplyCopy } from '@/lib/notifications/copy';

/**
 * SC-1 (15.12 gaps): a comment notifies every earlier participant of the thread, not only the post author —
 * once per person, never the commenter, not the author (their own push), not someone the comment tags (the
 * mention), not someone who blocked the commenter, not someone who can no longer see a pack post. The push itself
 * is notifyAthlete with category `teammates`, so the category switch and quiet hours apply exactly as for the
 * author's comment push (those live in lib/push.ts and have their own tests).
 */

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flag = { on: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string) => f === 'notif_thread_replies' && flag.on }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), sameWorldRecipients: async (_db: unknown, _a: string, ids: string[]) => ids }));
const pushed: Array<Record<string, unknown>> = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: Record<string, unknown>) => { pushed.push(o); return { subscriptions: 1, delivered: 1 }; },
}));

const { threadReplyRecipients, notifyThreadParticipants, THREAD_REPLIES_FEATURE } = await import('@/lib/feed/notify');

const ITEM = uid(), PACK = uid(), OTHER_PACK = uid();
const AUTHOR = uid(), ME = uid(), A = uid(), B = uid(), TAGGED = uid(), BLOCKER = uid(), COACH = uid(), MOVED = uid();

function comment(athlete: string, deleted = false) {
  db.tables.feed_comments.push({ id: uid(), feed_item_id: ITEM, athlete_id: athlete, body: 'x', created_at: new Date().toISOString(), deleted_at: deleted ? new Date().toISOString() : null });
}
const run = (over: Partial<Parameters<typeof notifyThreadParticipants>[0]> = {}) =>
  notifyThreadParticipants({ feedItemId: ITEM, authorAthleteId: AUTHOR, actorAthleteId: ME, actorName: 'אני', commentBody: 'יופי', ...over });
const recipients = () => pushed.map((p) => p.athleteId).sort();

beforeEach(() => {
  db = createMemoryDb({
    schema: {
      feed_comments: ['id', 'feed_item_id', 'athlete_id', 'body', 'created_at', 'deleted_at'],
      athletes: ['id', 'group_id', 'role', 'is_test_account', 'extra_roles', 'is_super_user', 'email', 'approved', 'is_youth'],
      feed_items: ['id', 'author_athlete_id', 'activity_id', 'payload', 'visibility', 'deleted_at'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
    },
  });
  db.tables.athletes.push(
    { id: AUTHOR, group_id: PACK, role: 'runner' }, { id: ME, group_id: PACK, role: 'runner' },
    { id: A, group_id: PACK, role: 'runner' }, { id: B, group_id: PACK, role: 'runner' },
    { id: TAGGED, group_id: PACK, role: 'runner' }, { id: BLOCKER, group_id: PACK, role: 'runner' },
    { id: COACH, group_id: null, role: 'coach' }, { id: MOVED, group_id: OTHER_PACK, role: 'runner' },
  );
  db.tables.feed_items.push({ id: ITEM, author_athlete_id: AUTHOR, payload: null, visibility: 'club', deleted_at: null });
  pushed.length = 0;
  flag.on = true;
});

describe('threadReplyRecipients (pure)', () => {
  it('everyone who commented before, once each, in order', () => {
    expect(threadReplyRecipients({ commenterIds: [A, B, A, B, A], actorAthleteId: ME, authorAthleteId: AUTHOR, mentionedIds: [] })).toEqual([A, B]);
  });
  it('never the commenter, the author, or someone this comment tags', () => {
    expect(threadReplyRecipients({ commenterIds: [ME, AUTHOR, A, TAGGED, ME], actorAthleteId: ME, authorAthleteId: AUTHOR, mentionedIds: [TAGGED] })).toEqual([A]);
  });
  it('an item with no author: every other participant', () => {
    expect(threadReplyRecipients({ commenterIds: [A, null, '', B], actorAthleteId: ME, authorAthleteId: null, mentionedIds: [] })).toEqual([A, B]);
  });
});

describe('notifyThreadParticipants', () => {
  it('the flag is server-side and default off', () => {
    expect(THREAD_REPLIES_FEATURE).toBe('notif_thread_replies');
    expect(FEATURES.notif_thread_replies.defaultEnabled).toBe(false);
  });

  it('flag off: nobody but the author path (nothing here)', async () => {
    flag.on = false;
    comment(A); comment(B);
    expect(await run()).toBe(0);
    expect(pushed).toEqual([]);
  });

  it('notifies each earlier participant once, as a teammates comment push to the post', async () => {
    comment(A); comment(B); comment(A); comment(AUTHOR); comment(ME); comment(ME);
    expect(await run()).toBe(2);
    expect(recipients()).toEqual([A, B].sort());
    for (const p of pushed) {
      expect(p).toMatchObject({ kind: 'comment', category: 'teammates', actorAthleteId: ME, url: `/feed?item=${ITEM}`, tag: `feed-comment-${ITEM}` });
      expect((p.copy as (l: 'he' | 'en') => { body: string })('en').body).toBe('יופי');
    }
  });

  it('a deleted comment does not make someone a participant', async () => {
    comment(A, true); comment(B);
    await run();
    expect(recipients()).toEqual([B]);
  });

  it('someone tagged in this comment gets only the mention (not a second push here)', async () => {
    comment(A); comment(TAGGED);
    await run({ commentBody: `@[Tag](${TAGGED}) look` });
    expect(recipients()).toEqual([A]);
  });

  it('someone who blocked the commenter is not told', async () => {
    comment(A); comment(BLOCKER);
    db.tables.athlete_blocks.push({ blocker_athlete_id: BLOCKER, blocked_athlete_id: ME });
    await run();
    expect(recipients()).toEqual([A]);
  });

  it('a test-account commenter reaches nobody', async () => {
    comment(A);
    db.tables.athletes.find((a) => a.id === ME)!.is_test_account = true;
    expect(await run()).toBe(0);
    expect(pushed).toEqual([]);
  });

  it('a pack-only post: only the pack and staff as they are now (no exposure widening)', async () => {
    comment(A); comment(COACH); comment(MOVED);
    await run({ audienceGroupId: PACK });
    expect(recipients()).toEqual([A, COACH].sort());
  });

  it('a club-wide post: a participant in another pack is still a participant', async () => {
    comment(MOVED);
    await run();
    expect(recipients()).toEqual([MOVED]);
  });

  it('a failed comments read notifies nobody and does not throw', async () => {
    db = createMemoryDb({ schema: { athletes: ['id', 'is_test_account'] } });
    await expect(run()).resolves.toBe(0);
    expect(pushed).toEqual([]);
  });
});

describe('threadReplyCopy', () => {
  it('he and en, with the comment as the body and a fallback', () => {
    expect(threadReplyCopy('en', { name: 'Dana', commentBody: 'Nice!' })).toEqual({ title: 'Dana also commented on a post you commented on 💬', body: 'Nice!' });
    expect(threadReplyCopy('he', { name: 'Dana', commentBody: 'Nice!' })).toEqual({ title: 'תגובה חדשה מ־Dana בשרשור 💬', body: 'Nice!' });
    expect(threadReplyCopy('he', { name: '' }).body).toBe('היכנסו לפיד כדי לראות');
    expect(threadReplyCopy('en', { name: null }).title).toContain('Someone');
  });
});
