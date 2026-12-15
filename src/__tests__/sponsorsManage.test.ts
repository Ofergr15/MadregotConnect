import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { validSponsorWrite } from '@/lib/sponsors/sponsors';

/**
 * Set 13.12 B6 — staff add / edit / remove sponsors: /api/sponsors/manage[/:id]. requireStaff (401 / 403),
 * view-as refused, flag native_sponsors off → 404, 400 naming each bad field, the table's CHECKs held before
 * Postgres sees the row, and what staff write is what the member card (GET /api/sponsors) then serves.
 */

const STAFF = uid(), RUNNER = uid(), EVENT = uid();
type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[]; viewingAsBy?: string };
const caller: { current: Caller | null } = { current: null };
const STAFF_CALLER: Caller = { athleteId: STAFF, isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
const RUNNER_CALLER: Caller = { athleteId: RUNNER, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };

vi.mock('@/lib/auth/self-or-staff', () => {
  const resolveVerifiedCaller = async () => caller.current
    ? { denied: null, caller: { email: 'x', ...caller.current } }
    : { denied: Response.json({ error: 'unauthorized' }, { status: 401 }), caller: {} };
  return {
    resolveVerifiedCaller,
    requireStaffCaller: async () => {
      const r = await resolveVerifiedCaller();
      if (r.denied) return r;
      const c = r.caller as Caller;
      return c.isStaff || c.isSuperUser ? r : { denied: Response.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 }), caller: c };
    },
  };
});
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flagOn = { current: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => flagOn.current, enablementRows: async () => [] }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => '2026-12-13' }));

const COLS = ['id', 'name', 'tagline', 'logo_url', 'link', 'placement', 'event_id', 'active_from', 'active_until', 'sort_order', 'created_by', 'created_at', 'updated_at'];
function makeDb(migrated = true) {
  db = createMemoryDb({
    schema: { events: ['id'], ...(migrated ? { sponsors: COLS } : {}) },
    defaults: migrated ? { sponsors: () => ({ id: uid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }) } : {},
  });
  db.tables.events.push({ id: EVENT });
}

const { GET: LIST, POST: ADD } = await import('@/app/api/sponsors/manage/route');
const { PATCH: EDIT, DELETE: REMOVE } = await import('@/app/api/sponsors/manage/[id]/route');
const { GET: MEMBER_GET } = await import('@/app/api/sponsors/route');

