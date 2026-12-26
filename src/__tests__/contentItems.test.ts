import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eventRowFor, mayPublishTo, parseContentInput } from '@/lib/content/items';

/**
 * Roi 12.12 item 12 — POST/GET /api/content/items: staff + academy manager gate (a manager who
 * isn't staff: academy audience only), flag-off 404, validation, the club calendar mirror, and
 * the clean answers before migration 407.
 */
type Row = Record<string, unknown>;
let caller: Record<string, unknown> | null = null;
let flagOn = true;
let missing = false;
/** Inserts into this table fail. */
let insertFails = '';
let tables: Record<string, Row[]> = {};
const inserted: Array<{ table: string; row: Row }> = [];
let lastFilters: Array<[string, unknown]> = [];

const missingErr = { code: '42P01', message: 'relation "content_items" does not exist' };
function builder(table: string) {
  const filters: Array<[string, unknown]> = [];
  let pending: Row | null = null;
  const b: Record<string, unknown> = {};
  const rows = () => (tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
  const err = () => (table === 'content_items' && missing ? missingErr : null);
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push([c, v]); lastFilters = filters; return b; };
  b.order = () => b;
  b.limit = () => b;
  b.insert = (row: Row) => { pending = { id: `${table}-${inserted.length + 1}`, created_at: 'now', ...row }; return b; };
  b.delete = () => ({ eq: async (c: string, v: unknown) => { tables[table] = (tables[table] || []).filter((r) => r[c] !== v); return { error: null }; } });
  b.update = (patch: Row) => { pending = { ...(tables[table]?.[0] ?? {}), ...patch, __update: true }; return b; };
  b.single = () => {
    if (err()) return Promise.resolve({ data: null, error: err() });
    if (insertFails === table) return Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } });
    if (pending && !pending.__update) { inserted.push({ table, row: pending }); (tables[table] ||= []).push(pending); }
    if (pending?.__update) { const row = (tables[table] || []).find((r) => filters.every(([c, v]) => r[c] === v)); if (row) Object.assign(row, pending); delete row?.__update; return Promise.resolve({ data: row, error: null }); }
    return Promise.resolve({ data: pending, error: null });
  };
  b.maybeSingle = () => Promise.resolve({ data: rows()[0] ?? null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve(err() ? { data: null, error: err() } : { data: rows(), error: null }).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => caller ? { denied: null, caller } : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null },
}));
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: flagOn ? [{ feature: 'content_items', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false }),
}));
vi.mock('@/lib/cache/shared', () => ({ invalidateShared: () => {}, SHARED_TAGS: { events: 'events' } }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));

