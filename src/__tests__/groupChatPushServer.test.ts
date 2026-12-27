import { describe, expect, it, vi } from 'vitest';
import { chatPushCopy, recipientsWhoBlockedAuthor } from '@/lib/group-chat/push-server';

vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch

function dbReturning(result: { data?: unknown; error?: unknown } | 'throw') {
  const seen: { table?: string; blocked?: unknown; blockers?: unknown } = {};
  const q: any = {
    select: () => q,
    eq: (_c: string, v: unknown) => { seen.blocked = v; return q; },
    in: async (_c: string, v: unknown) => {
      seen.blockers = v;
      if (result === 'throw') throw new Error('network');
      return { data: result.data ?? null, error: result.error ?? null };
    },
  };
  return { db: { from: (t: string) => { seen.table = t; return q; } } as any, seen };
}

describe('recipientsWhoBlockedAuthor', () => {
  it('returns the recipients that blocked the author', async () => {
    const { db, seen } = dbReturning({ data: [{ blocker_athlete_id: 'b' }, { blocker_athlete_id: 'c' }] });
    const out = await recipientsWhoBlockedAuthor(db, 'author', ['a', 'b', 'c']);
    expect([...out].sort()).toEqual(['b', 'c']);
    expect(seen).toMatchObject({ table: 'athlete_blocks', blocked: 'author', blockers: ['a', 'b', 'c'] });
  });

  it('does not query when there are no recipients', async () => {
    const { db, seen } = dbReturning({ data: [] });
    expect((await recipientsWhoBlockedAuthor(db, 'author', [])).size).toBe(0);
    expect(seen.table).toBeUndefined();
  });

  it('fails open on a query error (unapplied migration must not silence a chat)', async () => {
    const { db } = dbReturning({ error: { message: 'relation does not exist' } });
    expect((await recipientsWhoBlockedAuthor(db, 'author', ['a'])).size).toBe(0);
  });

  it('fails open when the read throws', async () => {
    const { db } = dbReturning('throw');
    expect((await recipientsWhoBlockedAuthor(db, 'author', ['a'])).size).toBe(0);
  });

  it('tolerates a null data payload', async () => {
    const { db } = dbReturning({ data: null });
    expect((await recipientsWhoBlockedAuthor(db, 'author', ['a'])).size).toBe(0);
  });
});

describe('chatPushCopy', () => {
  const ctx = { authorName: 'Dana', groupName: 'Pack A', preview: 'see you at 6' };

  it('titles a plain message "name · group" in both locales', () => {
    expect(chatPushCopy({ kind: 'group_chat_message' } as never, 'en', ctx)).toEqual({ title: 'Dana · Pack A', body: 'see you at 6' });
    expect(chatPushCopy({ kind: 'group_chat_message' } as never, 'he', ctx).title).toBe('Dana · Pack A');
  });

  it('uses the mention copy for a mention entry', () => {
    expect(chatPushCopy({ kind: 'group_chat_mention' } as never, 'en', ctx).title).toBe('Dana mentioned you · Pack A');
    expect(chatPushCopy({ kind: 'group_chat_mention' } as never, 'he', ctx).title).toBe('אזכור מ־Dana · Pack A');
  });

  it('falls back to a generic body when the preview is empty', () => {
    expect(chatPushCopy({ kind: 'group_chat_message' } as never, 'en', { ...ctx, preview: '' }).body).toBe('Tap to read');
    expect(chatPushCopy({ kind: 'group_chat_mention' } as never, 'he', { ...ctx, preview: '  ' }).body).toBe('לחצו לקריאה');
  });

  it('clips a long mention preview to 90 chars plus an ellipsis', () => {
    const body = chatPushCopy({ kind: 'group_chat_mention' } as never, 'en', { ...ctx, preview: 'x'.repeat(200) }).body;
    expect(body).toBe(`${'x'.repeat(90)}…`);
  });

  it('copes with a missing author name', () => {
    const t = chatPushCopy({ kind: 'group_chat_message' } as never, 'en', { ...ctx, authorName: null }).title;
    expect(t.endsWith(' · Pack A')).toBe(true);
    expect(t.length).toBeGreaterThan(' · Pack A'.length);
  });
});
