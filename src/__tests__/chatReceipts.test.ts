import { beforeEach, describe, expect, it, vi } from 'vitest';

/** lib/chat-receipts.ts and /api/me/read-receipts: who may see more than one tick. Synthetic data only. */

type Row = Record<string, unknown> & { id: string };
const s = {
  rows: [] as Row[],
  error: null as { code?: string; message?: string } | null,
  updates: [] as Array<Record<string, unknown>>,
  caller: { athleteId: 'a0' as string | null, viewingAsBy: undefined as string | undefined },
};

const client = {
  from: () => {
    let id: string | null = null;
    let updating = false;
    const b = {
      select: () => b,
      update: (p: Record<string, unknown>) => { updating = true; s.updates.push(p); return b; },
      eq: (_c: string, v: string) => { id = v; return updating ? Promise.resolve({ error: null }) : b; },
      in: (_c: string, ids: string[]) => Promise.resolve({ data: s.error ? null : s.rows.filter((r) => ids.includes(r.id)), error: s.error }),
      maybeSingle: () => Promise.resolve({ data: s.error ? null : s.rows.find((r) => r.id === id) ?? null, error: s.error }),
    };
    return b;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: s.caller }) }));

import { channelReceipts, chatReceipts, surelyAdult } from '@/lib/chat-receipts';
import { GET, PUT } from '@/app/api/me/read-receipts/route';

const db = client as unknown as Parameters<typeof chatReceipts>[0];
const adult = (id: string, more: Record<string, unknown> = {}): Row =>
  ({ id, role: 'runner', birth_date: '1980-01-01', is_youth: false, notification_prefs: null, ...more });
const ids = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`);
const put = (body: unknown) => PUT(new Request('http://x/', { method: 'PUT', body: JSON.stringify(body) }));

beforeEach(() => {
  s.rows = ids(12).map((id) => adult(id));
  s.error = null;
  s.updates = [];
  s.caller = { athleteId: 'a0', viewingAsBy: undefined };
});

describe('chatReceipts', () => {
  it('answers for 2 to 8 adults; the AI coach is not counted', async () => {
    expect(await chatReceipts(db, ids(2))).toEqual({ people: ids(2), adults: true, off: [] });
    expect((await chatReceipts(db, [...ids(8), 'aicoach']))?.people).toEqual(ids(8));
    expect(await chatReceipts(db, ids(9))).toBeNull();
    expect(await chatReceipts(db, ids(1))).toBeNull();
  });

  it('says nothing with somebody who is, or may be, under 21', async () => {
    for (const more of [{ is_youth: true }, { role: 'u21' }, { birth_date: '2010-01-01' }, { birth_date: null }]) {
      s.rows[1] = adult('a1', more);
      expect(await chatReceipts(db, ids(3))).toBeNull();
    }
    s.rows[1] = adult('a1', { birth_date: null, role: 'coach' });
    expect(await chatReceipts(db, ids(3))).not.toBeNull();
    expect(surelyAdult({ role: 'coach', birth_date: null, is_youth: true })).toBe(false);
  });

  it('says nothing when somebody was not found or the read failed', async () => {
    expect(await chatReceipts(db, ['a0', 'coach@example.com'])).toBeNull();
    s.error = { message: 'down' };
    expect(await chatReceipts(db, ids(2))).toBeNull();
  });

  it('names who turned it off', async () => {
    s.rows[1] = adult('a1', { notification_prefs: { readReceipts: false, coach: true } });
    s.rows[2] = adult('a2', { notification_prefs: { readReceipts: true } });
    expect((await chatReceipts(db, ids(3)))?.off).toEqual(['a1']);
  });

  it('a run chat: the people Stream has, one tick when they cannot be read', async () => {
    type Ch = Parameters<typeof channelReceipts>[1];
    const ch = (list: string[]) => ({ queryMembers: async () => ({ members: list.map((user_id) => ({ user_id })) }) }) as unknown as Ch;
    expect((await channelReceipts(db, ch(['a0', 'a1', 'aicoach'])))?.people).toEqual(['a0', 'a1']);
    expect(await channelReceipts(db, ch(ids(10)))).toBeNull();
    const down = { queryMembers: async () => { throw new Error('down'); } } as unknown as Ch;
    expect(await channelReceipts(db, down)).toBeNull();
  });
});

describe('/api/me/read-receipts', () => {
  it('is on until it is turned off, and keeps every other key', async () => {
    s.rows[0] = adult('a0', { notification_prefs: { coach: false, quietHours: { enabled: true } } });
    expect(await (await GET(new Request('http://x/'))).json()).toEqual({ ready: true, on: true });
    expect(await (await put({ on: false })).json()).toEqual({ ready: true, on: false });
    expect(s.updates).toEqual([{ notification_prefs: { coach: false, quietHours: { enabled: true }, readReceipts: false } }]);
  });

  it('turned on again: the key goes', async () => {
    s.rows[0] = adult('a0', { notification_prefs: { coach: false, readReceipts: false } });
    expect(await (await GET(new Request('http://x/'))).json()).toEqual({ ready: true, on: false });
    await put({ on: true });
    expect(s.updates).toEqual([{ notification_prefs: { coach: false } }]);
  });

  it('writes nothing for a bad body, a view-as or a failed read', async () => {
    expect((await put({ on: 'no' })).status).toBe(400);
    s.caller = { athleteId: 'a0', viewingAsBy: 'admin' };
    expect((await put({ on: false })).status).toBe(403);
    s.caller = { athleteId: 'a0', viewingAsBy: undefined };
    s.error = { message: 'down' };
    expect((await put({ on: false })).status).toBe(500);
    expect((await GET(new Request('http://x/'))).status).toBe(500);
    s.error = { code: '42703', message: 'column does not exist' };
    expect(await (await GET(new Request('http://x/'))).json()).toEqual({ ready: false, on: true });
    expect(s.updates).toEqual([]);
  });
});