const staff = { isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'], athleteId: 'dan' };
const manager = { isStaff: false, isSuperUser: false, role: 'academy_manager', roles: ['academy_manager'], athleteId: 'roi' };
const runner = { isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'], athleteId: 'r' };

beforeEach(() => {
  caller = staff; flagOn = true; missing = false; insertFails = ''; inserted.length = 0;
  tables = { groups: [{ id: 'g1', coach_id: 'c1' }], content_items: [], events: [] };
});
const req = (method: string, body?: unknown, qs = '') => new Request(`http://x/api/content/items${qs}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const route = () => import('@/app/api/content/items/route');

describe('pure rules', () => {
  it('validates kinds, dates, links and pack audience', () => {
    expect(parseContentInput({ kind: 'zoom', title: 'זום', date: '2026-12-20' })).toEqual({ ok: false, error: 'link is required for a zoom' });
    expect(parseContentInput({ kind: 'event', title: 'x' }).ok).toBe(false);
    expect(parseContentInput({ kind: 'content', title: 'x', link: 'http://a' }).ok).toBe(false);
    expect(parseContentInput({ kind: 'content', title: 'x', audience: 'pack' }).ok).toBe(false);
    expect(parseContentInput({ kind: 'content', title: 'מאמר', audience: 'pack', packId: 'g1' })).toMatchObject({ ok: true, input: { audience: 'pack', packId: 'g1', date: null } });
  });
  it('the manager aims at the academy only', () => {
    expect(mayPublishTo({ isStaff: false, isManager: true }, 'academy')).toBe(true);
    expect(mayPublishTo({ isStaff: false, isManager: true }, 'club')).toBe(false);
    expect(mayPublishTo({ isStaff: true, isManager: false }, 'pack')).toBe(true);
  });
  it('only a club-wide event / zoom reaches the calendar', () => {
    const base = { title: 't', body: null, date: '2026-12-20', startTime: '19:00', link: 'https://zoom.us/j/1', packId: null };
    expect(eventRowFor({ ...base, kind: 'zoom', audience: 'club' })).toMatchObject({ kind: 'zoom', location: 'Zoom', website: 'https://zoom.us/j/1' });
    expect(eventRowFor({ ...base, kind: 'zoom', audience: 'academy' })).toBeNull();
    expect(eventRowFor({ ...base, kind: 'content', audience: 'club' })).toBeNull();
  });
});

describe('/api/content/items', () => {
  it('401 without a session, 403 for a runner', async () => {
    const { GET, POST } = await route();
    caller = null;
    expect((await GET(req('GET'))).status).toBe(401);
    caller = runner;
    expect((await POST(req('POST', { kind: 'content', title: 'x' }))).status).toBe(403);
  });
  it('404 while the flag is off', async () => {
    flagOn = false;
    expect((await (await route()).GET(req('GET'))).status).toBe(404);
  });
  it('staff creates a club zoom: item + calendar event', async () => {
    const res = await (await route()).POST(req('POST', { kind: 'zoom', title: 'זום מקצועי', date: '2026-12-20', startTime: '20:30', link: 'https://zoom.us/j/1', audience: 'club' }));
    expect(res.status).toBe(201);
    const { item } = await res.json();
    expect(item).toMatchObject({ kind: 'zoom', audience: 'club', startTime: '20:30', eventId: 'events-1', createdBy: 'dan' });
    expect(inserted.map((i) => i.table)).toEqual(['events', 'content_items']);
    expect(tables.content_items[0].event_id).toBe('events-1');
  });
  it.each(['event', 'zoom'])('a club %s: the calendar or the item not saved is an error, and nothing is left of either', async (kind) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { POST } = await route();
    const post = () => POST(req('POST', { kind, title: 'x', date: '2026-12-20', link: 'https://zoom.us/j/1', audience: 'club' }));
    for (const table of ['events', 'content_items']) {
      insertFails = table;
      expect((await post()).status, table).toBe(500);
      expect([tables.events, tables.content_items], table).toEqual([[], []]);
    }
    insertFails = ''; missing = true;
    expect((await post()).status).toBe(503);
    expect(tables.events).toEqual([]);
  });
  it('an academy event needs no calendar: saved when the calendar is down', async () => {
    insertFails = 'events';
    const res = await (await route()).POST(req('POST', { kind: 'event', title: 'x', date: '2026-12-20', audience: 'academy' }));
    expect(res.status).toBe(201);
    expect((await res.json()).item.eventId).toBeNull();
  });
  it('manager: academy yes, club 403, and reads the academy only', async () => {
    caller = manager;
    const { GET, POST } = await route();
    expect((await POST(req('POST', { kind: 'content', title: 'x', audience: 'club' }))).status).toBe(403);
    expect((await POST(req('POST', { kind: 'content', title: 'x', audience: 'academy' }))).status).toBe(201);
    await GET(req('GET', undefined, '?audience=club'));
    expect(lastFilters).toContainEqual(['audience', 'academy']);
  });
  it('unknown pack 404; bad body 400', async () => {
    const { POST } = await route();
    expect((await POST(req('POST', { kind: 'content', title: 'x', audience: 'pack', packId: 'nope' }))).status).toBe(404);
    expect((await POST(req('POST', { kind: 'nope', title: 'x' }))).status).toBe(400);
  });
  it('before migration 407: GET available:false, POST 503', async () => {
    missing = true;
    const { GET, POST } = await route();
    expect(await (await GET(req('GET'))).json()).toEqual({ available: false, items: [] });
    expect((await POST(req('POST', { kind: 'content', title: 'x' }))).status).toBe(503);
  });
});
