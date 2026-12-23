// A removed member and the chat: every token they hold stops working, they leave the club and pack
// rooms, and a Stream outage is finished later or told, never lost. Restored = chat works again.
// The routes, the rosters and the note are real, on an in-memory DB; Stream is a model of its rules
// (a revoked user's token needs an `iat` after the revoke). FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const PAL = '22222222-2222-4222-8222-222222222222';
const BOSS = '33333333-3333-4333-8333-333333333333';
const G = '44444444-4444-4444-8444-444444444444';
const G2 = '55555555-5555-4555-8555-555555555555';
const COLS = ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'avatar_url',
  'is_super_user', 'is_academy', 'last_seen_at', 'removed_at', 'onboarding_status'];

let db = createMemoryDb({ schema: {} });
let caller: Record<string, unknown>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/auth/require-admin', () => ({ isAdminCaller: () => true, requireAdminCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: caller }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => ({ on: false, allow: [] }), clearMaintenanceCache: () => {} }));
vi.mock('@/lib/admin/delete-guard', async (orig) => ({ ...(await orig<object>()), athleteDeleteBlock: async () => ({}), coachDeleteBlock: async () => ({}) }));
vi.mock('@/lib/admin/logins', () => ({ ownLogins: async () => ({ emails: [] }), removeOwnLogins: async () => null }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => undefined }));

/** Stream's own rules, as far as removal depends on them. */
const stream = {
  users: new Set<string>(), revoked: new Map<string, number>(), rooms: new Map<string, Set<string>>(), calls: [] as string[], written: [] as string[], on: {} as Record<string, () => unknown>, mode: 'ok' as 'ok' | 'down' | 'hang',
  /** `on[name]` runs once, in the middle of that call. */
  async gate(name: string) { this.calls.push(name); const f = this.on[name]; delete this.on[name]; await f?.(); return this.mode === 'ok' ? Promise.resolve() : this.mode === 'down' ? Promise.reject(new Error('stream down')) : new Promise<void>(() => undefined); },
  accepts(token: string) {
    const { user_id: id, iat } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { user_id: string; iat?: number };
    const before = stream.revoked.get(id);
    return before === undefined || (iat !== undefined && iat * 1000 >= before);
  },
};
const room = (id: string) => ({
  id,
  create: async () => { await stream.gate('create'); if (!stream.rooms.has(id)) stream.rooms.set(id, new Set()); },
  addMembers: async (ids: string[]) => { await stream.gate('add'); if (ids.some((m) => !stream.users.has(m) && m !== 'aicoach')) throw new Error('members: user unknown'); for (const m of ids) stream.rooms.get(id)!.add(m); },
  removeMembers: async (ids: string[]) => { await stream.gate('remove'); for (const m of ids) stream.rooms.get(id)!.delete(m); },
  queryMembers: async () => ({ members: [...stream.rooms.get(id)!].map((user_id) => ({ user_id })) }),
});
vi.mock('stream-chat', async (orig) => {
  const { StreamChat } = await orig<typeof import('stream-chat')>();
  const real = new StreamChat('key', 'secret'); // only its token signing
  return { StreamChat: { getInstance: () => ({
    createToken: real.createToken.bind(real),
    // The worst reading of "an upsert replaces the user's data": the revoke time goes with it.
    upsertUser: async (u: { id: string }) => { await stream.gate('upsert'); stream.users.add(u.id); stream.revoked.delete(u.id); stream.written.push(u.id); },
    upsertUsers: async (us: Array<{ id: string }>) => { await stream.gate('upsert'); for (const u of us) { stream.users.add(u.id); stream.revoked.delete(u.id); stream.written.push(u.id); } },
    partialUpdateUsers: async (us: Array<{ id: string }>) => {
      await stream.gate('update');
      for (const u of us) { if (!stream.users.has(u.id)) throw Object.assign(new Error('user does not exist'), { code: 16, response: { status: 404 } }); stream.written.push(u.id); }
    },
    queryUsers: async (f: { id: string | { $in: string[] } }, _s?: unknown, o?: { limit?: number }) => {
      await stream.gate('users');
      if ((o?.limit ?? 30) > 30 || (typeof f.id !== 'string' && f.id.$in.length > 30)) throw new Error('limit refused');
      return { users: (typeof f.id === 'string' ? [f.id] : f.id.$in).filter((id) => stream.users.has(id)).map((id) => ({ id })) };
    },
    revokeUserToken: async (id: string) => { await stream.gate('revoke'); stream.revoked.set(id, Date.now()); },
    queryChannels: async (f: { id: { $in: string[] }; members: { $in: string[] } }) => {
      await stream.gate('channels');
      return f.id.$in.filter((id) => stream.rooms.get(id)?.has(f.members.$in[0])).map(room);
    },
    channel: (_t: string, id: string) => room(id),
  }) } };
});

