import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The run chat through its real routes, over a memory database and a fake Stream: whose run has a chat, and what an edited plan is read by. */
let db: ReturnType<typeof createMemoryDb>;
let user: Record<string, unknown>;
let broken: (q: { table: string }) => boolean = () => false;
const h = vi.hoisted(() => ({ calls: [] as string[], users: [] as string[], later: [] as Array<() => Promise<void>>, outside: vi.fn(), apply: vi.fn(async (_p: { plannedWorkout: { title: string } }) => ({ id: 'c1' })) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<void>) => { h.later.push(f); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/stream/server', async (orig) => ({
  ...(await orig<object>()),
  getStreamServerClient: () => ({
    upsertUser: async () => ({}), upsertUsers: async (list: Array<{ id: string }>) => { h.users.push(...list.map((u) => u.id)); return {}; },
    channel: (_t: string, id: string) => ({ create: async () => { h.calls.push(`create ${id}`); }, addMembers: async (ids: string[]) => { h.calls.push(`add ${ids.join()}`); } }),
  }),
}));
vi.mock('@/lib/run-chat/seed-chat', () => ({ ensureChatSeeded: async () => {}, applyEditedChatPlan: h.apply }));
vi.mock('@/lib/run-chat/prompt-workout', async (orig) => ({ ...(await orig<object>()), parsePromptWorkout: h.outside }));

vi.mock('@/lib/plans/matched-workout', () => ({ ensureMatchedWorkout: async () => null }));

