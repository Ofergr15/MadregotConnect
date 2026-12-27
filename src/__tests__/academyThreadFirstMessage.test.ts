import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/academy/threads/messages into a conversation nobody opened yet. Stream refuses a message to a
 * channel that does not exist, so a new trainee's first message was a 500 and reached nobody. The route now
 * opens it by the rules of POST /api/academy/threads and sends once more.
 */

type Row = Record<string, unknown>;
let athletes: Row[] = [];
let youthReadFails = false, noYouthColumn = false;
const supabase = {
  from: (table: string) => {
    let rows = table === 'athletes' ? [...athletes] : [];
    let error: unknown = null;
    const q: any = {
      select: (cols = '') => {
        if (/is_youth/.test(cols)) {
          if (youthReadFails) error = { code: '57014', message: 'timed out' };
          else if (noYouthColumn) error = { code: '42703', message: 'column athletes.is_youth does not exist' };
        }
        return q;
      },
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
      in: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[c])); return q; },
      contains: (c: string, vs: unknown[]) => { rows = rows.filter((r) => vs.every((v) => ((r[c] as unknown[]) ?? []).includes(v))); return q; },
      order: () => q, limit: () => q,
      maybeSingle: async () => ({ data: error ? null : rows[0] ?? null, error }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(ok),
    };
    return q;
  },
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => supabase }));

// A Stream with real find-or-create: one channel per id, and a message to a missing one is refused.
const channels = new Map<string, { members: Set<string>; messages: Row[] }>();
let created = 0, attempts = 0;
let failure: unknown = null;
const gone = () => Object.assign(new Error('StreamChat error code 16: SendMessage failed'), { code: 16, status: 404 });
vi.mock('@/lib/stream/server', () => ({
  CHANNEL_TYPE: 'messaging',
  upsertStreamUsersFromAthletes: async () => undefined,
  getStreamServerClient: () => ({
    queryChannels: async (f: { id: string }) => (channels.has(f.id) ? [{ state: { messages: channels.get(f.id)!.messages } }] : []),
    channel: (_type: string, id: string, data?: { members: string[] }) => ({
      create: async () => {
        await Promise.resolve();
        if (channels.has(id)) throw new Error('already there');
        created += 1; channels.set(id, { members: new Set(data?.members), messages: [] });
      },
      addMembers: async (ids: string[]) => { ids.forEach((m) => channels.get(id)?.members.add(m)); },
      sendMessage: async (m: Row) => {
        attempts += 1;
        await Promise.resolve();
        if (failure) throw failure;
        const c = channels.get(id);
        if (!c) throw gone();
        c.messages.push(m);
        return { message: { id: `m${c.messages.length}` } };
      },
    }),
  }),
}));

const pushed: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { athleteId: string }) => { pushed.push(o.athleteId); } }));
let leftReadOnly = false;
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async () => false,
  readClubEnablementRows: async ([feature]: string[]) => ({ rows: leftReadOnly ? [{ feature, scope_type: 'club', scope_id: '*', enabled: feature === 'academy_left_read_only' }] : [], failed: false }),
}));
let caller: Row = {};
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));

const { GET, POST } = await import('@/app/api/academy/threads/messages/route');
const { POST: OPEN } = await import('@/app/api/academy/threads/route');
const { isMissingThread } = await import('@/lib/academy/thread-server');
const { academyChannelId } = await import('@/lib/academy/thread');
const { clearYouthCache, youthAthleteIds } = await import('@/lib/youth/world');

const as = (id: string, role = 'runner') => { caller = { athleteId: id, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false, email: id }; };
const send = (athleteId: string, text: string) =>
  POST(new Request('http://x/api/academy/threads/messages', { method: 'POST', body: JSON.stringify({ athleteId, text }) }));
const room = (id: string) => channels.get(academyChannelId(id));
const members = (id: string) => [...(room(id)?.members ?? [])].sort();

