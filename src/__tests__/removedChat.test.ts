// Leaving the club also ends the chat session: tokens revoked, out of every channel, no message
// deleted; a restored person gets in again. All of it behind `removed_member_chat_closes`: the last block is the same club with it off. Real routes and libs on an in-memory DB. Stream is a
// fake in this file: nothing here can reach the real one. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { JWTUserToken } from 'stream-chat';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const COACH = '33333333-3333-4333-8333-333333333333';
const GROUP = 'group-1';

let db = createMemoryDb({ schema: {} });
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => undefined }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

/** Stream, as documented: a revoke time on the user refuses every older token, and one with no `iat`. */
let revokedAt: Record<string, number>;
let channels: Record<string, Set<string>>;
let calls: string[];
let fail: Record<string, unknown>;
let configured: boolean;
const step = async (name: string) => { calls.push(name); if (fail[name] === 'hang') await new Promise(() => {}); if (fail[name]) throw fail[name]; };
const stream = {
  revokeUserToken: async (id: string, before?: Date) => { await step('revoke'); revokedAt[id] = (before ?? new Date()).getTime() / 1000; },
  // Oldest first, as asked. `created_at` is the order they were made in, two to a second.
  queryChannels: async (f: { members: { $in: string[] }; created_at?: { $gte: string } }, _s: unknown, o: { limit: number }) => {
    await step('query');
    return Object.keys(channels).map((id, i) => ({ id, data: { created_at: new Date(1e12 + Math.floor(i / 2) * 1000).toISOString() } }))
      .filter((c) => channels[c.id].has(f.members.$in[0]) && (!f.created_at || c.data.created_at >= f.created_at.$gte)).slice(0, o.limit);
  },
  channel: (_t: string, id: string) => ({
    create: async () => { channels[id] ??= new Set(); },
    addMembers: async (ids: string[]) => { for (const m of ids) (channels[id] ??= new Set()).add(m); },
    removeMembers: async (ids: string[]) => { await step('remove'); for (const m of ids) channels[id].delete(m); },
    queryMembers: async () => ({ members: [...channels[id]].map((user_id) => ({ user_id })) }),
  }),
  upsertUser: async (u: { id: string }) => { calls.push(`upsert ${u.id}`); },
  upsertUsers: async (users: Array<{ id: string }>) => { calls.push(`upsert ${users.map((u) => u.id).join()}`); },
  createToken: (id: string, exp?: number, iat?: number) => JWTUserToken('secret', id, { ...(exp ? { exp } : {}), ...(iat ? { iat } : {}) }),
};
vi.mock('@/lib/stream/server', async (orig) => ({
  ...(await orig<object>()),
  getStreamServerClient: () => { if (!configured) throw new Error('not configured'); return stream; },
}));
const accepts = (id: string, token: string) => {
  const { iat } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { iat?: number };
  return revokedAt[id] === undefined || (iat !== undefined && iat >= revokedAt[id]);
};

const staff = { email: 'coach@example.test', athleteId: COACH, isSuperUser: true, canApprove: true, isStaff: true, role: 'admin', roles: ['admin'], isCoreRunner: false };
const self = { email: 'dana@example.test', athleteEmail: null, athleteId: ME, name: 'Dana', isSuperUser: false, canApprove: false, isStaff: false, role: 'runner' };
let caller: object;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: caller }), requireAthlete: async () => ({ ok: true, user: caller }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ allow: [] }) }));
vi.mock('@/lib/academy/release-trainees', async (orig) => ({ ...(await orig<object>()), releaseBeforeLeaving: async () => null }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => undefined }));

const COLS = ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'removed_at', 'avatar_url', 'is_super_user', 'is_academy', 'academy_coach_id', 'garmin_auth', 'strava_auth',
  'created_at', 'invite_token', 'onboarding_status', 'last_seen_at', 'default_hidden_fields', 'birth_date'];
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
const inside = () => Object.keys(channels).filter((c) => channels[c].has(ME));

const turn = (enabled: boolean) => { db.tables.feature_enablements.splice(0, 9, { feature: 'removed_member_chat_closes', scope_type: 'club', scope_id: '*', enabled }); };

