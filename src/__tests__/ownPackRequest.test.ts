// A member who asked to change pack sees, in their own profile answer, that the request still waits. Nobody else's
// answer carries it, and a read that failed is left out, never "none".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { code: string; message: string } | null };
interface Query {
  select: () => Query; order: () => Query; limit: () => Query; in: () => Query;
  eq: (k: string, v: unknown) => Query;
  single: () => Promise<Answer>; maybeSingle: () => Promise<Answer>;
  then: (ok: (r: Answer) => unknown, no?: (e: unknown) => unknown) => Promise<unknown>;
}
const h = vi.hoisted(() => ({
  caller: {} as Record<string, unknown>,
  me: {} as Record<string, unknown>,
  requests: [] as Array<Record<string, unknown>>,
  fail: null as null | (() => Promise<unknown>),
  asked: [] as string[],
}));

vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const where: Array<[string, unknown]> = [];
      const one = async (): Promise<Answer> => {
        if (table === 'athletes') return { data: h.me, error: null };
        if (table !== 'group_change_requests') return { data: null, error: null };
        h.asked.push(table);
        if (h.fail) return (await h.fail()) as Answer;
        const rows = h.requests.filter((r) => where.every(([k, v]) => r[k] === v));
        if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one' } };
        return { data: rows[0] ?? null, error: null };
      };
      const q: Query = {
        select: () => q, order: () => q, limit: () => q, in: () => q,
        eq: (k, v) => { where.push([k, v]); return q; },
        single: one, maybeSingle: one,
        then: (ok, no) => Promise.resolve<Answer>({ data: [], error: null }).then(ok, no),
      };
      return q;
    },
  }),
}));

import { GET } from '@/app/api/athletes/me/route';

const request = (over: Row = {}) => h.requests.push({
  id: `r${h.requests.length}`, athlete_id: 'm', to_group_id: 'g2', note: 'my knee hurts', status: 'pending', created_at: '2026-12-20T08:00:00Z',
  decided_by: null, ...over,
});
const read = async () => {
  const res = await GET(new NextRequest('http://x/api/athletes/me?id=m'));
  expect(res.status).toBe(200);
  return ((await res.json()) as { athlete: Row }).athlete;
};

beforeEach(() => {
  h.me = { id: 'm', name: 'M', email: 'm@example.test', group_id: 'g3', pending_group_id: null, pending_group_from: null };
  h.requests = [];
  h.fail = null;
  h.asked = [];
  h.caller = { athleteId: 'm', isStaff: false, isSuperUser: false, role: 'runner' };
});

describe('GET /api/athletes/me: my own pack request', () => {
  it('says which pack I asked for and when; not the note, not who decides', async () => {
    request();
    const me = await read();
    expect(me.packRequest).toEqual({ toGroupId: 'g2', createdAt: '2026-12-20T08:00:00Z' });
    expect(JSON.stringify(me)).not.toContain('knee');
  });

  it('is null when nothing waits: never asked, answered, or taken back', async () => {
    expect((await read()).packRequest).toBeNull();
    for (const status of ['declined', 'approved', 'withdrawn']) request({ status });
    request({ athlete_id: 'other' });
    expect((await read()).packRequest).toBeNull();
  });

  it('is null when I am already in the pack I asked for', async () => {
    request({ to_group_id: 'g3' });
    expect((await read()).packRequest).toBeNull();
  });

  it('a member with no pack yet has it too', async () => {
    h.me.group_id = null;
    request();
    expect((await read()).packRequest).toMatchObject({ toGroupId: 'g2' });
  });

  it('a coach has it in their own answer, like any member', async () => {
    h.caller = { athleteId: 'm', isStaff: true, isSuperUser: false, role: 'coach' };
    request();
    expect((await read()).packRequest).toMatchObject({ toGroupId: 'g2' });
  });

  it('is neither read nor sent to a coach, an admin, or an admin viewing the app as me', async () => {
    request();
    for (const caller of [
      { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach' },
      { athleteId: null, isStaff: true, isSuperUser: true, role: 'admin' },
      { athleteId: 'm', isStaff: false, isSuperUser: false, role: 'runner', viewingAsBy: 'admin@example.test' },
    ]) {
      h.caller = caller;
      expect(await read()).not.toHaveProperty('packRequest');
    }
    expect(h.asked).toEqual([]);
  });

  it('is left out when it could not be read, and the profile still answers', async () => {
    request();
    for (const fail of [
      async () => ({ data: null, error: { code: '42P01', message: 'before 189' } }),
      async () => ({ data: null, error: { code: '57014', message: 'timeout' } }),
      async () => { throw new Error('down'); },
    ]) {
      h.fail = fail;
      const me = await read();
      expect(me).not.toHaveProperty('packRequest');
      expect(me.name).toBe('M');
    }
  });
});
