import { describe, expect, it, vi } from 'vitest';

// Q29-2: a failed roster read must never eject members. The coaches read timing out used to
// produce a roster without any staff, and ensureGroupChannel removed every coach from the room.

vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', upsertStreamUsersFromAthletes: async () => undefined }));

import { isCompleteRoster, packThreadMembers } from '@/lib/packs/thread-server';
import { ensureGroupChannel } from '@/lib/group-chat/server';

type Res = { data: unknown; error: { message: string } | null };

/** A fake db: one result per (table, discriminating filter); `fail` keys answer with an error. */
function fakeDb(fail: Set<string>) {
  return {
    from(table: string) {
      let key = table;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, v: unknown) => { key += `:${col}=${v}`; return q; };
      q.in = (col: string) => { key += `:${col}`; return q; };
      q.contains = (col: string) => { key += `:${col}`; return q; };
      const result = (): Res => {
        if (fail.has(key)) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        if (key.startsWith('groups')) return { data: { id: 'g1' }, error: null };
        if (key === 'athletes:group_id=g1') return { data: [{ id: 'runner', name: 'R', status: 'active' }], error: null };
        if (key === 'pack_leaders:pack_id=g1') return { data: [{ athlete_id: 'leader' }], error: null };
        if (key === 'athletes:role') return { data: [{ id: 'coach', status: 'active' }], error: null };
        if (key === 'athletes:role=admin') return { data: [{ id: 'admin' }], error: null };
        return { data: [], error: null };
      };
      q.maybeSingle = async () => result();
      q.then = (r: (v: Res) => unknown) => Promise.resolve(r(result()));
      return q;
    },
  };
}

function fakeStream(current: string[]) {
  const channel = {
    create: vi.fn(async () => ({})),
    addMembers: vi.fn(async () => ({})),
    removeMembers: vi.fn(async () => ({})),
    queryMembers: vi.fn(async () => ({ members: current.map((user_id) => ({ user_id })) })),
  };
  return { channel, stream: { channel: vi.fn(() => channel) } };
}

describe('group chat roster on a failed read (Q29-2)', () => {
  it('all reads succeed: complete roster, stale member removed', async () => {
    const db = fakeDb(new Set());
    const members = await packThreadMembers(db as never, 'g1');
    expect([...members!].sort()).toEqual(['admin', 'coach', 'leader', 'runner']);
    expect(isCompleteRoster(members!)).toBe(true);
    const { channel, stream } = fakeStream(['runner', 'coach', 'leader', 'admin', 'moved']);
    const r = await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
    expect(channel.removeMembers).toHaveBeenCalledWith(['moved']);
    expect(r.removed).toEqual(['moved']);
  });

  it('a failed coaches read removes nobody, and still adds the rest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = fakeDb(new Set(['athletes:role']));
    const members = await packThreadMembers(db as never, 'g1');
    expect(members).not.toContain('coach');
    expect(isCompleteRoster(members!)).toBe(false);
    const { channel, stream } = fakeStream(['runner', 'coach', 'leader', 'admin']);
    const r = await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
    expect(channel.removeMembers).not.toHaveBeenCalled();
    expect(r.removed).toEqual([]);
    expect(channel.addMembers).toHaveBeenCalledWith(expect.arrayContaining(['runner', 'leader', 'admin']));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each(['pack_leaders:pack_id=g1', 'athletes:role=admin', 'athletes:extra_roles', 'athletes:group_id=g1'])(
    'a failed %s read removes nobody', async (failing) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const db = fakeDb(new Set([failing]));
      const members = await packThreadMembers(db as never, 'g1');
      expect(isCompleteRoster(members!)).toBe(false);
      const { channel, stream } = fakeStream(['runner', 'coach', 'leader', 'admin']);
      await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
      expect(channel.removeMembers).not.toHaveBeenCalled();
      warn.mockRestore();
    });

  it('a hand-built roster is add-only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { channel, stream } = fakeStream(['a', 'b']);
    await ensureGroupChannel(stream as never, {} as never, 'g1', ['a'], null);
    expect(channel.removeMembers).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