const { POST } = await import('@/app/api/run-chat/route');
const { AI_USER_ID } = await import('@/lib/stream/server');
const plan = await import('@/app/api/run-chat/[chatId]/plan/route');
const ATHLETE = ['id', 'name', 'email', 'role', 'extra_roles', 'is_youth', 'birth_date', 'coach_id', 'avatar_url', 'group_id', 'is_academy'];
const post = (body: object) => new Request('http://x/y', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const open = () => POST(post({ activityId: 'a1' }));
const edit = () => plan.POST(post({ plannedText: '5x1000' }), { params: Promise.resolve({ chatId: 'c1' }) });
const AI = AI_USER_ID;
const RUNNER = { athleteId: 'kid', email: 'kid@x', isStaff: false, role: 'runner' }, COACH = { athleteId: 'coach', email: 'coach@x', isStaff: true, role: 'coach' };

function reset(row: Record<string, unknown>, athlete = ATHLETE) {
  db = createMemoryDb({
    schema: {
      athletes: athlete, coaches: ['id', 'email', 'name'], athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_name', 'distance', 'laps'],
      run_chats: ['id', 'activity_id', 'athlete_id', 'coach_id', 'stream_channel_id', 'planned_text', 'planned_workout'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    },
    fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push({ id: 'kid', name: 'k', email: 'kid@x', role: 'runner', extra_roles: [], birth_date: '1990-01-01', coach_id: null, group_id: null, is_academy: false, ...row });
  db.tables.athletes.push({ id: 'coach', name: 'c', email: 'coach@x', role: 'coach', extra_roles: [], birth_date: null, coach_id: null, group_id: null, is_academy: false });
  db.tables.athlete_activities.push({ id: 'a1', athlete_id: 'kid', start_time: null, activity_name: 'run', distance: 1, laps: [] });
  runChat();
}
const runChat = (enabled = true) => { db.tables.feature_enablements.length = 0; db.tables.feature_enablements.push({ feature: 'run_chat', scope_type: 'club', scope_id: '*', enabled }); };
const withChat = () => db.tables.run_chats.push({ id: 'c1', activity_id: 'a1', athlete_id: 'kid', coach_id: 'coach', stream_channel_id: 'messaging:run-a1', planned_text: 'x', planned_workout: { title: 'x', segments: [{}] } });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken = () => false; user = RUNNER; h.calls.length = 0; h.users.length = 0; h.later.length = 0; h.outside.mockReset(); h.apply.mockClear();
  h.outside.mockResolvedValue({ title: 'outside', prompt: '', segments: [] });
});

describe('whose run has a chat', () => {
  const young = `${new Date().getFullYear() - 19}-01-01`;
  it.each([
    ['marked', { is_youth: true }, false], ['the role', { role: 'u21' }, false], ['by the birth date', { birth_date: young }, false],
    ['an adult', {}, true], ['no birth date: as it was', { birth_date: null }, true], ['a young coach, their own run', { is_youth: true, role: 'coach' }, true],
  ])('%s', async (_n, row, opens) => {
    for (const who of [RUNNER, COACH]) {
      for (const existing of [false, true]) {
        reset(row); user = who; h.calls.length = 0;
        if (existing) withChat();
        const res = await open();
        expect(res.status).toBe(opens ? 200 : 403);
        if (opens) { expect(h.calls.length).toBeGreaterThan(0); continue; }
        expect(await res.json()).toMatchObject({ code: 'chat_closed' });
        expect(h.calls).toEqual([]);
        expect(db.tables.run_chats).toHaveLength(existing ? 1 : 0);
      }
      h.apply.mockClear();
      expect((await edit()).status).toBe(opens ? 200 : 403);
      expect(h.apply).toHaveBeenCalledTimes(opens ? 1 : 0);
    }
  });
  it('not read: refused, and nobody is put in', async () => {
    reset({}); withChat();
    broken = (q) => q.table === 'athletes';
    expect([(await open()).status, (await edit()).status]).toEqual([500, 500]);
    expect(h.calls).toEqual([]);
    expect(h.apply).not.toHaveBeenCalled();
  });
  it('before migration 414 the role and the date decide', async () => {
    reset({}, ATHLETE.filter((c) => c !== 'is_youth'));
    expect((await open()).status).toBe(200);
    db.tables.athletes[0].birth_date = young;
    expect((await open()).status).toBe(403);
  });
});

describe('somebody the club closed is not put in a chat', () => {
  const COLS = [...ATHLETE, 'status'];
  const CREATED = 'create run-a1';
  const setup = (runner: object, coach: object, existing: boolean) => {
    reset({ status: 'active', coach_id: 'club-coach', ...runner }, COLS);
    db.tables.coaches.push({ id: 'club-coach', email: 'coach@x', name: 'c' });
    Object.assign(db.tables.athletes[1], { status: 'active', ...coach });
    db.tables.athletes.push({ id: 'boss', name: 'b', email: 'boss@x', role: 'admin', extra_roles: [], birth_date: null, coach_id: null, group_id: null, is_academy: false, status: 'active' });
    db.tables.athlete_activities[0].laps = null; // the upkeep after the answer runs on every open
    h.calls.length = 0; h.users.length = 0; h.later.length = 0;
    if (existing) withChat();
  };
  const added = () => h.calls.filter((c) => c.startsWith('add ')).map((c) => c.slice(4).split(',').sort());
  const all = async () => { const r = await open(); for (const f of h.later) await f(); return r.status; };
  const BOSS = { athleteId: 'boss', email: 'boss@x', isStaff: true, role: 'admin' };

  it('the runner was removed: staff open the chat, the runner stays out of it', async () => {
    setup({ status: 'removed' }, {}, false); user = BOSS;
    expect(await all()).toBe(200);
    expect(h.calls[0]).toBe(CREATED);
    expect(added()).toEqual([[AI, 'boss', 'coach']]);
    expect(h.users).not.toContain('kid');
    expect(db.tables.run_chats).toHaveLength(1);
  });
  it('the same in the upkeep of a chat that is there already', async () => {
    setup({ status: 'removed' }, {}, true); user = COACH;
    expect(await all()).toBe(200);
    expect(added()).toEqual([['coach'], [AI, 'coach']]);
    expect(h.users).toEqual(['coach']);
  });
  it('the coach was removed: the runner is in, the coach is not', async () => {
    for (const existing of [false, true]) {
      setup({}, { status: 'removed' }, existing); user = RUNNER;
      expect(await all()).toBe(200);
      expect(added().at(-1)).toEqual([AI, 'kid']);
      expect(added().flat()).not.toContain('coach');
      expect(h.users).toEqual(['kid']);
    }
  });
  it('whoever opens the chat has a session: in it, whatever their row says', async () => {
    setup({ status: 'removed' }, { status: 'removed' }, false); user = COACH;
    expect(await all()).toBe(200);
    expect(added()).toEqual([[AI, 'coach']]);
    expect(h.users).toEqual(['coach']);
    setup({ status: 'removed' }, {}, false); user = RUNNER;
    expect(await all()).toBe(200);
    expect(added()).toEqual([[AI, 'coach', 'kid']]);
  });
  it('nobody was removed, or only paused: as before', async () => {
    for (const status of ['active', 'inactive', null]) {
      setup({ status }, {}, false); user = BOSS;
      expect(await all()).toBe(200);
      expect(added()).toEqual([[AI, 'boss', 'coach', 'kid']]);
      expect([...h.users].sort()).toEqual(['boss', 'coach', 'kid']);
    }
  });
  it('that was not read: closed only on proof, so as before', async () => {
    setup({ status: 'removed' }, {}, false); user = BOSS;
    broken = (q) => q.table === 'athletes' && String((q as { columns?: unknown }).columns) === 'status, email';
    expect(await all()).toBe(200);
    expect(added()).toEqual([[AI, 'boss', 'coach', 'kid']]);
  });
});

describe('run_chat off for the runner: as it was', () => {
  it.each([['no row', () => { db.tables.feature_enablements.length = 0; }], ['a row that says off', () => runChat(false)]])('%s', async (_n, off) => {
    for (const row of [{ is_youth: true }, { role: 'u21' }, {}]) {
      reset(row); off(); h.calls.length = 0; h.outside.mockClear();
      expect((await open()).status).toBe(200);
      expect(h.calls.length).toBeGreaterThan(0);
      db.tables.run_chats.length = 0; withChat();
      expect((await edit()).status).toBe(200);
      expect(h.outside).toHaveBeenCalledTimes(1);
    }
  });
  it('that switch not read: the age decides, and nothing goes outside', async () => {
    reset({ is_youth: true });
    broken = (q) => q.table === 'feature_enablements';
    expect((await open()).status).toBe(403);
    reset({}); withChat();
    expect((await edit()).status).toBe(200);
    expect(h.outside).not.toHaveBeenCalled();
  });
});

describe('an edited plan', () => {
  const on = () => db.tables.feature_enablements.push({ feature: 'run_chat_ai', scope_type: 'club', scope_id: '*', enabled: true });
  it('is read by our own parser while run_chat_ai is off, or its switch was not read', async () => {
    reset({}); withChat();
    expect((await edit()).status).toBe(200);
    on(); broken = (q) => q.table === 'feature_enablements';
    expect((await edit()).status).toBe(200);
    expect(h.outside).not.toHaveBeenCalled();
    expect(h.apply.mock.calls.every(([p]) => p.plannedWorkout.title !== 'outside')).toBe(true);
  });
  it('is read by the outside service with the switch on, as before', async () => {
    reset({}); withChat(); on();
    expect((await edit()).status).toBe(200);
    expect(h.outside).toHaveBeenCalledWith('5x1000');
    expect(h.apply.mock.calls[0][0].plannedWorkout.title).toBe('outside');
  });
});
