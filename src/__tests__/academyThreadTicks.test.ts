import { beforeEach, describe, expect, it, vi } from 'vitest';

/** lib/academy/thread-ticks.ts through the real routes: each side learns up to when the other one read. Synthetic data only. */

type Row = Record<string, unknown> & { id: string };
const T = 't1', C = 'c1', C2 = 'c2', M = 'm1';
const JOINED = '2026-12-01T08:00:00.000Z', EARLY = '2026-12-20T08:00:00.000Z', LATE = '2026-12-21T08:00:00.000Z';
const s = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown> & { id: string }>,
  on: true as boolean | null,
  asked: [] as unknown[][],
  coaches: [] as string[],
  coachesFail: false,
  peopleFail: false,
  caller: {} as Record<string, unknown>,
  read: {} as Record<string, { last_read: Date }>,
  members: {} as Record<string, { created_at: string }>,
  marked: [] as string[],
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      let ids: string[] | null = null;
      const answer = () => (ids && s.peopleFail ? { data: null, error: { message: 'down' } } : { data: s.rows.filter((r) => !ids || ids.includes(r.id)), error: null });
      const q = {
        select: () => q,
        eq: (c: string, v: string) => { if (c === 'id') ids = [v]; return q; },
        in: (_c: string, v: string[]) => { ids = v; return Promise.resolve(answer()); },
        maybeSingle: async () => ({ data: s.rows.find((r) => ids?.includes(r.id)) ?? null, error: null }),
        then: (r: (v: unknown) => unknown) => Promise.resolve(answer()).then(r),
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: s.caller }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (...a: unknown[]) => { s.asked.push(a.slice(0, 2)); return s.on === true; }, featureKnown: async () => s.on }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => false }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => undefined }));
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/trainee-coaches')>()),
  coachIdsOf: async (_d: unknown, _i: string, legacy?: string | null) => { if (s.coachesFail && legacy === undefined) throw new Error('down'); return s.coaches; },
  coachIdsByTrainee: async () => new Map([[T, s.coaches]]),
}));
vi.mock('@/lib/stream/server', () => {
  const channel = () => ({
    id: `academy-${T}`, countUnread: () => 0, addMembers: async () => ({}),
    markRead: async ({ user_id }: { user_id: string }) => { s.marked.push(user_id); },
    state: { messages: [{ id: 'x', text: 'hi', created_at: EARLY, user: { id: C, name: 'C' } }], read: s.read, members: s.members },
  });
  return { CHANNEL_TYPE: 'messaging', upsertStreamUsersFromAthletes: async () => {}, getStreamServerClient: () => ({ queryChannels: async () => [channel()], channel }) };
});

const { GET } = await import('@/app/api/academy/threads/messages/route');
const { GET: INBOX } = await import('@/app/api/academy/threads/inbox/route');
const { POST: READ } = await import('@/app/api/academy/threads/read/route');

const adult = (id: string, more: Record<string, unknown> = {}): Row =>
  ({ id, name: id, role: 'runner', birth_date: '1980-01-01', is_youth: false, is_academy: id === T, academy_coach_id: id === T ? C : null, notification_prefs: null, ...more });
const change = (id: string, more: Record<string, unknown>) => { s.rows = s.rows.map((r) => (r.id === id ? { ...r, ...more } : r)); };
const as = (athleteId: string, more: Record<string, unknown> = {}) => {
  const manager = athleteId === M;
  s.caller = { athleteId, role: manager ? 'admin' : 'runner', roles: manager ? ['admin'] : ['runner'], isStaff: athleteId !== T, isSuperUser: false, email: `${athleteId}@example.test`, ...more };
};
const thread = async () => (await GET(new Request(`http://x/?athleteId=${T}`))).json() as Promise<Record<string, unknown>>;
const row = async () => ((await (await INBOX(new Request('http://x/?join=0'))).json()) as { rows: Array<{ seenByTrainee: boolean }> }).rows[0].seenByTrainee;
const OFF = { notification_prefs: { readReceipts: false } };

beforeEach(() => {
  s.rows = [T, C, C2, M].map((id) => adult(id));
  s.on = true; s.asked = []; s.coaches = [C]; s.coachesFail = s.peopleFail = false; s.marked = [];
  s.read = { [T]: { last_read: new Date(LATE) }, [C]: { last_read: new Date(EARLY) }, [M]: { last_read: new Date(LATE) } };
  s.members = Object.fromEntries([T, C, C2, M].map((id) => [id, { created_at: JOINED }]));
});