beforeEach(() => {
  db = createMemoryDb({ schema: {
    athletes: COLS, push_subscriptions: ['athlete_id'], app_settings: ['key', 'value', 'updated_at'], groups: ['id', 'name', 'coach_id'], pack_leaders: ['pack_id', 'athlete_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], coaches: ['id', 'email', 'name'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_name', 'distance', 'laps'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
    run_chats: ['id', 'activity_id', 'athlete_id', 'coach_id', 'stream_channel_id', 'planned_text', 'planned_workout'],
  } });
  turn(true);
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID });
  const row = { birth_date: '1990-01-01', coach_id: COACH_ID, extra_roles: [], group_id: null, status: 'active', approved: true, removed_at: null, avatar_url: null, is_super_user: false, is_academy: false, academy_coach_id: null };
  db.tables.athletes.push({ ...row, id: ME, name: 'Dana', email: 'dana@example.test', role: 'runner', group_id: GROUP }, { ...row, id: COACH, name: 'Coach', email: 'coach@example.test', role: 'admin' });
  revokedAt = {}; calls = []; fail = {}; configured = true; caller = staff;
  channels = Object.fromEntries(Array.from({ length: 37 }, (_, i) => [`run-${i}`, new Set([ME, COACH])]));
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(console.error).mockClear();
});

const post = (body: unknown, method = 'POST') => new NextRequest('https://www.madregot.app/x', { method, headers: { 'content-type': 'application/json', authorization: 'Bearer j' }, body: JSON.stringify(body) });
const queue = async (action: 'remove' | 'restore') => (await import('@/app/api/admin/entry-queue/remove/route')).POST(post({ athleteId: ME, action }));
const put = async (status: string) => (await import('@/app/api/athletes/route')).PUT(post({ id: ME, status }, 'PUT'));
const soft = async () => {
  const { softRemove } = await import('@/lib/admin/purge-athlete');
  const r = await softRemove(db.client as never, ME, COACH);
  return new Response(null, { status: r.ok ? 200 : 500 });
};
const token = async () => {
  caller = self;
  const r = await (await import('@/app/api/run-chat/token/route')).POST(post({}));
  caller = staff;
  return { status: r.status, body: await r.json() };
};
const DOORS: Array<[string, () => Promise<Response>]> = [['the queue', () => queue('remove')], ['the athletes screen', () => put('removed')], ['the people screen', soft]];