beforeEach(() => {
  leftReadOnly = false; channels.clear(); created = 0; attempts = 0; failure = null; pushed.length = 0; youthReadFails = false; noYouthColumn = false; clearYouthCache();
  const a = (o: Row): Row => ({ name: o.id, role: 'runner', extra_roles: null, is_super_user: false, is_academy: false, academy_coach_id: null, ...o });
  athletes = [
    a({ id: 'boss', role: 'admin' }), a({ id: 'head', extra_roles: ['academy_manager'] }),
    a({ id: 'dana', role: 'academy_coach' }), a({ id: 'guy', role: 'academy_coach' }),
    a({ id: 'noa', is_academy: true, academy_coach_id: 'dana' }), a({ id: 'tal', is_academy: true }),
    a({ id: 'club' }), a({ id: 'teen', is_academy: true, academy_coach_id: 'dana', is_youth: true }),
  ];
});

describe('the first message of a conversation nobody opened', () => {
  it('opens it and lands once; the coach is told', async () => {
    as('noa');
    const res = await send('noa', 'היי');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 'm1' });
    expect(created).toBe(1);
    expect(room('noa')?.messages).toMatchObject([{ text: 'היי', user_id: 'noa' }]);
    expect(pushed).toContain('dana');
  });

  it('seats exactly who the ask button seats', async () => {
    as('noa');
    await send('noa', 'היי');
    const byMessage = members('noa');
    channels.clear();
    await OPEN(new Request('http://x/api/academy/threads', { method: 'POST', body: JSON.stringify({ athleteId: 'noa' }) }));
    expect(byMessage).toEqual(members('noa'));
    expect(byMessage).toEqual(['boss', 'dana', 'head', 'noa']);
  });

  it('two at once: one conversation, both messages', async () => {
    as('noa');
    const all = await Promise.all([send('noa', 'א'), send('noa', 'ב')]);
    expect(all.map((r) => r.status)).toEqual([200, 200]);
    expect(created).toBe(1);
    expect(channels.size).toBe(1);
    expect(room('noa')?.messages.map((m) => m.text).sort()).toEqual(['א', 'ב']);
  });

  it('a coach\'s first message to their trainee opens it too', async () => {
    as('dana', 'academy_coach');
    expect((await send('noa', 'ברוכים הבאים')).status).toBe(200);
    expect(members('noa')).toEqual(['boss', 'dana', 'head', 'noa']);
  });

  it('a trainee with no coach reaches the academy\'s managers, as the ask button does', async () => {
    as('tal');
    expect((await send('tal', 'היי')).status).toBe(200);
    expect(members('tal')).toEqual(['boss', 'head', 'tal']);
    expect(pushed).toEqual(['head']);
  });
});

describe('who may not', () => {
  it('another trainee and another coach are refused, and nothing is opened', async () => {
    as('tal');
    expect((await send('noa', 'x')).status).toBe(403);
    as('guy', 'academy_coach');
    expect((await send('noa', 'x')).status).toBe(403);
    expect(attempts).toBe(0);
    expect(channels.size).toBe(0);
  });

  it('a club runner outside the academy is told there is no conversation, and none is opened', async () => {
    as('club');
    const res = await send('club', 'x');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'not_academy' });
    expect(channels.size).toBe(0);
    expect(pushed).toEqual([]);
  });
});