describe('GET threads/messages: otherReadUpTo', () => {
  it('each side gets the other side\'s time; asked by the viewer\'s own switch', async () => {
    as(T); expect((await thread()).otherReadUpTo).toBe(EARLY);
    as(C); expect((await thread()).otherReadUpTo).toBe(LATE);
    expect(s.asked).toEqual(expect.arrayContaining([['native_chat_bubbles', T], ['native_chat_bubbles', C]]));
  });

  it('switch off: the answer is the one it always was', async () => {
    s.on = false;
    for (const id of [T, C, M]) { as(id); expect(await thread()).not.toHaveProperty('otherReadUpTo'); }
  });

  it('staff reading along are told nothing, and their reading is not "read"', async () => {
    as(M); expect(await thread()).not.toHaveProperty('otherReadUpTo');
    delete s.read[C];
    as(T); expect((await thread()).otherReadUpTo).toBeNull();
  });

  it('a manager who is also their coach is a side', async () => {
    s.coaches = [M];
    as(M); expect((await thread()).otherReadUpTo).toBe(LATE);
    as(T); expect((await thread()).otherReadUpTo).toBe(LATE);
  });

  it('several coaches: until the earliest of them, and not before all of them read', async () => {
    s.coaches = [C, C2];
    as(T); expect((await thread()).otherReadUpTo).toBeNull();
    s.read[C2] = { last_read: new Date(LATE) };
    expect((await thread()).otherReadUpTo).toBe(EARLY);
  });

  it('being added to the conversation is not reading it', async () => {
    s.members[C] = { created_at: EARLY };
    as(T); expect((await thread()).otherReadUpTo).toBeNull();
    delete s.members[C];
    expect((await thread()).otherReadUpTo).toBeNull();
  });

  it.each([T, C])('%s turned it off: neither shows nor sees', async (id) => {
    change(id, OFF);
    for (const who of [T, C]) { as(who); expect(await thread()).not.toHaveProperty('otherReadUpTo'); }
  });

  it('nothing for somebody who is or may be under 21, with no coach, with more than 8, or while viewing as', async () => {
    as(T);
    for (const more of [{ is_youth: true }, { role: 'u21' }, { birth_date: '2010-01-01' }, { birth_date: null }]) {
      s.rows = [T, C].map((id) => adult(id)); change(T, more);
      expect(await thread()).not.toHaveProperty('otherReadUpTo');
    }
    s.rows = [T, C].map((id) => adult(id));
    as(T, { viewingAsBy: 'admin@example.test' }); expect(await thread()).not.toHaveProperty('otherReadUpTo');
    as(T); s.coaches = []; expect(await thread()).not.toHaveProperty('otherReadUpTo');
    s.coaches = Array.from({ length: 8 }, (_, i) => `k${i}`); s.rows.push(...s.coaches.map((id) => adult(id)));
    expect(await thread()).not.toHaveProperty('otherReadUpTo');
  });

  it('a read that failed says nothing, and the messages still come', async () => {
    as(T);
    s.peopleFail = true; let j = await thread();
    expect(j).not.toHaveProperty('otherReadUpTo'); expect(j.messages).toHaveLength(1);
    s.peopleFail = false; s.coachesFail = true; j = await thread();
    expect(j).not.toHaveProperty('otherReadUpTo'); expect(j.messages).toHaveLength(1);
  });
});

describe('the staff list\'s seenByTrainee', () => {
  it('switch off: as before, for every staff viewer, while nobody turned it off', async () => {
    s.on = false;
    for (const id of [C, M]) { as(id, id === C ? { role: 'coach', roles: ['coach'] } : {}); expect(await row()).toBe(true); }
  });

  it('switch off: no mark when the trainee or the viewer turned it off, or when that could not be read', async () => {
    s.on = false;
    for (const id of [C, M]) {
      as(id, id === C ? { role: 'coach', roles: ['coach'] } : {});
      for (const who of [T, id]) { change(who, OFF); expect(await row()).toBe(false); change(who, { notification_prefs: null }); }
      s.peopleFail = true; expect(await row()).toBe(false); s.peopleFail = false;
      expect(await row()).toBe(true);
    }
  });

  it('on: only their own coach, and only while neither turned it off', async () => {
    as(M); expect(await row()).toBe(false);
    as(C, { role: 'coach', roles: ['coach'] }); expect(await row()).toBe(true);
    change(T, OFF); expect(await row()).toBe(false);
    change(T, { notification_prefs: null }); change(C, OFF); expect(await row()).toBe(false);
    change(C, { notification_prefs: null }); s.peopleFail = true; expect(await row()).toBe(false);
  });

  it('on: the same age, size and join rule as otherReadUpTo, so the two agree', async () => {
    const coach = { role: 'coach', roles: ['coach'] };
    as(C, coach);
    const both = async () => [await row(), typeof (await thread()).otherReadUpTo === 'string'];
    expect(await both()).toEqual([true, true]);
    for (const more of [{ is_youth: true }, { role: 'u21' }, { birth_date: '2010-01-01' }, { birth_date: null }]) {
      s.rows = [T, C, C2, M].map((id) => adult(id)); change(T, more);
      expect(await both()).toEqual([false, false]);
    }
    s.rows = [T, C, C2, M].map((id) => adult(id));
    s.coaches = [C, C2]; expect(await both()).toEqual([true, true]);
    change(C2, { birth_date: null }); expect(await both()).toEqual([false, false]);
    s.coaches = [C, ...Array.from({ length: 7 }, (_, i) => `k${i}`)]; s.rows.push(...s.coaches.slice(1).map((id) => adult(id)));
    expect(await both()).toEqual([false, false]);
    s.coaches = [C]; s.members[T] = { created_at: LATE }; expect(await both()).toEqual([false, false]);
  });

  it('off: an age changes nothing', async () => {
    s.on = false; change(T, { is_youth: true });
    as(C, { role: 'coach', roles: ['coach'] }); expect(await row()).toBe(true);
  });

  it('the switch could not be read: no mark, for anybody', async () => {
    s.on = null;
    for (const id of [C, M]) { as(id, id === C ? { role: 'coach', roles: ['coach'] } : {}); expect(await row()).toBe(false); }
  });
});

describe('POST threads/read', () => {
  const post = () => READ(new Request('http://x/', { method: 'POST', body: JSON.stringify({ athleteId: T }) }));
  it('marks nothing while viewing as somebody', async () => {
    as(T, { viewingAsBy: 'admin@example.test' });
    expect((await post()).status).toBe(403);
    expect(s.marked).toEqual([]);
    as(T); expect((await post()).status).toBe(200);
    expect(s.marked).toEqual([T]);
  });
});
