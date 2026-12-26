import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * R5 (`native_feed_levels_staff`, off): the feed by academy level, for staff only. GET /api/groups lists the levels
 * (`academyBands`) and GET /api/feed?squad=band:<id|none> reads one. The real handlers over a fake database that filters.
 */
const L4 = 'aaaaaaaa-0000-4000-8000-000000000004';
const L5 = 'aaaaaaaa-0000-4000-8000-000000000005';
const L6 = 'aaaaaaaa-0000-4000-8000-000000000006';
const CLOSED = 'aaaaaaaa-0000-4000-8000-000000000009';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FOUR = id(1), FIVE = id(2), NO_LEVEL_NOW = id(3), CLUB = id(4), LEFT = id(5), WAITING = id(6), TESTER = id(7), COACH = id(20);

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, fail: new Set<string>(), reads: [] as string[], user: null as unknown }));

function builder(table: string) {
  let rows = [...(h.tables[table] || [])];
  let single = false;
  h.reads.push(table);
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'or', 'order', 'lt', 'gte', 'contains', 'returns', 'limit', 'range']) b[m] = () => b;
  b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return b; };
  b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
  b.is = (k: string, v: unknown) => { rows = rows.filter((r) => (r[k] ?? null) === v); return b; };
  b.not = (k: string) => { rows = rows.filter((r) => r[k] != null); return b; };
  b.maybeSingle = b.single = () => { single = true; return b; };
  b.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(h.fail.has(table)
    ? { data: null, error: { message: 'down' } }
    : { data: single ? rows[0] ?? null : rows, error: null }).then(ok, no);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: builder }) }));
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: h.user }),
  authError: () => new Response(null, { status: 401 }),
}));
vi.mock('@/lib/feed/context', () => ({ loadFeedContext: async () => ({}) }));
vi.mock('@/lib/feed/project', () => ({ FEED_SELECT: '*', projectFeedItem: (r: Row) => ({ id: r.id, who: r.author_athlete_id }) }));
vi.mock('@/lib/activities/strength-feed', () => ({
  strengthActivityIds: () => [],
  loadStrength: async () => ({ viewerHasFlag: false, setsById: new Map(), extrasById: new Map() }),
  applyStrength: (items: unknown[]) => items,
}));

const groups = await import('@/app/api/groups/route');
const feed = await import('@/app/api/feed/route');
const { parseSquadParam } = await import('@/lib/feed/squad-filter');

const person = (pid: string, extra: Row = {}): Row => ({
  id: pid, name: pid, status: 'active', approved: true, is_academy: false, academy_band_id: null, group_id: 'g1',
  is_test_account: false, is_youth: false, role: 'runner', extra_roles: [], ...extra,
});
const as = (athleteId: string, isStaff = false) => {
  h.user = { athleteId, isStaff, isSuperUser: false, role: isStaff ? 'coach' : 'runner', roles: [isStaff ? 'coach' : 'runner'], groupId: 'g1' };
};
const flag = (enabled: boolean) => { h.tables.feature_enablements = [{ feature: 'native_feed_levels_staff', scope_type: 'club', scope_id: '*', enabled }]; };

let n = 0;
/** A new `coach_id` is a new memo entry; the same one reads the kept answer. */
const list = async (key = `k${n++}`) => (await groups.GET(new Request(`http://x/api/groups?coach_id=${key}`))).json();
const read = (level: string) => feed.GET(new Request(`http://x/api/feed?squad=band:${level}`));
const authors = async (level: string) => {
  const res = await read(level);
  expect(res.status).toBe(200);
  return ((await res.json()).items as Array<{ who: string }>).map((i) => i.who).sort();
};

beforeEach(() => {
  h.fail.clear();
  h.reads.length = 0;
  h.tables = {
    athletes: [
      person(FOUR, { is_academy: true, academy_band_id: L4 }), person(FIVE, { is_academy: true, academy_band_id: L5 }),
      person(NO_LEVEL_NOW, { is_academy: true, academy_band_id: CLOSED }), person(CLUB, { academy_band_id: L4 }),
      person(LEFT, { is_academy: true, academy_band_id: L4, status: 'removed' }),
      person(WAITING, { is_academy: true, academy_band_id: L4, approved: false }),
      person(TESTER, { is_academy: true, academy_band_id: L6, is_test_account: true }),
      person(COACH, { role: 'coach' }),
    ],
    academy_bands: [
      { id: L5, band_number: 5, name: 'five', active: true }, { id: L4, band_number: 4, name: 'four', active: true },
      { id: L6, band_number: 6, name: 'six', active: true }, { id: CLOSED, band_number: 9, name: 'nine', active: false },
    ],
    groups: [],
  };
  h.tables.feed_items = [FOUR, FIVE, NO_LEVEL_NOW, CLUB, LEFT, WAITING].map((a, i) => ({
    id: id(100 + i), type: 'activity', author_athlete_id: a, occurred_at: `2026-12-20T0${i}:00:00Z`, deleted_at: null, payload: {},
  }));
  flag(true);
  as(COACH, true);
});

describe('GET /api/groups: academyBands', () => {
  it('staff get the levels somebody is in, by number, "no level" last; a test account makes none appear', async () => {
    const body = await list();
    expect(body.academyBands).toEqual([
      { id: L4, bandNumber: 4, name: 'four' }, { id: L5, bandNumber: 5, name: 'five' }, { id: 'none', bandNumber: null, name: null },
    ]);
    expectIosContract('groups', body);
  });

  it('a trainee and a member get nothing, also with the switch on and from the kept answer', async () => {
    expect(await list('kept')).toHaveProperty('academyBands');
    h.reads.length = 0;
    for (const who of [FOUR, CLUB]) {
      as(who);
      expect(await list('kept')).not.toHaveProperty('academyBands');
      expect(await list()).not.toHaveProperty('academyBands');
    }
    expect(h.reads).not.toContain('academy_bands');
  });

  it('off, or not read, leaves the list as it was', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.fail.add('academy_bands');
    expect(await list()).not.toHaveProperty('academyBands');
    h.fail.clear();
    for (const rows of [() => flag(false), () => { h.tables.feature_enablements = []; }]) {
      rows();
      const body = await list();
      expect(body).not.toHaveProperty('academyBands');
      expect(body).toHaveProperty('academyCount');
    }
    expect(h.reads.filter((t) => t === 'academy_bands')).toHaveLength(1);
  });
});

describe('GET /api/feed?squad=band:', () => {
  it('staff read one level: its trainees of now and nobody else', async () => {
    expect(await authors(L4)).toEqual([FOUR]);
    expect(await authors(L5)).toEqual([FIVE]);
    expect(await authors('none')).toEqual([NO_LEVEL_NOW]);
    expect(await authors(CLOSED)).toEqual([]);
  });

  it('a trainee is refused, and so is staff while it is off: never the whole club', async () => {
    as(FOUR);
    expect((await read(L4)).status).toBe(403);
    as(COACH, true);
    flag(false);
    const res = await read(L4);
    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty('items');
  });

  it('a read that failed is an error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.fail.add('academy_bands');
    expect((await read(L4)).status).toBe(500);
  });

  it('the parse takes a level id or "none"', () => {
    expect(parseSquadParam(`band:${L4}`)).toEqual({ kind: 'band', bandId: L4 });
    expect(parseSquadParam('band:none')).toEqual({ kind: 'band', bandId: 'none' });
    expect(parseSquadParam('band:4')).toBeNull();
  });
});
