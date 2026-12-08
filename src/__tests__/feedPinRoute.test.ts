// PATCH /api/feed/items/[id]/pin: staff pin/unpin a club post after it was published.
// The real requireStaffCaller gate runs; only the session and the DB are faked.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { MAX_PIN_DAYS, resolvePinUntil } from '@/lib/publish/pin';
import { expectIosContract } from './helpers/ios-contract';

const db = createMemoryDb({
  schema: { feed_items: ['id', 'author_athlete_id', 'deleted_at', 'pinned_until'] },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let session: any = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => session,
  authError: (a: { status: number; error: string }) => Response.json({ error: a.error }, { status: a.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));

const user = (isStaff: boolean) => ({
  ok: true,
  user: { email: 'x@example.test', athleteId: isStaff ? 'coach' : 'member', isStaff, isSuperUser: false, canApprove: false, role: isStaff ? 'coach' : 'athlete', isCoreRunner: false },
});
const STAFF = user(true);
const MEMBER = user(false);
const DAY = 86400000;

const pin = async (id: string, body: unknown, raw?: string) => {
  const { PATCH } = await import('@/app/api/feed/items/[id]/pin/route');
  const res = await PATCH(
    new Request(`http://x/api/feed/items/${id}/pin`, { method: 'PATCH', body: raw ?? JSON.stringify(body) }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() };
};
const row = (id: string) => db.tables.feed_items.find((r) => r.id === id);

beforeEach(() => {
  db.tables.feed_items.length = 0;
  db.tables.feed_items.push(
    { id: 'club', author_athlete_id: null, deleted_at: null, pinned_until: null },
    { id: 'pinned', author_athlete_id: null, deleted_at: null, pinned_until: new Date(Date.now() + DAY).toISOString() },
    { id: 'gone', author_athlete_id: null, deleted_at: '2026-11-01T00:00:00Z', pinned_until: null },
    { id: 'mine', author_athlete_id: 'member', deleted_at: null, pinned_until: null },
  );
  session = STAFF;
});

describe('PATCH /api/feed/items/[id]/pin', () => {
  it('401 without a session', async () => {
    session = { ok: false, status: 401, error: 'unauthorized' };
    expect((await pin('club', { pinned: true })).status).toBe(401);
    expect(row('club')!.pinned_until).toBeNull();
  });

  it('403 for a member', async () => {
    session = MEMBER;
    const r = await pin('club', { pinned: true });
    expect(r.status).toBe(403);
    expect(row('club')!.pinned_until).toBeNull();
  });

  it('400 on a bad body', async () => {
    expect((await pin('club', {})).status).toBe(400);
    expect((await pin('club', { pinned: 'yes' })).status).toBe(400);
    expect((await pin('club', { pinned: true, until: 'tomorrow-ish' })).status).toBe(400);
    expect((await pin('club', null, 'not json')).status).toBe(400);
    expect(row('club')!.pinned_until).toBeNull();
  });

  it('404 for an unknown or deleted item', async () => {
    expect(await pin('nope', { pinned: true })).toEqual({ status: 404, body: { error: 'Feed item not found', code: 'not-found' } });
    expect((await pin('gone', { pinned: true })).status).toBe(404);
    expect(row('gone')!.pinned_until).toBeNull();
  });

  it("409 for a member's own post: /api/feed/pinned shows club posts only", async () => {
    const r = await pin('mine', { pinned: true });
    expect(r).toMatchObject({ status: 409, body: { code: 'not-club-post' } });
    expect(row('mine')!.pinned_until).toBeNull();
  });

  it('staff pin with a future until sets pinned_until to it', async () => {
    const until = new Date(Date.now() + 3 * DAY).toISOString();
    const r = await pin('club', { pinned: true, until });
    expect(r).toEqual({ status: 200, body: { id: 'club', pinnedUntil: until } });
    expect(row('club')!.pinned_until).toBe(until);
  });

  it('staff pin without until uses the publish default (24h)', async () => {
    const before = Date.now();
    const r = await pin('club', { pinned: true });
    expect(r.status).toBe(200);
    const at = Date.parse(r.body.pinnedUntil);
    expect(at).toBeGreaterThanOrEqual(before + DAY);
    expect(at).toBeLessThanOrEqual(Date.now() + DAY);
    expect(row('club')!.pinned_until).toBe(r.body.pinnedUntil);
  });

  it('staff unpin clears pinned_until', async () => {
    const r = await pin('pinned', { pinned: false });
    expect(r).toEqual({ status: 200, body: { id: 'pinned', pinnedUntil: null } });
    expect(row('pinned')!.pinned_until).toBeNull();
  });

  it('both 200 bodies fit the iOS contract (feed.item.pin): pinnedUntil a string, or null', async () => {
    expectIosContract('feed.item.pin', (await pin('club', { pinned: true })).body);
    expectIosContract('feed.item.pin', (await pin('club', { pinned: false })).body);
  });
});

describe('resolvePinUntil', () => {
  const NOW = new Date('2026-11-30T10:00:00Z');
  it('keeps a future time', () => {
    expect(resolvePinUntil('2026-12-02T10:00:00Z', NOW)).toBe('2026-12-02T10:00:00.000Z');
  });
  it(`caps at ${MAX_PIN_DAYS} days`, () => {
    expect(resolvePinUntil('2027-06-01T00:00:00Z', NOW)).toBe(new Date(NOW.getTime() + MAX_PIN_DAYS * DAY).toISOString());
  });
  it('a past or missing until falls back to a day', () => {
    expect(resolvePinUntil('2026-11-01T00:00:00Z', NOW)).toBe('2026-12-01T10:00:00.000Z');
    expect(resolvePinUntil(undefined, NOW)).toBe('2026-12-01T10:00:00.000Z');
  });
});