const { cutChat, retryChatCuts, CHAT_CUT_PREFIX } = await import('@/lib/stream/removal');
const row = (id = ME) => db.tables.athletes.find((a) => a.id === id);
const notes = () => db.tables.app_settings.filter((r) => r.key.startsWith(CHAT_CUT_PREFIX));
const inRooms = (id = ME) => [...stream.rooms].filter(([, m]) => m.has(id)).map(([k]) => k).sort();
const as = (id: string) => { caller = { athleteId: id, email: row(id)!.email, name: row(id)!.name, role: 'runner', isStaff: false, isSuperUser: false }; };
const admin = () => { caller = { athleteId: BOSS, email: 'boss@example.test', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true }; };
const req = (method: string, body?: unknown, q = '') => new Request(`https://www.madregot.app/x${q}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }) as never;
const mint = async () => {
  as(ME);
  const { POST } = await import('@/app/api/run-chat/token/route');
  const r = await POST(req('POST'));
  admin();
  return { status: r.status, token: ((await r.json()) as { token: string }).token };
};
const openChat = async () => {
  as(ME);
  const { POST } = await import('@/app/api/group-chat/route');
  const r = await POST(req('POST', { groupId: G }));
  admin();
  return r.status;
};
const queue = async (action: 'remove' | 'restore') => (await (await import('@/app/api/admin/entry-queue/remove/route')).POST(req('POST', { athleteId: ME, action }))).json();
const people = async (mode: 'soft' | 'full') => (await (await import('@/app/api/admin/people/delete/route')).POST(req('POST', { athleteId: ME, mode, confirmName: 'Dana' }))).json();
const status = async (s: string) => (await (await import('@/app/api/athletes/route')).PUT(req('PUT', { id: ME, status: s }))).json();
const DOORS: Array<[string, () => Promise<{ chat?: string }>]> = [
  ['entry queue', () => queue('remove')],
  ['people, soft', () => people('soft')],
  ['people, full', () => people('full')],
  ['athlete status', () => status('removed')],
  ['athletes DELETE', async () => (await (await import('@/app/api/athletes/route')).DELETE(req('DELETE', undefined, `?id=${ME}`))).json()],
  ['users DELETE', async () => (await (await import('@/app/api/admin/users/route')).DELETE(req('DELETE', undefined, `?id=${ME}`))).json()],
];

beforeEach(async () => {
  vi.useRealTimers();
  vi.stubEnv('STREAM_API_KEY', 'key'); vi.stubEnv('STREAM_API_SECRET', 'secret');
  db = createMemoryDb({
    schema: {
      athletes: COLS, groups: ['id', 'name'], pack_leaders: ['pack_id', 'athlete_id'], app_settings: ['key', 'value', 'updated_at'], coaches: ['id', 'email', 'name', 'role'],
      group_chat_mutes: ['athlete_id', 'group_id', 'muted', 'muted_until', 'left_at', 'updated_at'], push_subscriptions: ['id', 'athlete_id'],
      athlete_activities: ['id', 'athlete_id'], workout_deliveries: ['id', 'athlete_id'],
    },
  });
  const base = { coach_id: COACH_ID, role: 'runner', extra_roles: [], status: 'active', approved: true, is_super_user: false, garmin_auth: null, strava_auth: null, avatar_url: null };
  db.tables.athletes.push(
    { ...base, id: ME, name: 'Dana', email: 'dana@example.test', group_id: G, garmin_auth: 'g', strava_auth: 's', strava_athlete_id: 777 },
    { ...base, id: PAL, name: 'Pal', email: 'pal@example.test', group_id: G },
    { ...base, id: BOSS, name: 'Boss', email: 'boss@example.test', role: 'admin', group_id: null },
  );
  db.tables.groups.push({ id: G, name: 'A' }, { id: G2, name: 'B' });
  db.tables.pack_leaders.push({ pack_id: G2, athlete_id: ME });
  Object.assign(stream, { users: new Set([ME, PAL, BOSS]), revoked: new Map(), calls: [], written: [], on: {}, mode: 'ok' });
  stream.rooms = new Map([
    [`academy-pack-${G}`, new Set([ME, PAL, BOSS])], [`academy-pack-${G2}`, new Set([ME, BOSS])], ['run-1', new Set([ME])],
  ]);
  (await import('@/app/api/group-chat/route')).__resetGroupChatSyncMemo();
  admin();
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('removal', () => {
  it.each(DOORS)('%s: the token they hold is dead, they are out of the club and pack rooms', async (_n, remove) => {
    const { token } = await mint();
    expect(stream.accepts(token)).toBe(true);
    expect(await remove()).toMatchObject({ chat: 'done' });
    expect(row()?.status ?? 'gone').toMatch(/removed|gone/);
    expect(stream.accepts(token)).toBe(false);
    expect(inRooms()).toEqual(['run-1']); // not a club room, and no way in without a token
    expect(inRooms(PAL)).toHaveLength(1);
    expect(stream.users.has(ME)).toBe(true);
    expect(notes()).toEqual([]);
  });

  it.each(DOORS)('%s: Stream down: removed all the same, and the tick finishes it', async (_n, remove) => {
    const { token } = await mint();
    stream.mode = 'down';
    expect(await remove()).toMatchObject({ chat: 'retrying' });
    expect(row()?.status ?? 'gone').toMatch(/removed|gone/);
    expect(notes()).toHaveLength(1);
    expect(await retryChatCuts(db.client)).toMatchObject({ done: 0, failed: [expect.stringContaining('stream down')] });
    expect(notes()).toHaveLength(1);
    stream.mode = 'ok';
    expect(await retryChatCuts(db.client)).toEqual({ done: 1, failed: [] });
    expect(stream.accepts(token)).toBe(false);
    expect(inRooms()).toEqual(['run-1']);
    expect(notes()).toEqual([]);
  });

  it('every staff answer has a line for both unfinished outcomes, in both languages', async () => {
    const { chatCutLine } = await import('@/lib/stream/chat-cut-line');
    for (const how of ['removed', 'deleted'] as const) {
      expect([chatCutLine('done', how), chatCutLine('off', how), chatCutLine(undefined, how)]).toEqual([null, null, null]);
      for (const chat of ['retrying', 'failed']) {
        for (const lang of ['he', 'en']) {
          const m = (await import(`../../messages/${lang}.json`)).default as { entryQueue: Record<string, string> };
          expect(m.entryQueue[chatCutLine(chat, how)!]).toBeTruthy();
        }
      }
    }
    const { readFileSync } = await import('node:fs');
    for (const f of ['app/(app)/dashboard/athletes/page.tsx', 'app/(app)/dashboard/settings/page.tsx', 'app/(app)/dashboard/people/page.tsx', 'app/(app)/dashboard/entry-queue/page.tsx', 'components/AcademyRegistrations.tsx']) {
      expect(readFileSync(`src/${f}`, 'utf8'), f).toMatch(/chatCutLine\(/);
    }
  });

  it('own account deletion goes through the same step', async () => {
    const { softRemove } = await import('@/lib/admin/purge-athlete');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/lib/account/self-delete.ts', 'utf8')).toContain('await softRemove(db, row.id)');
    expect(await softRemove(db.client, ME)).toEqual({ ok: true, chat: 'done' });
    expect(inRooms()).toEqual(['run-1']);
  });

  it('Stream hangs: the removal answers within 6 s', async () => {
    stream.mode = 'hang';
    vi.useFakeTimers();
    const r = cutChat(db.client, ME);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await Promise.race([r, Promise.resolve('still waiting')])).toBe('retrying');
  });

  it('neither Stream nor the note works: said so', async () => {
    stream.mode = 'down';
    const from = db.client.from;
    db.client.from = (t: string) => (t === 'app_settings' ? { upsert: async () => ({ error: { message: 'down' } }) } : from(t));
    expect(await queue('remove')).toMatchObject({ ok: true, chat: 'failed' });
    expect(row()!.status).toBe('removed');
  });

  it('never opened a chat, or no Stream keys: nothing to cut', async () => {
    stream.users.delete(ME); row()!.status = 'removed';
    expect(await cutChat(db.client, ME)).toBe('done');
    expect(stream.calls).toEqual(['users']);
    vi.stubEnv('STREAM_API_SECRET', '');
    expect(await cutChat(db.client, ME)).toBe('off');
    expect(notes()).toEqual([]);
  });

  it('the watch and Strava credentials go too; the Strava id stays for the restore', async () => {
    await queue('remove');
    expect(row()).toMatchObject({ garmin_auth: null, strava_auth: null, strava_athlete_id: 777, group_id: G });
    Object.assign(row()!, { status: 'active', garmin_auth: 'g', strava_auth: 's' });
    await status('removed');
    expect(row()).toMatchObject({ garmin_auth: null, strava_auth: null, strava_athlete_id: 777 });
  });

  it('a session still cached from before gets no new token', async () => {
    await queue('remove');
    expect((await mint()).status).toBe(403);
  });

  it('nobody puts them back: not the next open by somebody else, not as a pack leader, not as staff', async () => {
    await queue('remove');
    const { syncGroupChats } = await import('@/lib/group-chat/server');
    await syncGroupChats(db.client, [G, G2]);
    expect(inRooms()).toEqual(['run-1']);
    Object.assign(row(BOSS)!, { status: 'removed' });
    await syncGroupChats(db.client, [G, G2]);
    expect(inRooms(BOSS)).toEqual([]);
    expect(inRooms(PAL)).toHaveLength(1);
  });
});

describe('the token route', () => {
  it('a failed read is a retryable 503, no token; the next try works', async () => {
    const from = db.client.from;
    const q: object = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok({ data: null, error: { code: '57014' } }) : () => q) });
    db.client.from = () => q;
    as(ME);
    const { POST } = await import('@/app/api/run-chat/token/route');
    const r = await POST(req('POST'));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: 'auth_unavailable' });
    expect(stream.calls).toEqual([]);
    db.client.from = from;
    expect((await mint()).status).toBe(200);
  });

  it('a deleted row gets none', async () => {
    as(ME);
    db.tables.athletes = db.tables.athletes.filter((a) => a.id !== ME);
    const { POST } = await import('@/app/api/run-chat/token/route');
    expect((await POST(req('POST'))).status).toBe(403);
  });

  it('removed while Stream is slow: the token that comes out is already dead', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    stream.on.update = async () => {
      vi.setSystemTime(Date.now() + 5_000);
      const was = caller; admin(); await queue('remove'); caller = was;
      vi.setSystemTime(Date.now() + 20_000);
    };
    const { token } = await mint();
    expect(row()!.status).toBe('removed');
    expect(stream.accepts(token)).toBe(false);
  });
});

describe('writing people to Stream', () => {
  const open = async () => {
    const s = await import('@/lib/stream/server');
    const { ensureAcademyThread } = await import('@/lib/academy/thread-server');
    const client = s.getStreamServerClient();
    return { s, client, thread: () => ensureAcademyThread(client, db.client, ME, BOSS) };
  };

  it('a removed member is never written, nor put back in a thread staff open; the thread still opens', async () => {
    await queue('remove');
    const { s, client, thread } = await open();
    stream.users.delete(ME); // unknown to Stream: would fail the whole addMembers
    const { members } = await thread();
    expect(members).toEqual([BOSS]);
    expect([...stream.rooms].find(([k]) => k.includes(ME))![1]).toEqual(new Set([BOSS]));
    expect([...(await s.upsertStreamUsersFromAthletes(client, db.client, [ME, PAL]))]).toEqual([ME]);
    expect(stream.written).not.toContain(ME);
  });

  it('a removed coach is not written and is no coach', async () => {
    db.tables.coaches.push({ id: COACH_ID, email: 'dana@example.test', name: 'Dana' });
    const { s, client } = await open();
    expect(await s.resolveCoachStreamUser(client, db.client, PAL)).toMatchObject({ streamId: ME });
    await queue('remove'); stream.written.length = 0;
    expect(await s.resolveCoachStreamUser(client, db.client, PAL)).toBeNull();
    expect(stream.written).toEqual([]);
  });

  it('restored and written again by every open: the old token stays dead', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const old = (await mint()).token;
    await queue('remove');
    vi.setSystemTime(Date.now() + 60_000);
    await queue('restore');
    await mint(); await openChat(); await (await open()).thread();
    expect(stream.written).toContain(ME);
    expect(stream.accepts(old)).toBe(false);
  });

  it('new to Stream: created, more than one page', async () => {
    const { s, client } = await open();
    const ids = Array.from({ length: 150 }, (_, i) => `new-${i}`);
    await s.saveStreamUsers(client, ids.map((id) => ({ id, name: id })));
    expect(ids.every((id) => stream.users.has(id))).toBe(true);
    expect(stream.calls.filter((c) => c === 'users')).toHaveLength(5);
    expect(stream.calls).not.toContain('update');
  });

  describe('Stream refuses to say who it knows', () => {
    const refuse = () => { stream.on.users = () => { throw new Error('query refused'); }; };

    it('a known member gets a working token, and a restored one keeps the old token dead', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      const old = (await mint()).token;
      await queue('remove');
      vi.setSystemTime(Date.now() + 60_000);
      await queue('restore');
      refuse();
      const { status: s, token } = await mint();
      expect(s).toBe(200);
      expect(stream.accepts(token)).toBe(true);
      expect(stream.accepts(old)).toBe(false);
    });

    it('somebody new is created', async () => {
      stream.users.delete(ME);
      refuse();
      expect((await mint()).status).toBe(200);
      expect(stream.users.has(ME)).toBe(true);
    });

    it('the write fails for another reason: no blind upsert, and the token is still given', async () => {
      refuse();
      stream.on.update = () => { throw Object.assign(new Error('slow down'), { response: { status: 429 } }); };
      expect((await mint()).status).toBe(200);
      expect(stream.written).toEqual(['aicoach']);
    });
  });
});

describe('restored', () => {
  it.each([['entry queue', () => queue('restore')], ['athlete status', () => status('active')]])('%s: a new token works, the old one does not, and they are back in their rooms at once', async (_n, restore) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    expect(await openChat()).toBe(200); // the sync memo now knows this room with them in it
    const old = (await mint()).token;
    await queue('remove');
    vi.setSystemTime(Date.now() + 60_000);
    await restore();
    const { status: s, token } = await mint();
    expect(s).toBe(200);
    expect(stream.accepts(token)).toBe(true);
    expect(stream.accepts(old)).toBe(false);
    expect(await openChat()).toBe(200);
    expect(inRooms()).toEqual([`academy-pack-${G}`, `academy-pack-${G2}`, 'run-1']);
  });

  it('not into a chat they had left themselves', async () => {
    db.tables.group_chat_mutes.push({ athlete_id: ME, group_id: G2, muted: false, muted_until: null, left_at: '2026-12-01T00:00:00Z' });
    await queue('remove'); await queue('restore');
    expect(inRooms()).toEqual([`academy-pack-${G}`, 'run-1']);
  });

  it.each([['the retry', true], ['the removal itself', false]])('while %s is cutting: back in the rooms at once', async (_n, retry) => {
    if (retry) { stream.mode = 'down'; await queue('remove'); stream.mode = 'ok'; }
    stream.on[retry ? 'revoke' : 'remove'] = async () => { row()!.status = 'active'; }; // the restore's own rejoin came too early to help
    if (retry) expect(await retryChatCuts(db.client)).toEqual({ done: 1, failed: [] });
    else await queue('remove');
    expect(row()!.status).toBe('active');
    expect(inRooms()).toHaveLength(3);
    expect(notes()).toEqual([]);
  });

  it('while the retry is cutting, and the way back fails: the note stays and the next tick finishes', async () => {
    stream.mode = 'down'; await queue('remove'); stream.mode = 'ok';
    stream.on.revoke = () => { row()!.status = 'active'; };
    stream.on.add = () => { throw new Error('stream down'); };
    expect((await retryChatCuts(db.client)).failed).toHaveLength(1);
    expect(notes()).toHaveLength(1);
    expect(await retryChatCuts(db.client)).toEqual({ done: 0, failed: [] });
    expect(inRooms()).toHaveLength(3);
    expect(notes()).toEqual([]);
  });

  it('before the retry ran: the retry cuts nothing', async () => {
    stream.mode = 'down';
    await queue('remove');
    await queue('restore'); // Stream still down: the restore works too
    expect(row()!.status).toBe('active');
    stream.mode = 'ok';
    expect(await retryChatCuts(db.client)).toEqual({ done: 0, failed: [] });
    expect(notes()).toEqual([]);
    expect(stream.revoked.size).toBe(0);
    expect(inRooms()).toHaveLength(3);
  });
});
