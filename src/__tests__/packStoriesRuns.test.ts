import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** GET /api/pack-stories follows the setting of each run (lib/feed/only-me). */
type Row = Record<string, unknown>;
const DAY = '2026-12-15';
const world = { runs: [] as Row[], items: [] as Row[], marksFail: false, tables: [] as string[] };
const cut = vi.hoisted(() => ({ asked: [] as string[] }));

/** Filters by eq / in / the day, and never answers more than 1,000 rows, as the database does. */
function fakeDb() {
  return {
    from(table: string) {
      world.tables.push(table);
      const people = [...new Set(world.runs.map((r) => String(r.athlete_id)))];
      let rows: Row[] = table === 'athlete_activities' ? [...world.runs] : table === 'feed_items' ? [...world.items]
        : table === 'athletes' ? people.map((id) => ({ id, name: `Runner ${id}`, group_id: null })) : [];
      let span: [number, number] = [0, 999];
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'or', 'order', 'not', 'is', 'limit']) b[m] = () => b;
      b.eq = (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return b; };
      b.in = (col: string, ids: string[]) => { rows = rows.filter((r) => ids.includes(String(r[col]))); return b; };
      b.gte = (col: string, v: string) => { rows = rows.filter((r) => String(r[col]) >= v); return b; };
      b.lt = (col: string, v: string) => { rows = rows.filter((r) => String(r[col]) < v); return b; };
      b.range = (from: number, to: number) => { span = [from, Math.min(to, from + 999)]; return b; };
      b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(
        table === 'feed_items' && world.marksFail ? { data: null, error: { message: 'not read' } } : { data: rows.slice(span[0], span[1] + 1), error: null },
      ).then(ok, bad);
      return b;
    },
  } as never;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'boss', isStaff: true, isSuperUser: true } }) }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));
vi.mock('@/lib/share/mask-server', () => ({ readRunsHidden: async () => new Map() }));
vi.mock('@/lib/share/picture-route', () => ({ loadPictureLine: async (_db: unknown, runs: Array<{ id: string }>) => { cut.asked = runs.map((r) => r.id); return null; } }));

const run = (id: string, athlete: string, time: string): Row => ({
  id, athlete_id: athlete, start_time: `${DAY}T${time}+00:00`, distance: 10_000, duration: 3000, average_pace: 300, average_hr: null, laps: null,
  gps_points: [{ lat: 33, lng: 33 }, { lat: 33.01, lng: 33 }],
});
const card = (r: Row, visibility = 'private'): Row => ({
  id: `f-${r.id}`, activity_id: r.id, author_athlete_id: r.athlete_id, visibility,
  athlete_activities: { athlete_id: r.athlete_id, start_time: r.start_time, distance: r.distance, duration: r.duration },
});
const get = async () => {
  const { GET } = await import('@/app/api/pack-stories/route');
  const res = await GET(new Request(`http://localhost/api/pack-stories?date=${DAY}`));
  const body = await res.json();
  return { status: res.status, body, ids: ((body.runs ?? []) as Array<{ id: string }>).map((r) => r.id).sort() };
};

const A = run('a', 'one', '06:00:00');
const COPY = run('a2', 'one', '06:01:30');
const EVENING = run('a3', 'one', '19:00:00');
const B = run('b', 'two', '06:00:00');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(world, { runs: [A, B], items: [], marksFail: false, tables: [] });
  cut.asked = [];
});
afterEach(() => { vi.restoreAllMocks(); });

describe('GET /api/pack-stories and the setting of a run', () => {
  it('an ordinary day: every run is listed', async () => {
    world.items = [card(A, 'club'), card(B, 'club')];
    const { status, ids } = await get();
    expect(status).toBe(200);
    expect(ids).toEqual(['a', 'b']);
    expect(cut.asked).toEqual(['a', 'b']);
  });

  it('a marked run is not listed and its line is not asked for; a run of another runner at the same time stays', async () => {
    world.items = [card(A), card(B, 'club')];
    const { status, ids, body } = await get();
    expect(status).toBe(200);
    expect(ids).toEqual(['b']);
    expect(cut.asked).toEqual(['b']);
    expect(JSON.stringify(body)).not.toContain('Runner one');
  });

  it('its second copy goes with it, and the same runner\'s other run that day stays', async () => {
    world.runs = [A, COPY, EVENING, B];
    world.items = [card(A), card(COPY, 'club')];
    expect((await get()).ids).toEqual(['a3', 'b']);
  });

  it('a mark past the first 1,000 counts', async () => {
    const old = Array.from({ length: 1000 }, (_, i) => card({ ...run(`old${i}`, 'one', '06:00:00'), start_time: '2025-01-01T06:00:00+00:00' }));
    world.items = [...old, card(A)];
    expect((await get()).ids).toEqual(['b']);
  });

  it('a mark counts on a day with more than 100 runners', async () => {
    const many = Array.from({ length: 130 }, (_, i) => run(`m${i}`, `p${i}`, '06:00:00'));
    world.runs = many;
    world.items = [card(many[3]), card(many[125])];
    const { ids } = await get();
    expect(ids).toHaveLength(128);
    expect(ids).not.toContain('m3');
    expect(ids).not.toContain('m125');
  });

  it('the settings were not read: 500 and no runs', async () => {
    world.marksFail = true;
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).toEqual({ error: 'Failed to load the session' });
    expect(cut.asked).toEqual([]);
  });

  it('a day with no runs: nothing is asked about settings', async () => {
    world.runs = [];
    const { status, ids } = await get();
    expect(status).toBe(200);
    expect(ids).toEqual([]);
    expect(world.tables).not.toContain('feed_items');
  });
});
