import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';

/**
 * iOS contract (round 16, native ניהול › הודעות ועדכונים): GET /api/club-updates and
 * PATCH /api/club-updates/[id] { pinned }. The real handlers, the real stream read
 * (readUpdateRows) and the real projection (`project`) run against an in-memory DB.
 * Faked: the caller resolver (who may read / write) and the shared cache (pass-through).
 */

const db = createMemoryDb({
  schema: {
    club_updates: ['id', 'author_athlete_id', 'topic_id', 'body', 'image_url', 'breaking', 'pinned', 'notify_at', 'notified_at', 'edited_at', 'deleted_at', 'created_at'],
    athletes: ['id', 'name', 'avatar_url', 'role', 'extra_roles'],
    club_update_reactions: ['update_id', 'athlete_id', 'emoji'],
  },
});

const caller = vi.fn();
vi.mock('@/lib/club-updates/access', () => ({
  clubUpdatesCaller: () => caller(),
  forbidden: () => new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403 }),
}));
vi.mock('@/lib/cache/shared', async (orig) => ({
  ...(await orig<typeof import('@/lib/cache/shared')>()),
  sharedCache: (fn: (...a: unknown[]) => unknown) => fn,
  invalidateShared: () => {},
}));

const COACH = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const as = (access: { admin: boolean; canWrite: boolean; canRead: boolean }, me = COACH, enabled = true) =>
  caller.mockResolvedValue({ denied: null, db: db.client, athleteId: me, access, cfg: { enabled, writerIds: [] } });
const STAFF = { admin: true, canWrite: true, canRead: true };

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, author_athlete_id: COACH, topic_id: null, body: 'נפגשים בשער 2', image_url: null, breaking: false, pinned: false,
  notify_at: null, notified_at: null, edited_at: null, deleted_at: null, created_at: '2026-11-29T05:00:00.000Z', ...over,
});

beforeEach(() => {
  for (const t of Object.values(db.tables)) t.length = 0;
  db.tables.athletes.push({ id: COACH, name: 'המאמן', avatar_url: null, role: 'coach', extra_roles: null });
  db.tables.club_updates.push(
    row('u-new', { created_at: '2026-11-30T06:00:00.000Z', image_url: 'https://cdn.example/x.jpg', breaking: true }),
    row('u-pin', { created_at: '2026-10-01T06:00:00.000Z', pinned: true, edited_at: '2026-10-02T06:00:00.000Z' }),
    row('u-gone', { deleted_at: '2026-11-29T06:00:00.000Z' }),
  );
  db.tables.club_update_reactions.push(
    { update_id: 'u-new', athlete_id: MEMBER, emoji: '👏' },
    { update_id: 'u-new', athlete_id: COACH, emoji: '👏' },
  );
  caller.mockReset();
});

describe('GET /api/club-updates fits the iOS contract', () => {
  it('the stream for staff: enabled, canWrite, admin, me, missing, updates (pinned one included)', async () => {
    as(STAFF);
    const { GET } = await import('@/app/api/club-updates/route');
    const res = await GET(new Request('http://x/api/club-updates'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('club-updates', body);
    expect(body.updates.map((u: { id: string }) => u.id).sort()).toEqual(['u-new', 'u-pin']);
    const fresh = body.updates.find((u: { id: string }) => u.id === 'u-new');
    expect(fresh.reactions).toEqual([{ emoji: '👏', count: 2, mine: true }]);
  });

  it('a member while it is off: { enabled: false, updates: [] } still fits', async () => {
    as({ admin: false, canWrite: false, canRead: false }, MEMBER, false);
    const { GET } = await import('@/app/api/club-updates/route');
    const body = await (await GET(new Request('http://x/api/club-updates'))).json();
    expect(body).toEqual({ enabled: false, updates: [] });
    expectIosContract('club-updates', body);
  });
});

describe('PATCH /api/club-updates/[id] { pinned } fits the iOS contract', () => {
  const patch = async (id: string, b: unknown) => {
    const { PATCH } = await import('@/app/api/club-updates/[id]/route');
    return PATCH(new Request(`http://x/api/club-updates/${id}`, { method: 'PATCH', body: JSON.stringify(b) }), { params: Promise.resolve({ id }) });
  };

  it('pin → { update } with pinned true, and the row is written', async () => {
    as(STAFF);
    const res = await patch('u-new', { pinned: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('club-updates.edit', body);
    expect(body.update.pinned).toBe(true);
    expect(db.tables.club_updates.find((r) => r.id === 'u-new')!.pinned).toBe(true);
  });

  it('unpin → pinned false; a no-op patch still answers { update }', async () => {
    as(STAFF);
    expectIosContract('club-updates.edit', await (await patch('u-pin', { pinned: false })).json());
    expect(db.tables.club_updates.find((r) => r.id === 'u-pin')!.pinned).toBe(false);
    expectIosContract('club-updates.edit', await (await patch('u-pin', {})).json());
  });

  it('a member who did not write it is refused (403) and nothing changes', async () => {
    as({ admin: false, canWrite: false, canRead: true }, MEMBER);
    expect((await patch('u-new', { pinned: true })).status).toBe(403);
    expect(db.tables.club_updates.find((r) => r.id === 'u-new')!.pinned).toBe(false);
  });
});