describe('a youth in the academy', () => {
  const refused = async (res: Response) => {
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'thread_not_open' });
    expect(channels.size).toBe(0);
    expect(attempts).toBe(1);
    expect(pushed).toEqual([]);
  };

  it('a message never opens the conversation, from either side', async () => {
    as('teen');
    await refused(await send('teen', 'היי'));
    attempts = 0; as('dana', 'academy_coach');
    await refused(await send('teen', 'היי'));
  });

  it('one that is already open is written to as before', async () => {
    channels.set(academyChannelId('teen'), { members: new Set(['teen', 'dana']), messages: [] });
    as('teen');
    expect((await send('teen', 'היי')).status).toBe(200);
    expect(members('teen')).toEqual(['dana', 'teen']);
  });

  it('when it is not known who is a youth, nothing is opened', async () => {
    youthReadFails = true; as('noa');
    await refused(await send('noa', 'היי'));
  });

  it('a list already in memory is not trusted: marked a youth since, or the reads fail since', async () => {
    expect((await youthAthleteIds(supabase as never)).ids.has('noa')).toBe(false);
    athletes = athletes.map((r) => (r.id === 'noa' ? { ...r, is_youth: true } : r));
    as('noa');
    await refused(await send('noa', 'היי'));
    attempts = 0; youthReadFails = true; as('tal');
    await refused(await send('tal', 'היי'));
  });

  it('a database without the youth column has no youth', async () => {
    noYouthColumn = true; as('noa');
    expect((await send('noa', 'היי')).status).toBe(200);
  });
});

describe('what does not change', () => {
  it('an open conversation is only written to: no second one, its members as they were', async () => {
    channels.set(academyChannelId('noa'), { members: new Set(['noa', 'dana']), messages: [] });
    as('noa');
    expect((await send('noa', 'היי')).status).toBe(200);
    expect(created).toBe(0);
    expect(attempts).toBe(1);
    expect(members('noa')).toEqual(['dana', 'noa']);
  });

  it('any other failure is never sent again: the message may have landed', async () => {
    for (const err of [new Error('timeout of 3000ms exceeded'), Object.assign(new Error('StreamChat error code 9: rate limited'), { code: 9 })]) {
      attempts = 0; failure = err; as('noa');
      expect((await send('noa', 'היי')).status).toBe(500);
      expect(attempts).toBe(1);
      expect(created).toBe(0);
    }
  });

  it('knows a missing conversation by its code or its words', () => {
    expect(isMissingThread(gone())).toBe(true);
    expect(isMissingThread(new Error("channel with cid messaging:a doesn't exist"))).toBe(true);
    expect(isMissingThread(new Error('socket hang up'))).toBe(false);
    expect(isMissingThread(null)).toBe(false);
  });
});

describe('somebody who left the academy', () => {
  const read = async () => { const r = await GET(new Request('http://x/api/academy/threads/messages?athleteId=club')); return { status: r.status, body: await r.json() }; };
  beforeEach(() => { channels.set(academyChannelId('club'), { members: new Set(['club', 'head']), messages: [{ id: 'old', text: 'שלום', user: { id: 'dana' }, created_at: '2026-11-01T08:00:00Z' }] }); });

  it('switch off: writes as before, and the answer has nothing new', async () => {
    as('club');
    expect((await send('club', 'היי')).status).toBe(200);
    expect((await read()).body).not.toHaveProperty('canWrite');
  });

  it('switch on: reads all of it and cannot write; nobody is told', async () => {
    leftReadOnly = true; as('club');
    const res = await send('club', 'היי');
    expect([res.status, (await res.json()).code, attempts, pushed.length]).toEqual([403, 'left_academy', 0, 0]);
    const r = await read();
    expect([r.status, r.body.canWrite, r.body.messages.length]).toEqual([200, false, 1]);
  });

  it.each([['an under-21', false], ['not known who is under 21', true]])('switch on, %s: writes in the open conversation, as before', async (_n, fails) => {
    leftReadOnly = true; as('club'); youthReadFails = fails;
    if (!fails) athletes.find((a) => a.id === 'club')!.is_youth = true;
    expect((await send('club', 'היי')).status).toBe(200);
    expect((await read()).body).not.toHaveProperty('canWrite');
  });

  it('switch on: whoever is in the academy writes, and a manager may still answer', async () => {
    leftReadOnly = true; as('noa');
    expect((await send('noa', 'היי')).status).toBe(200);
    as('head'); Object.assign(caller, { roles: ['academy_manager'] });
    expect((await send('club', 'תשובה')).status).toBe(200);
    expect((await read()).body).not.toHaveProperty('canWrite');
  });
});