describe('leaving the club', () => {
  it.each(DOORS)('by %s: tokens refused, out of every channel, everybody else stays', async (_n, go) => {
    const held = (await token()).body.token as string;
    const before = JWTUserToken('secret', ME); // minted before tokens carried `iat`
    expect(accepts(ME, held) && accepts(ME, before)).toBe(true);
    expect((await go()).status).toBe(200);
    expect(me().status).toBe('removed');
    expect(accepts(ME, held) || accepts(ME, before)).toBe(false);
    expect(inside()).toEqual([]);
    expect(Object.values(channels).every((c) => c.has(COACH))).toBe(true);
    expect(calls.indexOf('revoke')).toBeLessThan(calls.indexOf('query'));
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(DOORS)('by %s: Stream down never stops it, and the log says so with the id only', async (_n, go) => {
    fail = { revoke: Object.assign(new Error('secret url'), { code: 9 }), query: Object.assign(new Error('secret url'), { code: 9 }) };
    expect((await go()).status).toBe(200);
    expect(me().status).toBe('removed');
    expect(vi.mocked(console.error).mock.calls).toEqual([['[chat] session of a removed member not fully ended', { athleteId: ME, failed: ['revoke 9', 'channels 9'] }]]);
  });

  it('one step failing does not skip the other', async () => {
    const { endChatSession } = await import('@/lib/stream/end-chat');
    fail = { revoke: new Error('x') };
    expect(await endChatSession(ME, db.client as never)).toBe(false);
    expect(inside()).toEqual([]);
    fail = { remove: Object.assign(new Error('x'), { code: 9 }) };
    channels.a = new Set([ME]);
    expect(await endChatSession(ME, db.client as never)).toBe(false);
    expect(revokedAt[ME]).toBeGreaterThan(0);
  });

  it('leaves page by page: what it did before Stream failed stays done', async () => {
    const { endChatSession } = await import('@/lib/stream/end-chat');
    channels = Object.fromEntries(Array.from({ length: 95 }, (_, i) => [`run-${i}`, new Set([ME, COACH])]));
    expect(await endChatSession(ME, db.client as never)).toBe(true);
    expect(inside()).toEqual([]);
    expect(calls.slice(0, 33)).toEqual(['revoke', 'query', ...Array(30).fill('remove'), 'query']);

    channels = Object.fromEntries(Array.from({ length: 95 }, (_, i) => [`run-${i}`, new Set([ME])]));
    const real = stream.queryChannels; let asked = 0;
    stream.queryChannels = async (...a) => { if (++asked === 3) throw Object.assign(new Error('x'), { code: 9 }); return real(...a); };
    try { expect(await endChatSession(ME, db.client as never)).toBe(false); } finally { stream.queryChannels = real; }
    expect(inside()).toHaveLength(95 - 60);
  });

  it('stopped at the limit: it is not called a success', async () => {
    const { endChatSession } = await import('@/lib/stream/end-chat');
    channels = Object.fromEntries(Array.from({ length: 1100 }, (_, i) => [`run-${i}`, new Set([ME])]));
    expect(await endChatSession(ME, db.client as never)).toBe(false);
    expect(inside().length).toBeGreaterThan(0);
    expect(vi.mocked(console.error).mock.calls[0][1]).toMatchObject({ athleteId: ME, failed: [expect.stringMatching(/^stopped after 10\d\d channels$/)] });
  });

  it('never opened a chat, or Stream not configured: nothing to end, nothing logged', async () => {
    const { endChatSession } = await import('@/lib/stream/end-chat');
    fail = { revoke: Object.assign(new Error('no user'), { code: 16 }) }; channels = {};
    expect(await endChatSession(ME, db.client as never)).toBe(true);
    configured = false; calls = [];
    expect(await endChatSession(ME, db.client as never)).toBe(true);
    expect(calls).toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('a Stream that hangs is given up on after 8 seconds', async () => {
    const { endChatSession } = await import('@/lib/stream/end-chat');
    fail = { revoke: 'hang' };
    vi.useFakeTimers();
    try {
      const run = endChatSession(ME, db.client as never);
      await vi.advanceTimersByTimeAsync(8000);
      expect(await run).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('a failed removal, a restore and another status change end nobody\'s chat', async () => {
    expect((await put('active')).status).toBe(200);
    expect((await queue('restore')).status).toBe(200);
    expect(calls).toEqual([]);
    expect(inside()).toHaveLength(37);
  });
});

describe('after leaving', () => {
  it('a session still remembered for a minute gets no new token', async () => {
    await queue('remove');
    expect(await token()).toEqual({ status: 403, body: { error: 'account-inactive', code: 'inactive' } });
  });

  it('nobody opening a chat puts them back, whatever role the row still holds, and their Stream user is left alone', async () => {
    me().extra_roles = ['academy_manager'];
    await queue('remove');
    calls = [];
    const { ensureGroupChannel, groupChatMembers } = await import('@/lib/group-chat/server');
    const { ensureAcademyThread } = await import('@/lib/academy/thread-server');
    const roster = (await groupChatMembers(db.client as never, GROUP))!;
    expect(roster.ids).toContain(ME); // the manager seat reads the role, not the status
    await ensureGroupChannel(stream as never, db.client as never, GROUP, roster, COACH);
    const thread = await ensureAcademyThread(stream as never, db.client as never, ME, COACH);
    expect(thread.members).toEqual([COACH]);
    expect(inside()).toEqual([]);
    expect(calls.filter((c) => c.includes(ME))).toEqual([]);
  });

  it('restored: a new token works although the old ones stay dead, and opening a chat adds them again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const held = (await token()).body.token as string;
      await queue('remove');
      vi.setSystemTime(Date.now() + 120_000);
      expect((await queue('restore')).status).toBe(200);
      const fresh = await token();
      expect(fresh.status).toBe(200);
      expect(accepts(ME, fresh.body.token)).toBe(true);
      expect(accepts(ME, held)).toBe(false);
      const { ensureGroupChannel, groupChatMembers } = await import('@/lib/group-chat/server');
      await ensureGroupChannel(stream as never, db.client as never, GROUP, (await groupChatMembers(db.client as never, GROUP))!, COACH);
      expect(inside()).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});

describe('deleting the own account', () => {
  it('has its own step for the chats: this one is not asked', async () => {
    const { softRemove } = await import('@/lib/admin/purge-athlete');
    expect((await softRemove(db.client as never, ME, ME, { evenUnread: true })).ok).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('the club coach, named for a run chat', () => {
  it('removed: nobody, and their Stream user is not written; active: as before', async () => {
    const { resolveCoachStreamUser } = await import('@/lib/stream/server');
    db.tables.coaches.push({ id: COACH_ID, email: 'coach@example.test', name: 'Coach' });
    const coach = db.tables.athletes.find((a) => a.id === COACH)!;
    coach.status = 'removed';
    expect(await resolveCoachStreamUser(stream as never, db.client as never, ME)).toBeNull();
    expect(calls).toEqual([]);
    coach.status = 'active';
    expect(await resolveCoachStreamUser(stream as never, db.client as never, ME)).toMatchObject({ streamId: COACH });
    expect(calls).toEqual([`upsert ${COACH}`]);
  });

  it('a run chat opened again: a removed coach is not shown, an active one is', async () => {
    db.tables.athlete_activities.push({ id: 'run-0', athlete_id: ME, start_time: '2026-12-01T06:00:00Z', activity_name: 'Run', distance: 5000, laps: [] });
    db.tables.run_chats.push({ id: 'c1', activity_id: 'run-0', athlete_id: ME, coach_id: COACH, stream_channel_id: 'messaging:run-0', planned_text: '5 km easy', planned_workout: { title: 'Easy', steps: [] } });
    const coach = db.tables.athletes.find((a) => a.id === COACH)!;
    const open = async () => {
      caller = self;
      const r = await (await import('@/app/api/run-chat/route')).POST(post({ activityId: 'run-0' }));
      return { status: r.status, body: await r.json() };
    };
    expect(await open()).toMatchObject({ status: 200, body: { chat: { id: 'c1' }, coach: { id: COACH, name: 'Coach' } } });
    coach.status = 'removed';
    expect(await open()).toMatchObject({ status: 200, body: { chat: { id: 'c1' }, coach: null } });
    expect(calls).toEqual([]); // the fast path both times: no profile written
  });
});

describe('the switch off: as it was before', () => {
  const OFF: Array<[string, () => void]> = [['no row', () => { db.tables.feature_enablements.length = 0; }], ['turned off', () => turn(false)],
    ['on for one person only', () => { db.tables.feature_enablements.splice(0, 9, { feature: 'removed_member_chat_closes', scope_type: 'athlete', scope_id: ME, enabled: true }); }],
    ['not read', () => {
      const from = db.client.from.bind(db.client);
      vi.spyOn(db.client, 'from').mockImplementation(((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); }) as never);
    }]];

  it.each(OFF.flatMap(([n, set]) => DOORS.map(([d, go]) => [n, d, set, go] as const)))('%s, by %s: removed, and Stream is not called', async (_n, _d, set, go) => {
    set();
    const held = (await token()).body.token as string;
    calls = [];
    expect((await go()).status).toBe(200);
    expect(me().status).toBe('removed');
    expect(calls).toEqual([]);
    expect(inside()).toHaveLength(37);
    expect(accepts(ME, held)).toBe(true);
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(OFF)('%s: the token has no time on it, and the token route asks nothing about a removal', async (_n, set) => {
    set();
    const first = await token();
    expect(first.body.token).toBe(JWTUserToken('secret', ME));
    me().status = 'removed';
    expect((await token()).status).toBe(200);
  });

  it.each(OFF)('%s: a pack chat that is opened leaves in who is in it and puts in people of the club, the others are as they were, and names are written', async (_n, set) => {
    set();
    me().status = 'removed'; me().extra_roles = ['academy_manager'];
    const { ensureGroupChannel, groupChatMembers } = await import('@/lib/group-chat/server');
    const { ensureAcademyThread } = await import('@/lib/academy/thread-server');
    const { resolveCoachStreamUser } = await import('@/lib/stream/server');
    const roster = (await groupChatMembers(db.client as never, GROUP))!;
    expect(roster.ids).toContain(ME);
    const r = await ensureGroupChannel(stream as never, db.client as never, GROUP, { ...roster, stay: [ME] }, COACH);
    expect(r).toMatchObject({ gone: [], waiting: [ME], clean: true });
    expect(channels[r.id].has(ME)).toBe(false);
    channels[r.id].add(ME);
    await ensureGroupChannel(stream as never, db.client as never, GROUP, { ...roster, stay: [ME] }, COACH);
    expect(channels[r.id].has(ME)).toBe(true);
    expect((await ensureAcademyThread(stream as never, db.client as never, ME, COACH)).members).toContain(ME);
    expect(calls.some((c) => c.startsWith('upsert') && c.includes(ME))).toBe(true);
    db.tables.coaches.push({ id: COACH_ID, email: 'coach@example.test', name: 'Coach' });
    db.tables.athletes.find((a) => a.id === COACH)!.status = 'removed';
    expect(await resolveCoachStreamUser(stream as never, db.client as never, ME)).toMatchObject({ streamId: COACH });
  });
});
