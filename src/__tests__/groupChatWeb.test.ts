import { describe, expect, it } from 'vitest';
import { badgeOf, clientMessageId, lastAtLabel, muteFailure, threadLines, withMuted, type ChatList } from '@/lib/group-chat/web';
import { cleanClientId, type ChatRow } from '@/lib/group-chat/logic';

const row = (groupId: string, unread: number, muted = false): ChatRow => ({
  groupId, name: groupId, channelId: `c-${groupId}`, lastText: null, lastAuthorId: null, lastAuthorName: null,
  lastAt: null, unread, lastReadByOthers: null, muted,
});

describe('web group chat (task 245)', () => {
  it('a muted chat keeps its count but goes quiet; nothing unread = no badge', () => {
    expect(badgeOf(row('a', 3))).toEqual({ count: '3', quiet: false });
    expect(badgeOf(row('a', 3, true))).toEqual({ count: '3', quiet: true });
    expect(badgeOf(row('a', 0, true))).toBeNull();
    expect(badgeOf(row('a', 250))).toEqual({ count: '99+', quiet: false });
  });

  it('a toggle recomputes the total the server way (muted rows do not count)', () => {
    const list: ChatList = { chats: [row('a', 3), row('b', 5)], unreadTotal: 8, streamError: null };
    const m = withMuted(list, 'b', true);
    expect(m.unreadTotal).toBe(3);
    expect(m.chats.find((c) => c.groupId === 'b')?.muted).toBe(true);
    expect(list.chats[1].muted).toBe(false); // the input is not mutated
    expect(withMuted(m, 'b', false).unreadTotal).toBe(8);
  });

  it('maps the mute route failures', () => {
    expect(muteFailure(503)).toBe('unavailable');
    expect(muteFailure(404)).toBe('off');
    expect(muteFailure(500)).toBe('failed');
    expect(muteFailure(403)).toBe('failed');
  });

  it('labels today by time and other days by date, in Israel time', () => {
    const now = new Date('2026-11-28T10:00:00Z');
    expect(lastAtLabel('2026-11-28T09:05:00Z', now)).toBe('11:05');
    expect(lastAtLabel('2026-11-27T09:05:00Z', now)).toMatch(/27/);
    // 23:30 UTC on the 27th is already the 28th in Israel.
    expect(lastAtLabel('2026-11-27T23:30:00Z', now)).toBe('01:30');
    expect(lastAtLabel(null, now)).toBe('');
    expect(lastAtLabel('nope', now)).toBe('');
  });

  it('the thread drops deleted messages and replies, oldest first, marks mine', () => {
    const lines = threadLines([
      { id: '2', text: 'b', created_at: '2026-11-28T10:01:00Z', user: { id: 'me', name: 'Dana · רץ' } },
      { id: '1', text: 'a', created_at: '2026-11-28T10:00:00Z', user: { id: 'x', name: 'Yoav' } },
      { id: '3', text: 'gone', type: 'deleted', created_at: '2026-11-28T10:02:00Z' },
      { id: '4', text: 'reply', parent_id: '1', created_at: '2026-11-28T10:03:00Z' },
    ], 'me');
    expect(lines.map((l) => l.id)).toEqual(['1', '2']);
    expect(lines[1]).toMatchObject({ mine: true, authorName: 'Dana' });
    expect(lines[0].mine).toBe(false);
    expect(threadLines([{ id: '1', user: { id: 'me' } }], null)[0].mine).toBe(false);
  });

  it('a client id the send route accepts (so a retry lands once)', () => {
    const id = clientMessageId();
    expect(cleanClientId(id)).toBe(id);
    expect(clientMessageId(() => 'x'.repeat(100)).length).toBe(64);
  });
});
