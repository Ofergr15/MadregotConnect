import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Task 219 — group chat push payloads: one planner for the send and the staff dry run, on main's
 * b27 routing: @mentions get a 'group_chat_mention' push instead of the plain one; a mute (task 220
 * timed or b27 on/off) wins over a mention; blocks skip; prefs stay the recipient's (teammates category); the dry run sends nothing and
 * names nobody.
 */

const AUTHOR = uid();
const A = uid();
const B = uid();
const C = uid();
const GROUP = uid();
const tok = (name: string, id: string) => `@[${name}](${id})`;

const { planGroupChatPush } = await import('@/lib/group-chat/push-plan');

describe('planGroupChatPush (pure)', () => {
  const base = { groupId: GROUP, authorId: AUTHOR, members: [AUTHOR, A, B, C], muted: new Set<string>(), blockedAuthor: new Set<string>() };

  it('everyone but the author gets one message push on the group banner tag, teammates category', () => {
    const p = planGroupChatPush({ ...base, text: 'בוקר טוב' });
    expect(p.send.map((e) => e.athleteId)).toEqual([A, B, C]);
    expect(new Set(p.send.map((e) => e.tag))).toEqual(new Set([`group-chat-${GROUP}`]));
    expect(p.send.every((e) => e.kind === 'group_chat_message' && e.category === 'teammates' && e.url === `/chat/${GROUP}`)).toBe(true);
  });

  it('a tagged member gets a group_chat_mention INSTEAD of the message push, on its own mention banner tag (#252)', () => {
    const p = planGroupChatPush({ ...base, text: `${tok('Bea', B)} מגיעה?` });
    expect(p.send.filter((e) => e.athleteId === B)).toEqual([expect.objectContaining({ kind: 'group_chat_mention', tag: `group-chat-${GROUP}-mention-${B}` })]);
    expect(p.send.filter((e) => e.kind === 'group_chat_message').map((e) => e.athleteId)).toEqual([A, C]);
  });

  it('muted: no push, tagged or not (a mute wins); blocked the author: nothing, tagged or not', () => {
    const p = planGroupChatPush({ ...base, text: `${tok('Bea', B)} ${tok('Cy', C)}`, muted: new Set([A, B]), blockedAuthor: new Set([C]) });
    expect(p.send).toEqual([]);
    expect(p.skipped).toEqual([{ athleteId: A, reason: 'muted' }, { athleteId: B, reason: 'muted' }, { athleteId: C, reason: 'blocked_author' }]);
    const q = planGroupChatPush({ ...base, text: tok('Cy', C), muted: new Set([A]), blockedAuthor: new Set() });
    expect(q.send.map((e) => [e.athleteId, e.kind])).toEqual([[B, 'group_chat_message'], [C, 'group_chat_mention']]);
  });

  it('tokens naming the author or someone outside the room are ignored', () => {
    const p = planGroupChatPush({ ...base, text: `${tok('Me', AUTHOR)} ${tok('Out', uid())}` });
    expect(p.send.every((e) => e.kind === 'group_chat_message')).toBe(true);
    expect(p.send.some((e) => e.athleteId === AUTHOR)).toBe(false);
  });

  it('the preview renders tokens as @Name (main\'s mentionDisplayText)', () => {
    expect(planGroupChatPush({ ...base, text: `hi ${tok('Bea', B)}!` }).preview).toBe('hi @Bea!');
  });
});

// ── routes ───────────────────────────────────────────────────────────────────
const resolveVerifiedCaller = vi.fn();
const requireStaffCaller = vi.fn();
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r),
  requireStaffCaller: (r: Request) => requireStaffCaller(r),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const sendMessage = vi.fn(async (m: { id?: string }) => ({ message: { id: m.id || 'm1' } }));
vi.mock('@/lib/group-chat/server', () => ({
  groupChannelId: (g: string) => `pack-${g}`,
  groupChatMembers: async (_db: unknown, g: string) => (g === GROUP ? { ids: [AUTHOR, A, B, C], complete: true } : null),
  ensureGroupChannel: async () => ({ channel: { sendMessage }, id: `pack-${GROUP}`, cid: 'x' }),
}));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => ({ channel: () => ({ sendMessage }) }) }));
type Notify = { athleteId: string; kind: string; tag: string; copy: (l: 'he' | 'en') => { title: string; body: string } };
const notifyAthlete = vi.fn(async (_o: Notify) => ({ subscriptions: 1, delivered: 1 }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: (o: Notify) => notifyAthlete(o),
  computeMutedAthleteIds: (rows: Array<{ id: string; notification_prefs?: Record<string, boolean> | null }>, cat: string) =>
    new Set(rows.filter((r) => r.notification_prefs?.[cat] === false).map((r) => r.id)),
}));

const messages = await import('@/app/api/group-chat/messages/route');
const preview = await import('@/app/api/group-chat/push-preview/route');

