import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A new post's preview is pushed to its author's group. A group can hold youth and adults, who do not see each other's
 * posts, so each device's owner is asked about first (recipientsWhoMaySee). Synthetic data only.
 */

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ user: null as unknown, broken: false, unified: false, sent: [] as string[][] }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from: (t: string) => db.client.from(t), storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: '' } }) }) } }),
}));
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => ({ ok: true, user: h.user }),
  requireSession: async () => ({ ok: true, user: h.user }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (r: unknown) => r }));
vi.mock('@/lib/feed/notify', () => ({ notifyMentions: async () => undefined }));
type Device = { athlete_id: string };
vi.mock('@/lib/push', () => ({
  // Two devices each: a person is one question, and both their devices follow the answer.
  resolveAudience: async (_t: string, group: string) => db.tables.athletes.filter((a) => a.group_id === group).flatMap((a) => [{ athlete_id: a.id }, { athlete_id: a.id }]),
}));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => h.unified }));
vi.mock('@/lib/notifications/legacy-transport', () => ({ legacyPush: { localized: async (subs: Device[]) => { h.sent.push(subs.map((s) => s.athlete_id)); } } }));
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (_k: string, to: { devices: Device[] }) => { h.sent.push(to.devices.map((s) => s.athlete_id)); } }));

const { POST } = await import('@/app/api/feed/posts/route');
const { clearYouthCache } = await import('@/lib/youth/world');

const GROUP = uid(), ADULT = uid(), MATE = uid(), YOUTH = uid(), YOUTH2 = uid(), COACH = uid();

async function write(athleteId: string, isStaff = false) {
  h.user = { athleteId, name: 'x', groupId: GROUP, isStaff, isSuperUser: false };
  const res = await POST(new Request('http://x/api/feed/posts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'words' }) }));
  expect(res.status).toBe(200);
  expect(db.tables.feed_items).toHaveLength(1);
}
const twice = (...ids: string[]) => [...ids, ...ids].sort();
const got = () => h.sent.flat().sort();

beforeEach(() => {
  clearYouthCache();
  h.broken = false; h.unified = false; h.sent = [];
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'role', 'extra_roles', 'is_super_user', 'email', 'is_youth', 'is_test_account', 'approved', 'group_id', 'status'],
      feed_items: ['id', 'type', 'author_athlete_id', 'activity_id', 'body', 'media', 'occurred_at', 'group_id', 'payload', 'visibility', 'deleted_at'],
    },
    defaults: { feed_items: () => ({ id: uid(), payload: null, visibility: 'club', deleted_at: null }) },
    fail: (q) => (h.broken && q.table === 'athletes' ? { code: '57014', message: 'timeout' } : null),
  });
  const person = (id: string, role: string, youth = false) => ({
    id, role, extra_roles: [], is_super_user: false, email: null, is_youth: youth, is_test_account: false, approved: true, group_id: GROUP, status: 'active',
  });
  db.tables.athletes.push(person(ADULT, 'runner'), person(MATE, 'runner'), person(YOUTH, 'u21', true), person(YOUTH2, 'u21', true), person(COACH, 'coach'));
});

describe.each([['the old sender', false], ['the unified sender', true]] as const)('%s', (_n, unified) => {
  beforeEach(() => { h.unified = unified; });

  it("a youth's post: the staff only, no adult and no other youth", async () => {
    await write(YOUTH);
    expect(got()).toEqual(twice(COACH));
  });

  it("an adult's post: the adults and the staff, no youth", async () => {
    await write(ADULT);
    expect(got()).toEqual(twice(MATE, COACH));
  });

  it("the coach's post: everyone else in the group", async () => {
    await write(COACH, true);
    expect(got()).toEqual(twice(ADULT, MATE, YOUTH, YOUTH2));
  });

  it('a check that cannot be read: the post is saved and nothing is sent', async () => {
    h.broken = true;
    await write(ADULT);
    expect(h.sent).toEqual([]);
  });
});
