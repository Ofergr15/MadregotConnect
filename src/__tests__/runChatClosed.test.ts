import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/** The run chat through its real routes, over a memory database and a fake Stream: whose run has a chat, and what an edited plan is read by. */
let db: ReturnType<typeof createMemoryDb>;
let user: Record<string, unknown>;
let broken: (q: { table: string }) => boolean = () => false;
const h = vi.hoisted(() => ({ calls: [] as string[], outside: vi.fn(), apply: vi.fn(async (_p: { plannedWorkout: { title: string } }) => ({ id: 'c1' })) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/stream/server', async (orig) => ({
  ...(await orig<object>()),
  getStreamServerClient: () => ({
    upsertUser: async () => ({}), upsertUsers: async () => ({}),
    channel: (_t: string, id: string) => ({ create: async () => { h.calls.push(`create ${id}`); }, addMembers: async (ids: string[]) => { h.calls.push(`add ${ids.join()}`); } }),
  }),
}));
vi.mock('@/lib/run-chat/seed-chat', () => ({ ensureChatSeeded: async () => {}, applyEditedChatPlan: h.apply }));
vi.mock('@/lib/run-chat/prompt-workout', async (orig) => ({ ...(await orig<object>()), parsePromptWorkout: h.outside }));

const { POST } = await import('@/app/api/run-chat/route');
const plan = await import('@/app/api/run-chat/[chatId]/plan/route');
const ATHLETE = ['id', 'name', 'email', 'role', 'extra_roles', 'is_youth', 'birth_date', 'coach_id', 'avatar_url', 'group_id', 'is_academy'];
const post = (body: object) => new Request('http://x/y', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const open = () => POST(post({ activityId: 'a1' }));
const edit = () => plan.POST(post({ plannedText: '5x1000' }), { params: Promise.resolve({ chatId: 'c1' }) });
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
  broken = () => false; user = RUNNER; h.calls.length = 0; h.outside.mockReset(); h.apply.mockClear();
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