const H = { 'content-type': 'application/json' };
const json = async (r: Response) => ({ status: r.status, body: r.status === 204 ? null : await r.json() });
const list = () => LIST(new Request('http://x/api/sponsors/manage'));
const add = (b: unknown) => ADD(new Request('http://x/api/sponsors/manage', { method: 'POST', headers: H, body: JSON.stringify(b) }));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const edit = (id: string, b: unknown) => EDIT(new Request(`http://x/api/sponsors/manage/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify(b) }), ctx(id));
const remove = (id: string) => REMOVE(new Request(`http://x/api/sponsors/manage/${id}`, { method: 'DELETE' }), ctx(id));
const memberHome = async () => (await (await MEMBER_GET(new Request('http://x/api/sponsors?placement=home'))).json()).sponsors;

const HOME = { name: ' ריצה פלוס ', tagline: 'נותני החסות לעונה', link: 'https://example.com', logoUrl: 'https://cdn.example.com/l.png' };

beforeEach(() => {
  makeDb();
  flagOn.current = true;
  caller.current = STAFF_CALLER;
});

describe('staff add / edit / remove', () => {
  it('add → the member card serves it; edit → the card changes; remove → gone', async () => {
    const a = await json(await add({ ...HOME, placement: 'home' }));
    expect(a).toMatchObject({ status: 201, body: { sponsor: {
      name: 'ריצה פלוס', tagline: 'נותני החסות לעונה', link: 'https://example.com', logoUrl: 'https://cdn.example.com/l.png',
      placement: 'home', eventId: null, activeFrom: null, activeUntil: null, sortOrder: 0, live: true,
    } } });
    const id = a.body.sponsor.id as string;
    expect(db.tables.sponsors[0]).toMatchObject({ created_by: STAFF });
    expect(await memberHome()).toEqual([{ id, name: 'ריצה פלוס', tagline: 'נותני החסות לעונה', logoUrl: 'https://cdn.example.com/l.png', link: 'https://example.com' }]);

    const e = await json(await edit(id, { tagline: null, activeUntil: '2026-12-01' }));
    expect(e).toMatchObject({ status: 200, body: { sponsor: { id, name: 'ריצה פלוס', tagline: null, activeUntil: '2026-12-01', live: false } } });
    expect(await memberHome()).toEqual([]);
    expect((await json(await list())).body.sponsors.map((s: { id: string }) => s.id)).toEqual([id]);

    expect((await remove(id)).status).toBe(204);
    expect(db.tables.sponsors).toEqual([]);
    expect((await remove(id)).status).toBe(404);
  });

  it('an event sponsor needs a real event; moving it home drops the event', async () => {
    expect(await json(await add({ name: 'מים', placement: 'event' }))).toMatchObject({ status: 400, body: { fields: ['eventId'] } });
    expect(await json(await add({ name: 'מים', placement: 'event', eventId: uid() }))).toMatchObject({ status: 400, body: { code: 'unknown_event' } });
    expect(await json(await add({ name: 'מים', placement: 'home', eventId: EVENT }))).toMatchObject({ status: 400, body: { fields: ['eventId'] } });
    const a = await json(await add({ name: 'מים', placement: 'event', eventId: EVENT, sortOrder: 2 }));
    expect(a.body.sponsor).toMatchObject({ placement: 'event', eventId: EVENT, sortOrder: 2 });
    const e = await json(await edit(a.body.sponsor.id, { placement: 'home' }));
    expect(e.body.sponsor).toMatchObject({ placement: 'home', eventId: null });
  });

  it('400 names every bad field; nothing is written', async () => {
    const bad = async (b: unknown) => (await json(await add(b)));
    expect((await bad({ placement: 'home' })).body.fields).toEqual(['name']);
    expect((await bad({ name: 'x' })).body.fields).toEqual(['placement']);
    expect((await bad({ name: 'א'.repeat(121), placement: 'feed', link: 'http://x.com', logoUrl: 'javascript:alert(1)', tagline: 'א'.repeat(201), activeFrom: '2026-02-31', sortOrder: 1.5 })).body.fields.sort())
      .toEqual(['activeFrom', 'link', 'logoUrl', 'name', 'placement', 'sortOrder', 'tagline']);
    expect((await bad({ name: 'x', placement: 'home', activeFrom: '2026-12-20', activeUntil: '2026-12-01' })).body.fields).toEqual(['activeUntil']);
    expect((await bad([1])).status).toBe(400);
    expect((await bad(null)).status).toBe(400);
    expect(db.tables.sponsors).toEqual([]);
    const id = (await json(await add({ name: 'x', placement: 'home' }))).body.sponsor.id;
    expect(await json(await edit(id, { name: '  ' }))).toMatchObject({ status: 400, body: { fields: ['name'] } });
    expect(db.tables.sponsors[0].name).toBe('x');
  });
});

describe('gates', () => {
  it('no session 401; a member 403 on every verb — there is no member write', async () => {
    const id = (await json(await add({ name: 'x', placement: 'home' }))).body.sponsor.id;
    caller.current = null;
    for (const r of [await list(), await add({ name: 'y', placement: 'home' }), await edit(id, { name: 'y' }), await remove(id)]) expect(r.status).toBe(401);
    caller.current = RUNNER_CALLER;
    for (const r of [await list(), await add({ name: 'y', placement: 'home' }), await edit(id, { name: 'y' }), await remove(id)]) {
      expect(await json(r)).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    }
    expect(db.tables.sponsors).toHaveLength(1);
    expect(db.tables.sponsors[0].name).toBe('x');
  });

  it('view-as never writes (the list still reads)', async () => {
    const id = (await json(await add({ name: 'x', placement: 'home' }))).body.sponsor.id;
    caller.current = { ...STAFF_CALLER, viewingAsBy: uid() };
    for (const r of [await add({ name: 'y', placement: 'home' }), await edit(id, { name: 'y' }), await remove(id)]) {
      expect(await json(r)).toMatchObject({ status: 403, body: { code: 'view_as' } });
    }
    expect((await list()).status).toBe(200);
    expect(db.tables.sponsors).toHaveLength(1);
  });

  it('flag off → 404 feature_off; unknown / malformed id → 404; before 412 → 503', async () => {
    flagOn.current = false;
    expect(await json(await add({ name: 'x', placement: 'home' }))).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    expect((await list()).status).toBe(404);
    flagOn.current = true;
    expect((await edit(uid(), { name: 'y' })).status).toBe(404);
    expect((await edit('nope', { name: 'y' })).status).toBe(404);
    makeDb(false);
    expect(await json(await list())).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect((await add({ name: 'x', placement: 'home' })).status).toBe(503);
    expect((await remove(uid())).status).toBe(503);
  });
});

describe('validSponsorWrite', () => {
  it('a PATCH keeps what it does not name', () => {
    const base = { name: 'x', tagline: 't', logo_url: null, link: 'https://a.com', placement: 'home' as const, event_id: null, active_from: null, active_until: null, sort_order: 3 };
    expect(validSponsorWrite({ sortOrder: 1 }, base)).toEqual({ ok: true, value: { ...base, sort_order: 1 } });
    expect(validSponsorWrite({ link: '' }, base)).toEqual({ ok: true, value: { ...base, link: null } });
  });
});
