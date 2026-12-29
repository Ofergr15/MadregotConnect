import { describe, expect, it, vi } from 'vitest';

// Q29-2: a failed roster read must never eject members. The coaches read timing out used to
// produce a roster without any staff, and ensureGroupChannel removed every coach from the room.

vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', upsertStreamUsersFromAthletes: async () => undefined }));

import { packThreadMembers } from '@/lib/packs/thread-server';
import { ensureGroupChannel } from '@/lib/group-chat/server';

type Res = { data: unknown; error: { message: string; code?: string } | null };

/** A fake db: one result per (table, discriminating filter); `fail` keys answer with an error. */
function fakeDb(fail: Set<string>, missing: Map<string, string> = new Map()) {
  return {
    from(table: string) {
      let key = table;
      let ids: string[] = [];
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, v: unknown) => { key += `:${col}=${v}`; return q; };
      q.in = (col: string, v: string[]) => { key += `:${col}`; if (col === 'id') ids = v; return q; };
      q.order = () => q; q.range = () => q; // the birth dates, read page by page: nobody without one here
      q.contains = (col: string) => { key += `:${col}`; return q; };
      const result = (): Res => {
        const code = missing.get(key);
        if (code) return { data: null, error: { code, message: code === '42P01' ? 'relation does not exist' : 'column does not exist' } };
        if (fail.has(key)) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        if (key.startsWith('groups')) return { data: { id: 'g1' }, error: null };
        if (key === 'athletes:group_id=g1') return { data: [{ id: 'runner', name: 'R', status: 'active' }], error: null };
        if (key === 'pack_leaders:pack_id=g1') return { data: [{ athlete_id: 'leader' }], error: null };
        if (key === 'athletes:role') return { data: [{ id: 'coach', status: 'active' }], error: null };
        if (key === 'athletes:role=admin') return { data: [{ id: 'admin' }], error: null };
        if (key === 'athletes:id') return { data: ids.map((id) => ({ id, email: `${id}@x`, status: 'active' })), error: null };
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
    expect([...members!.ids].sort()).toEqual(['admin', 'coach', 'leader', 'runner']);
    expect(members!.complete).toBe(true);
    const { channel, stream } = fakeStream(['runner', 'coach', 'leader', 'admin', 'moved']);
    const r = await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
    expect(channel.removeMembers).toHaveBeenCalledWith(['moved']);
    expect(r.removed).toEqual(['moved']);
  });

  it('a failed coaches read removes nobody, and still adds the rest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = fakeDb(new Set(['athletes:role']));
    const members = await packThreadMembers(db as never, 'g1');
    expect(members!.ids).not.toContain('coach');
    expect(members!.complete).toBe(false);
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
      expect(members!.complete).toBe(false);
      const { channel, stream } = fakeStream(['runner', 'coach', 'leader', 'admin']);
      await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
      expect(channel.removeMembers).not.toHaveBeenCalled();
      warn.mockRestore();
    });

  it('an incomplete roster is add-only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { channel, stream } = fakeStream(['a', 'b']);
    const r = await ensureGroupChannel(stream as never, fakeDb(new Set()) as never, 'g1', { ids: ['a'], complete: false }, null);
    expect(channel.removeMembers).not.toHaveBeenCalled();
    expect(channel.queryMembers).not.toHaveBeenCalled();
    expect(r.removed).toEqual([]);
    expect(channel.addMembers).toHaveBeenCalledWith(['a']);
    warn.mockRestore();
  });

  it('a Stream member page that fails mid-listing removes nobody', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { channel, stream } = fakeStream([]);
    let call = 0;
    channel.queryMembers.mockImplementation(async () => {
      call += 1;
      if (call === 1) return { members: Array.from({ length: 100 }, (_, i) => ({ user_id: `u${i}` })) };
      throw new Error('stream 503');
    });
    const r = await ensureGroupChannel(stream as never, fakeDb(new Set()) as never, 'g1', { ids: ['a'], complete: true }, null);
    expect(channel.removeMembers).not.toHaveBeenCalled();
    expect(r.removed).toEqual([]);
    warn.mockRestore();
  });
});

// Q30-3: a source whose table or column doesn't exist yet (a migration not pasted) holds nobody for
// certain — empty AND complete — so the strict read must not throw and block the removal step.
describe('group chat roster when a table or column is missing (Q30-3)', () => {
  it.each([
    ['pack_leaders:pack_id=g1', '42P01'],
    ['pack_leaders:pack_id=g1', 'PGRST205'],
    ['athletes:extra_roles', '42703'],
    ['athletes:is_super_user=true', '42703'],
    ['athletes:extra_roles', 'PGRST204'],
  ])('%s → %s reads as empty and complete; removal still runs', async (key, code) => {
    const db = fakeDb(new Set(), new Map([[key, code]]));
    const members = await packThreadMembers(db as never, 'g1');
    expect(members!.complete).toBe(true);
    const { channel, stream } = fakeStream(['runner', 'coach', 'admin', 'moved']);
    const r = await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
    expect(channel.removeMembers).toHaveBeenCalledWith(['moved']);
    expect(r.removed).toEqual(['moved']);
  });

  it('a missing pack_leaders table drops only the leaders', async () => {
    const db = fakeDb(new Set(), new Map([['pack_leaders:pack_id=g1', '42P01']]));
    const members = await packThreadMembers(db as never, 'g1');
    expect([...members!.ids].sort()).toEqual(['admin', 'coach', 'runner']);
  });

  it('a non-schema error next to a missing table still aborts removal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = fakeDb(new Set(['athletes:role=admin']), new Map([['pack_leaders:pack_id=g1', '42P01']]));
    const members = await packThreadMembers(db as never, 'g1');
    expect(members!.complete).toBe(false);
    const { channel, stream } = fakeStream(['runner', 'coach', 'admin', 'moved']);
    await ensureGroupChannel(stream as never, db as never, 'g1', members!, null);
    expect(channel.removeMembers).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a non-schema error still throws from the strict leaders read', async () => {
    const { packLeaderIds } = await import('@/lib/packs/server');
    await expect(packLeaderIds(fakeDb(new Set(['pack_leaders:pack_id=g1'])) as never, 'g1', { strict: true })).rejects.toThrow(/pack_leaders read failed/);
    expect(await packLeaderIds(fakeDb(new Set(), new Map([['pack_leaders:pack_id=g1', '42P01']])) as never, 'g1', { strict: true })).toEqual([]);
  });

  it('strict manager-seat read: missing column is empty, a timeout throws', async () => {
    const { academyManagerSeatIds } = await import('@/lib/academy/thread-server');
    expect(await academyManagerSeatIds(fakeDb(new Set(), new Map([['athletes:extra_roles', '42703']])) as never, { strict: true })).toEqual(['admin']);
    await expect(academyManagerSeatIds(fakeDb(new Set(['athletes:extra_roles'])) as never, { strict: true })).rejects.toThrow(/manager seat read failed/);
  });
});