function seed() {
  db = createMemoryDb({
    schema: {
      group_chat_mutes: ['athlete_id', 'group_id', 'created_at', 'muted', 'muted_until', 'left_at', 'updated_at'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id', 'created_at'],
      athletes: ['id', 'name', 'role', 'notification_prefs'],
      groups: ['id', 'name'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    },
  });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1' });
  db.tables.athletes.push(
    { id: AUTHOR, name: 'Tal', role: 'coach', notification_prefs: null },
    { id: A, name: 'Avi', role: 'runner', notification_prefs: { teammates: false } },
    { id: B, name: 'Bea', role: 'runner', notification_prefs: null },
    { id: C, name: 'Cy', role: 'runner', notification_prefs: null },
  );
}
const as = (id: string, staff = false) => {
  const caller = { athleteId: id, isStaff: staff, isSuperUser: false, email: 'x@y', role: staff ? 'coach' : 'runner' };
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller });
  requireStaffCaller.mockResolvedValue(staff ? { denied: null, caller } : { denied: new Response('{}', { status: 403 }), caller });
};
const post = (url: string, body: unknown) => new Request(`http://x${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

beforeEach(() => { seed(); as(AUTHOR); notifyAthlete.mockClear(); sendMessage.mockClear(); });

describe('POST /api/group-chat/messages pushes by the plan', () => {
  it('mention copy for the tagged member (rendered @Name, no uuid), message copy for the rest', async () => {
    const res = await messages.POST(post('/api/group-chat/messages', { groupId: GROUP, text: `${tok('Bea', B)} מגיעה?` }));
    expect(res.status).toBe(200);
    const byId = new Map(notifyAthlete.mock.calls.map(([o]) => [o.athleteId, o]));
    expect(byId.size).toBe(3);
    const m = byId.get(B)!;
    expect(m.kind).toBe('group_chat_mention');
    expect(m.copy('he').title).toBe('אזכור מ־Tal · קבוצה 1');
    expect(m.copy('he').body).toBe('@Bea מגיעה?');
    expect(m.copy('en').body).not.toContain(B);
    expect(byId.get(A)!.kind).toBe('group_chat_message');
    expect(byId.get(A)!.copy('en').title).toBe('Tal · קבוצה 1');
  });

  it('a muted member is skipped, tagged or not; a blocker gets nothing', async () => {
    // A: an endless (b27 / 370-era) mute; B: a timed mute still running.
    db.tables.group_chat_mutes.push(
      { group_id: GROUP, athlete_id: A, muted: true, muted_until: null, left_at: null },
      { group_id: GROUP, athlete_id: B, muted: true, muted_until: '2999-01-01T00:00:00Z', left_at: null },
    );
    db.tables.athlete_blocks.push({ blocker_athlete_id: C, blocked_athlete_id: AUTHOR });
    await messages.POST(post('/api/group-chat/messages', { groupId: GROUP, text: `${tok('Bea', B)} ${tok('Cy', C)}` }));
    expect(notifyAthlete).not.toHaveBeenCalled();
    db.tables.group_chat_mutes.splice(0, 1);
    await messages.POST(post('/api/group-chat/messages', { groupId: GROUP, text: `${tok('Avi', A)} ${tok('Cy', C)}` }));
    expect(notifyAthlete.mock.calls.map(([o]) => [o.athleteId, o.kind])).toEqual([[A, 'group_chat_mention']]);
  });
});

describe('POST /api/group-chat/push-preview (staff dry run)', () => {
  it('staff only', async () => {
    as(A);
    expect((await preview.POST(post('/api/group-chat/push-preview', { groupId: GROUP, text: 'x' }))).status).toBe(403);
  });

  it('sends nothing, posts nothing, and answers with counts + sample payloads, no ids', async () => {
    as(AUTHOR, true);
    db.tables.group_chat_mutes.push({ group_id: GROUP, athlete_id: C, muted: true, muted_until: null, left_at: null });
    const res = await preview.POST(post('/api/group-chat/push-preview', { groupId: GROUP, text: `${tok('Bea', B)} שלום` }));
    const out = await res.json();
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(out).toMatchObject({ dryRun: true, recipients: 2, mentions: 1, skipped: 1, prefsMuted: 1 });
    expect(out.payloads.map((p: { kind: string }) => p.kind)).toEqual(['group_chat_message', 'group_chat_mention']);
    expect(out.payloads[1].tag).toBe(`group-chat-${GROUP}-mention-<recipient>`);
    expect(out.payloads[1].he.body).toBe('@Bea שלום');
    const s = JSON.stringify(out);
    for (const id of [A, B, C]) expect(s).not.toContain(id);
  });

  it('Q-021: answers with the switch a real send uses — teammates off, group_chat with the flag on', async () => {
    as(AUTHOR, true);
    const prefsOf = (id: string) => db.tables.athletes.find((r) => r.id === id)!;
    // A muted teammates but asked for the chat; B and C muted only the chat.
    prefsOf(A).notification_prefs = { teammates: false, group_chat: true };
    prefsOf(B).notification_prefs = { group_chat: false };
    prefsOf(C).notification_prefs = { group_chat: false };
    const dry = async () => (await preview.POST(post('/api/group-chat/push-preview', { groupId: GROUP, text: 'x' }))).json();

    const off = await dry();
    expect(off).toMatchObject({ recipients: 3, prefsMuted: 1 });
    expect(off.payloads.map((p: { category: string }) => p.category)).toEqual(['teammates']);

    db.tables.feature_enablements.push({ feature: 'group_chat_notif_kind', scope_type: 'club', scope_id: '*', enabled: true });
    const on = await dry();
    expect(on).toMatchObject({ recipients: 3, prefsMuted: 2 });
    expect(on.payloads.map((p: { category: string }) => p.category)).toEqual(['group_chat']);
  });

  it('an expired timed mute pushes again', async () => {
    db.tables.group_chat_mutes.push({ group_id: GROUP, athlete_id: B, muted: true, muted_until: '2000-01-01T00:00:00Z', left_at: null });
    await messages.POST(post('/api/group-chat/messages', { groupId: GROUP, text: 'שלום' }));
    expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId)).toContain(B);
  });

  it('validates input', async () => {
    as(AUTHOR, true);
    expect((await preview.POST(post('/api/group-chat/push-preview', { groupId: GROUP, text: '' }))).status).toBe(400);
    expect((await preview.POST(post('/api/group-chat/push-preview', { groupId: uid(), text: 'x' }))).status).toBe(404);
  });
});
