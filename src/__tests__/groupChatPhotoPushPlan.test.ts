import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A photo send pushes the room exactly like a text send: the same planner (mute, block, @mention
 * in the caption), the same S2 category (groupChatPushCategory), the same url / kind / tag. Only
 * the body differs: 📷 when there is no caption. Independent of the url/kind contract test (#658).
 */

const AUTHOR = uid();
const A = uid();
const B = uid();
const C = uid();
const GROUP = uid();
const tok = (name: string, id: string) => `@[${name}](${id})`;

const h = vi.hoisted(() => ({ flagOn: false }));

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/group-chat/switch', () => ({ hasPackChat: async () => true, havePackChat: async (_db: unknown, ids: string[]) => new Set(ids), withPackChat: async (_db: unknown, roster: unknown) => roster })); // on for everybody; packChatDoors.test.ts holds the switch
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const sendMessage = vi.fn(async (m: { id?: string }) => ({ message: { id: m.id || 'm1' } }));
const ensureGroupChannel = vi.fn(async (..._a: unknown[]) => ({ channel: { sendMessage }, id: `pack-${GROUP}`, cid: 'x' }));
vi.mock('@/lib/group-chat/server', () => ({ ROOM_OWNER: 'madregot-club',
  groupChannelId: (g: string) => `pack-${g}`,
  groupChatMembers: async (_db: unknown, g: string) => (g === GROUP ? { ids: [AUTHOR, A, B, C], complete: true } : null),
  ensureGroupChannel: (...a: unknown[]) => ensureGroupChannel(...a),
}));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => ({}) }));
vi.mock('@/lib/group-chat/photos-server', () => ({
  renderChatPhoto: async () => [],
  storeChatPhoto: async () => ({ type: 'group_photo', paths: { thumb: 't', medium: 'm', full: 'f' }, width: 10, height: 10 }),
  signChatPhotos: async () => [],
}));
vi.mock('@/lib/group-chat/notif-kind', async (orig) => ({
  ...(await orig<typeof import('@/lib/group-chat/notif-kind')>()),
  groupChatKindOn: async () => h.flagOn,
}));
type Notify = { athleteId: string; kind: string; tag: string; url: string; category: string; copy: (l: 'he' | 'en') => { title: string; body: string } };
const notifyAthlete = vi.fn(async (_o: Notify) => ({ subscriptions: 1, delivered: 1 }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (o: Notify) => notifyAthlete(o) }));

const photos = await import('@/app/api/group-chat/photos/route');
const { groupChatPushCategory } = await import('@/lib/group-chat/notif-kind');

function seed() {
  db = createMemoryDb({
    schema: {
      group_chat_mutes: ['athlete_id', 'group_id', 'created_at', 'muted', 'muted_until', 'left_at', 'updated_at'],
      athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id', 'created_at'],
      athletes: ['id', 'name', 'role', 'notification_prefs'],
      groups: ['id', 'name'],
    },
  });
  db.tables.groups.push({ id: GROUP, name: 'קבוצה 1' });
  db.tables.athletes.push(
    { id: AUTHOR, name: 'Tal', role: 'coach', notification_prefs: null },
    { id: A, name: 'Avi', role: 'runner', notification_prefs: null },
    { id: B, name: 'Bea', role: 'runner', notification_prefs: null },
    { id: C, name: 'Cy', role: 'runner', notification_prefs: null },
  );
}
const as = (id: string) => resolveVerifiedCaller.mockResolvedValue({
  denied: null, caller: { athleteId: id, isStaff: false, isSuperUser: false, email: 'x@y', role: 'runner' },
});
const postPhoto = (text?: string) => {
  const fd = new FormData();
  fd.append('groupId', GROUP);
  fd.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }));
  if (text != null) fd.append('text', text);
  return photos.POST(new Request('http://x/api/group-chat/photos', { method: 'POST', body: fd }));
};
const byId = () => new Map(notifyAthlete.mock.calls.map(([o]) => [o.athleteId, o]));

beforeEach(() => { seed(); as(AUTHOR); h.flagOn = false; notifyAthlete.mockClear(); sendMessage.mockClear(); ensureGroupChannel.mockClear(); });

describe('POST /api/group-chat/photos pushes by the text plan', () => {
  it('everyone but the author, kind group_chat_message, url /chat/<groups.id>, the group banner tag, 📷 body', async () => {
    const res = await postPhoto();
    expect(res.status).toBe(200);
    const m = byId();
    expect([...m.keys()].sort()).toEqual([A, B, C].sort());
    for (const o of m.values()) {
      expect(o).toMatchObject({ kind: 'group_chat_message', url: `/chat/${GROUP}`, tag: `group-chat-${GROUP}`, category: 'teammates' });
      expect(o.copy('he').body).toBe('📷');
      expect(o.copy('en').title).toBe('Tal · קבוצה 1');
    }
  });

  it('a muted member gets no photo push', async () => {
    db.tables.group_chat_mutes.push(
      { group_id: GROUP, athlete_id: A, muted: true, muted_until: null, left_at: null },
      { group_id: GROUP, athlete_id: B, muted: true, muted_until: '2999-01-01T00:00:00Z', left_at: null },
    );
    await postPhoto('finish line');
    expect([...byId().keys()]).toEqual([C]);
  });

  it('a member who blocked the author gets no photo push, even when tagged', async () => {
    db.tables.athlete_blocks.push({ blocker_athlete_id: C, blocked_athlete_id: AUTHOR });
    await postPhoto(`${tok('Cy', C)} look`);
    expect(byId().has(C)).toBe(false);
    expect(byId().size).toBe(2);
  });

  it('the category comes from groupChatPushCategory (S2 flag on → the chat\'s own switch)', async () => {
    h.flagOn = true;
    await postPhoto();
    const cats = new Set(notifyAthlete.mock.calls.map(([o]) => o.category));
    expect(cats).toEqual(new Set([groupChatPushCategory(true)]));
    expect(groupChatPushCategory(true)).not.toBe('teammates');
  });

  it('an @mention in the caption gives the mention kind, copy and banner tag; the rest get the plain push', async () => {
    await postPhoto(`${tok('Bea', B)} at the finish`);
    const m = byId();
    const b = m.get(B)!;
    expect(b).toMatchObject({ kind: 'group_chat_mention', url: `/chat/${GROUP}`, tag: `group-chat-${GROUP}-mention-${B}` });
    expect(b.copy('he').body).toBe('@Bea at the finish');
    expect(b.copy('he').title).toBe('אזכור מ־Tal · קבוצה 1');
    expect(m.get(A)!.kind).toBe('group_chat_message');
    expect(m.get(A)!.copy('en').body).not.toContain(B);
  });

  it('a member who left the chat is not pushed nor re-added to Stream; a left author may not post', async () => {
    db.tables.group_chat_mutes.push({ group_id: GROUP, athlete_id: A, muted: false, muted_until: null, left_at: '2026-01-01T00:00:00Z' });
    await postPhoto();
    expect(byId().has(A)).toBe(false);
    expect((ensureGroupChannel.mock.calls[0][3] as { ids: string[] }).ids).not.toContain(A);
    as(A);
    expect((await postPhoto()).status).toBe(403);
  });
});
