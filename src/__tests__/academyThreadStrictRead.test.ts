import { describe, expect, it, vi } from 'vitest';

// Q30-3: syncAcademyThreadCoaches removes the coaches the manager took off a trainee, unless they
// still hold the manager seat. A failed manager-seat read used to read as "no managers", so an admin
// who had also been a coach was ejected. Now the seat read is strict: a failure skips removal, and a
// missing table/column (migration not pasted) is empty and complete, so removal still runs.

vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', upsertStreamUsersFromAthletes: async () => undefined }));
vi.mock('@/lib/academy/trainee-coaches', () => ({ coachIdsOf: async () => ['guy'] }));

import { syncAcademyThreadCoaches } from '@/lib/academy/thread-server';

type Res = { data: unknown; error: { message: string; code?: string } | null };

function fakeDb(opts: { fail?: string[]; missing?: Record<string, string> } = {}) {
  const fail = new Set(opts.fail ?? []);
  const missing = new Map(Object.entries(opts.missing ?? {}));
  return {
    from(table: string) {
      let key = table;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, v: unknown) => { key += `:${col}=${v}`; return q; };
      q.contains = (col: string) => { key += `:${col}`; return q; };
      const result = (): Res => {
        const code = missing.get(key);
        if (code) return { data: null, error: { code, message: 'does not exist' } };
        if (fail.has(key)) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        if (key === 'athletes:id=yoav') return { data: { academy_coach_id: 'guy' }, error: null };
        if (key === 'athletes:role=admin') return { data: [{ id: 'boss' }], error: null };
        if (key === 'athletes:extra_roles') return { data: [{ id: 'eli' }], error: null };
        return { data: [], error: null };
      };
      q.maybeSingle = async () => result();
      q.then = (r: (v: Res) => unknown) => Promise.resolve(r(result()));
      return q;
    },
  };
}

function fakeStream() {
  const channel = {
    create: vi.fn(async () => ({})),
    addMembers: vi.fn(async () => ({})),
    removeMembers: vi.fn(async () => ({})),
  };
  return { channel, stream: { channel: vi.fn(() => channel) } };
}

describe('syncAcademyThreadCoaches strict roster (Q30-3)', () => {
  it('all reads succeed: the removed coach leaves, the manager who was a coach stays', async () => {
    const { channel, stream } = fakeStream();
    const r = await syncAcademyThreadCoaches(stream as never, fakeDb() as never, 'yoav', ['dana', 'eli']);
    expect(r.removed).toEqual(['dana']);
    expect(channel.removeMembers).toHaveBeenCalledWith(['dana']);
  });

  it.each(['athletes:extra_roles', 'athletes:role=admin', 'athletes:is_super_user=true', 'athletes:id=yoav'])(
    'a failed %s read removes nobody (adds still run)', async (failing) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { channel, stream } = fakeStream();
      const r = await syncAcademyThreadCoaches(stream as never, fakeDb({ fail: [failing] }) as never, 'yoav', ['dana', 'eli']);
      expect(r.removed).toEqual([]);
      expect(channel.removeMembers).not.toHaveBeenCalled();
      expect(channel.addMembers).toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

  it.each([['athletes:extra_roles', '42703'], ['athletes:is_super_user=true', '42703'], ['athletes:extra_roles', 'PGRST204']])(
    'a missing column (%s → %s) is empty and complete: removal runs', async (key, code) => {
      const { channel, stream } = fakeStream();
      const r = await syncAcademyThreadCoaches(stream as never, fakeDb({ missing: { [key]: code } }) as never, 'yoav', ['dana']);
      expect(r.removed).toEqual(['dana']);
      expect(channel.removeMembers).toHaveBeenCalledWith(['dana']);
    });

  it('a missing extra_roles column means that manager is not a manager: removed like any coach', async () => {
    const { stream } = fakeStream();
    const r = await syncAcademyThreadCoaches(stream as never, fakeDb({ missing: { 'athletes:extra_roles': '42703' } }) as never, 'yoav', ['eli']);
    expect(r.removed).toEqual(['eli']);
  });
});
