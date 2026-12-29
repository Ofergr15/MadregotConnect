import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';

/**
 * The pack's evening map (R52, switch native_pack_evening_map). One test or more for each of the owner's conditions; the table is
 * design/patrick/EVENING-MAP-PROOF.md on ops-plan. The runs are made up, in open sea, with streets, bends and a watch's noise.
 */
type Row = Record<string, unknown>;
type P = { lat: number; lng: number };
const db: Record<string, Row[]> = {};
const missing = new Set<string>();
const failing = new Set<string>();
let reads: Array<{ table: string; select: string; filters: string[]; rows: number }> = [];
let writes: string[] = [];
let noInsert = '';
/** What the names said at the moment the lines were written. */
let goneThen: unknown[] = [];
let caller: Row | null = null;
let flagOn = true;

/** PostgREST as the code uses it, with the project's 1,000-row cap and the primary keys of migration 469. */
function from(table: string) {
  const tests: Array<(r: Row) => boolean> = [];
  const filters: string[] = [];
  let select = '';
  let range: [number, number] = [0, 999];
  let act: null | (() => { data: unknown; error: unknown }) = null;
  const all = () => (db[table] ??= []);
  const hit = () => all().filter((r) => tests.every((t) => t(r)));
  const add = (name: string, col: string, t: (r: Row) => boolean) => { filters.push(`${name}:${col}`); tests.push(t); return b; };
  const b: Row = {};
  b.select = (s: string) => { select = s; return b; };
  b.eq = (c: string, v: unknown) => add('eq', c, (r) => r[c] === v);
  b.in = (c: string, v: unknown[]) => add('in', c, (r) => v.includes(r[c]));
  b.gte = (c: string, v: string) => add('gte', c, (r) => String(r[c]) >= v);
  b.lte = (c: string, v: string) => add('lte', c, (r) => String(r[c]) <= v);
  b.lt = (c: string, v: string) => add('lt', c, (r) => String(r[c]) < v);
  b.order = () => b;
  b.limit = (n: number) => { range = [0, n - 1]; return b; };
  b.range = (a: number, z: number) => { range = [a, z]; return b; };
  b.delete = () => { act = () => { const go = new Set(hit()); db[table] = all().filter((r) => !go.has(r)); writes.push(table); return { data: null, error: null }; }; return b; };
  b.update = (patch: Row) => { act = () => { for (const x of hit()) Object.assign(x, patch); writes.push(table); return { data: null, error: null }; }; return b; };
  b.insert = (rows: Row[]) => { act = () => {
    if (table === 'evening_map_lines') goneThen = (db.evening_map_people ?? []).map((x) => x.gone);
    if (noInsert === table) return { data: null, error: { code: '57014' } };
    const same = (x: Row, y: Row) => (table === 'evening_map_people' ? x.athlete_id === y.athlete_id && x.evening === y.evening : x.activity_id === y.activity_id);
    if (rows.some((n) => all().some((x) => same(x, n)))) return { data: null, error: { code: '23505' } };
    writes.push(table);
    all().push(...rows.map((r) => JSON.parse(JSON.stringify(r)) as Row));
    return { data: null, error: null };
  }; return b; };
  b.upsert = (rows: Row[]) => { act = () => {
    for (const r of rows) {
      const old = all().find((x) => x.athlete_id === r.athlete_id && x.cell_row === r.cell_row && x.cell_col === r.cell_col);
      if (old) Object.assign(old, r); else all().push({ ...r });
    }
    return { data: null, error: null };
  }; return b; };
  b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
    const run = () => {
      if (missing.has(table)) return { data: null, error: { code: 'PGRST205' } };
      if (failing.has(table)) return { data: null, error: { code: '57014' } };
      if (act) return act();
      const rows = hit().slice(range[0], Math.min(range[1] + 1, range[0] + 1000));
      reads.push({ table, select, filters, rows: rows.length });
      // The two columns that are taken out of the trace's JSON.
      const out = table === 'activity_streams' ? rows.map((r) => ({ activity_id: r.activity_id, t: (r.series as Row).t, d: (r.series as Row).d })) : rows;
      return { data: out, error: null };
    };
    return Promise.resolve(run()).then(ok, bad);
  };
  return b;
}
const client = { from } as never;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: null }),
}));
vi.mock('@/lib/features/server', () => ({
  readClubEnablementRows: async (keys: string[]) => ({
    rows: keys.filter((k) => (k === 'route_area_cut' ? areaOn : flagOn)).map((feature) => ({ feature, scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true })), failed: false,
  }),
}));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), COACH_ID: 'c1' }));
let areaOn = true;

const { CLUB_SCOPE_ID, FEATURES } = await import('@/lib/features/flags');
const { GET } = await import('@/app/api/packs/[id]/evening-map/route');
const { makeEveningMaps, isEveningMapTick } = await import('@/lib/evening-map/server');
const { forgetEveningMember, forgetEveningRun, purgeEveningMap, eveningAt } = await import('@/lib/evening-map/store');
const { AREA_R_M, AREA_SHIFT_M, clearHiddenAreas, loadRouteAreas, moved } = await import('@/lib/privacy/hidden-areas');
const { haversineM, trimRouteEnds } = await import('@/lib/privacy/route-ends');
const L = await import('@/lib/evening-map/lines');
const { isSteady } = await import('@/lib/evening-map/steady');

const PACK = '11111111-1111-4111-8111-111111111111';
const PACK2 = '22222222-2222-4222-8222-222222222222';
const SEA = { lat: 33.0, lng: 33.5 };
const M = 111_320;
const at = (p: P, north: number, east: number): P => ({ lat: p.lat + north / M, lng: p.lng + east / (M * Math.cos((p.lat * Math.PI) / 180)) });

let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const noise = (m: number) => (rnd() + rnd() + rnd() - 1.5) * m;

/** A recording through these corners (metres from `o`): a point every 8 to 16 m, wandering a few metres, with a bend in every street. */
function trace(o: P, ...corners: Array<[number, number]>): P[] {
  const out: P[] = [];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let d = 0; d < len; d += 8 + rnd() * 8) {
      const bend = Math.sin((d / len) * Math.PI) * 18;
      out.push(at(o, a[0] + ((b[0] - a[0]) * d) / len + noise(4) + bend, a[1] + ((b[1] - a[1]) * d) / len + noise(4) - bend));
    }
  }
  out.push(at(o, ...corners[corners.length - 1]));
  return out;
}
/** Out by one street and home by another. */
const loop = (home: P, size = 2000) => trace(home, [0, 0], [120, 300], [size * 0.6, 420], [size, 700], [size * 1.1, size * 0.6], [500, size * 0.7], [-150, 260], [0, 0]);
const lengthM = (l: P[]) => l.slice(1).reduce((s, p, i) => s + haversineM(l[i], p), 0);

const id = (n: number, kind = 0) => `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Homes 1 to 3 km apart. */
const HOMES = Array.from({ length: 9 }, (_, i) => at(SEA, (i % 3) * 2600 + i * 170, Math.floor(i / 3) * 2900 + i * 90));
const NAMES = ['אורי', 'בר', 'גיא', 'דקלה', 'הילה', 'ורד', 'זיו', 'חן', 'טל'];
const EVENING = '2026-12-29';
const NOW = new Date(`${EVENING}T19:40:00Z`); // 21:40 in Israel

function person(n: number, extra: Row = {}) {
  (db.athletes ??= []).push({
    id: id(n), name: NAMES[n], avatar_url: null, approved: true, birth_date: '1988-04-05', role: 'runner', extra_roles: null, is_youth: null, is_test_account: null,
    coach_id: 'c1', status: 'active', group_id: PACK, ...extra,
  });
}
let nextRun = 0;
function run(n: number, points: P[], extra: Row = {}): string {
  const runId = id(++nextRun, 7);
  const [a, z] = [points[0], points[points.length - 1]];
  (db.athlete_activities ??= []).push({
    id: runId, athlete_id: id(n), start_time: `${EVENING}T19:0${n}:00+00:00`, created_at: `${EVENING}T18:00:0${n}Z`, distance: lengthM(points), duration: 3000 + n * 71,
    activity_type: 'running', source: 'garmin', strava_private: null, gps_points: points, start_lat: a.lat, start_lng: a.lng, end_lat: z.lat, end_lng: z.lng, ...extra,
  });
  (db.feed_items ??= []).push({ activity_id: runId, visibility: 'club', group_id: PACK, deleted_at: null });
  return runId;
}
/** Two months of runs from one door, each starting where the watch first found itself. */
function history(n: number, home: P, times = 20) {
  for (let i = 0; i < times; i++) {
    const [a, z] = [at(home, noise(25), noise(25)), at(home, noise(25), noise(25))];
    (db.athlete_activities ??= []).push({
      id: id(++nextRun, 8), athlete_id: id(n), start_time: `2026-12-${String(1 + i).padStart(2, '0')}T06:00:00+00:00`, created_at: '2026-12-01T00:00:00Z', distance: 8000, duration: 2400,
      activity_type: i % 5 ? 'running' : 'cycling', start_lat: a.lat, start_lng: a.lng, end_lat: z.lat, end_lng: z.lng, gps_points: null,
    });
  }
}
/** `count` people, each with a loop from home this evening. */
function pack(count: number): string[] {
  return Array.from({ length: count }, (_, n) => { person(n); history(n, HOMES[n]); return run(n, loop(HOMES[n])); });
}
const as = (n: number | 'coach', extra: Row = {}) => {
  if (n === 'coach' && !db.athletes.some((a) => a.id === id(50))) person(50, { name: 'מאמן', group_id: null, role: 'coach' });
  caller = n === 'coach' ? { athleteId: id(50), isStaff: true, isSuperUser: false, role: 'coach', ...extra } : { athleteId: id(n), isStaff: false, isSuperUser: false, role: 'runner', ...extra };
};
/** Another server: nothing remembered. */
const again = () => clearHiddenAreas();
/** The watch's own trace of a run: a sample every 5 seconds at one pace, but for the stops [at this metre, this many seconds]. */
function traced(distance: number, seconds: number, ...stops: Array<[number, number]>) {
  const [t, d]: [number[], number[]] = [[], []];
  let wait = 0;
  for (let s = 0; s <= seconds; s += 5) {
    const m = (distance * s) / seconds;
    t.push(s + wait); d.push(Math.round(m));
    for (const [where, long] of stops) if (m <= where && where < (distance * (s + 5)) / seconds) {
      for (let k = 5; k <= long; k += 5) { t.push(s + wait + k); d.push(Math.round(m)); }
      wait += long;
    }
  }
  return { series: { t, d }, elapsed: t[t.length - 1] };
}
/** Every run of this evening that the test gave no trace of its own went on without a stop. */
function traceAll() {
  for (const r of db.athlete_activities ?? []) {
    if (!r.gps_points || (db.activity_streams ?? []).some((x) => x.activity_id === r.id)) continue;
    const { series, elapsed } = traced(r.distance as number, r.duration as number);
    if (r.elapsed_duration === undefined) r.elapsed_duration = elapsed;
    if (r.noTrace !== true) (db.activity_streams ??= []).push({ activity_id: r.id, series });
  }
}
const tick = () => { traceAll(); db.groups = [PACK, PACK2].map((g) => ({ id: g, coach_id: 'c1' })); return makeEveningMaps(client); };
const ask = async (packId = PACK) => GET(new Request(`https://x.app/api/packs/${packId}/evening-map`), { params: Promise.resolve({ id: packId }) });
interface Body { date: string; packId: string; asOf: string; showUntil: string; lines: P[][]; runners: Array<{ name: string; avatarUrl: null; km: number | null }> }
/** After the tick, as in life. */
const look = async (packId = PACK) => { await tick(); const res = await ask(packId); expect(res.status).toBe(200); return (await res.json()) as Body; };

/** Every place where anybody's recording of this evening starts or ends. */
const ends = (n?: number) => db.athlete_activities.filter((r) => String(r.start_time).startsWith(EVENING) && (n === undefined || r.athlete_id === id(n))).flatMap((r) => [
  { lat: r.start_lat as number, lng: r.start_lng as number }, { lat: r.end_lat as number, lng: r.end_lng as number }]);
/** One person's lines, as the server keeps them; the answer does not say whose they are. */
const kept = (n: number): P[][] => (db.evening_map_lines ?? []).filter((r) => r.athlete_id === id(n))
  .flatMap((r) => (r.lines as Array<Array<[number, number]>>).map((l) => l.map(([lat, lng]) => ({ lat, lng }))));
/** The nearest that a drawn line, not only its points, comes to a place. */
function nearest(lines: P[][], p: P): number {
  const k = M * Math.cos((p.lat * Math.PI) / 180);
  let best = Infinity;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const [ax, ay, bx, by] = [(l[i - 1].lng - p.lng) * k, (l[i - 1].lat - p.lat) * M, (l[i].lng - p.lng) * k, (l[i].lat - p.lat) * M];
    const [dx, dy] = [bx - ax, by - ay];
    const t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
/** 200 m inside the hole by the rule, less the rounding of a point to four digits and the cut corner between two of them. */
const SAFE_M = 188;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40));
  for (const k of Object.keys(db)) delete db[k];
  missing.clear(); failing.clear(); reads = []; writes = []; noInsert = ''; goneThen = []; seed = 7; nextRun = 0; flagOn = true; areaOn = true;
  again();
  caller = { athleteId: id(0), isStaff: false, isSuperUser: false, role: 'runner' };
});

describe('start and end areas are hidden', () => {
  it('a loop from home: no line comes near anybody\'s start or end, and there are lines', async () => {
    pack(6);
    const { lines } = await look();
    expect(lines.length).toBeGreaterThanOrEqual(6);
    for (const p of [...ends(), ...HOMES.slice(0, 6)]) expect(nearest(lines, p)).toBeGreaterThan(SAFE_M);
  });

  it('over 60 packs of made-up homes and streets, the same', async () => {
    for (let s = 1; s <= 60; s++) {
      for (const k of Object.keys(db)) delete db[k];
      seed = s * 7919; nextRun = 0; again();
      for (let n = 0; n < 4; n++) {
        const home = at(HOMES[n], noise(1500), noise(1500));
        person(n); history(n, home, 6);
        const out: Array<[number, number]> = [[0, 0]];
        for (let i = 0; i < 5; i++) out.push([out[i][0] + noise(2600), out[i][1] + noise(2600)]);
        run(n, trace(home, ...out, ...(s % 2 ? [[0, 0] as [number, number]] : [])));
      }
      await look();
      for (let n = 0; n < 4; n++) for (const p of ends(n)) expect(nearest(kept(n), p)).toBeGreaterThan(SAFE_M);
    }
  });

  it('a line that passes somebody else\'s door is whole there: a gap in it would say that somebody lives there', async () => {
    pack(5);
    const past = db.athlete_activities.find((r) => r.athlete_id === id(4) && r.gps_points) as { gps_points: P[] } & Row;
    const pts = trace(HOMES[1], [-1600, 900], [0, 0], [1700, -900]);
    Object.assign(past, { gps_points: pts, start_lat: pts[0].lat, start_lng: pts[0].lng, end_lat: pts[pts.length - 1].lat, end_lng: pts[pts.length - 1].lng, distance: 5000 });
    await look();
    expect(kept(4)).toHaveLength(1);
    expect(nearest(kept(4), HOMES[1])).toBeLessThan(40);
    expect(nearest(kept(1), HOMES[1])).toBeGreaterThan(SAFE_M);
  });

  it('only one person ran, or two or three: nothing at all, and the same answer', async () => {
    const bodies: string[] = [];
    for (const count of [0, 1, 2, 3]) {
      for (const k of Object.keys(db)) delete db[k];
      seed = 7; nextRun = 0; again();
      for (let n = 0; n < 5; n++) { person(n); history(n, HOMES[n]); if (n < count) run(n, loop(HOMES[n])); }
      bodies.push(JSON.stringify(await look()));
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0])).toMatchObject({ lines: [], runners: [] });
  });

  it('the map and the run\'s own page together: the searched area does not shrink, with older squares of neighbours all around', () => {
    for (let i = 0; i < 400; i++) {
      const home = at(SEA, rnd() * 40_000, rnd() * 40_000);
      const circle = moved('k'.repeat(40), `r${i}`, home); // what the page gives away
      const all = Array.from({ length: i % 5 }, (_, k) => ({ ...L.squareOf(at(home, noise(500), noise(500))), since: `2026-0${k + 1}` }));
      const middle = L.middleOf(L.pickSquare(circle, new Set(), all, 'x')); // what the map gives away
      // Every place that the page leaves possible (a start is up to 100 m from its group's place) is as possible after the map: 200 m inside.
      for (let a = 0; a < 24; a++) {
        const far = AREA_SHIFT_M + 100;
        expect(haversineM(at(circle, far * Math.cos(a), far * Math.sin(a)), middle)).toBeLessThan(L.HOLE_R_M - 200 + 3);
      }
      // And the map hides all that the page's circle hides.
      expect(haversineM(circle, middle) + AREA_R_M).toBeLessThan(L.HOLE_R_M);
    }
  });

  it('nothing is drawn that the run\'s own page hides: not its circle, not the 200 m off each end', async () => {
    const ids = pack(5);
    await look();
    for (let n = 0; n < 5; n++) {
      const row = db.athlete_activities.find((x) => x.id === ids[n]) as { gps_points: P[] };
      const circles = (await loadRouteAreas(client, { athleteId: id(8), isStaff: false }, [{ id: ids[n], athleteId: id(n) }])).of(ids[n]) as P[];
      expect(circles.length).toBeGreaterThan(0);
      for (const c of circles) expect(nearest(kept(n), c)).toBeGreaterThan(AREA_R_M);
      const shown = new Set(trimRouteEnds(row.gps_points)!);
      const off = row.gps_points.filter((p) => !shown.has(p));
      for (const p of off) expect(nearest(kept(n), p)).toBeGreaterThan(0.1);
      expect(haversineM(off[0], off[Math.floor(off.length / 2) - 1])).toBeLessThan(205);
    }
  });

  it('an older square of a neighbour does not move a hole that is there already', async () => {
    pack(4);
    await look();
    const mine = () => JSON.stringify(db.evening_map_squares.filter((q) => q.athlete_id === id(0)).map((q) => [q.cell_row, q.cell_col]).sort());
    const before = mine();
    const own = db.evening_map_squares.find((q) => q.athlete_id === id(0))!;
    db.evening_map_squares.push({ athlete_id: id(8), cell_row: own.cell_row, cell_col: (own.cell_col as number) + 1, since: '2026-10-01T00:00:00Z', used_on: '2026-12-20' });
    const now = new Date(NOW.getTime() + 86_400_000);
    vi.setSystemTime(now); again();
    for (let n = 0; n < 4; n++) run(n, loop(HOMES[n]), { start_time: `2026-12-30T19:0${n}:00+00:00`, created_at: '2026-12-30T18:00:00Z' });
    expect((await look()).lines.length).toBeGreaterThan(3);
    expect(mine()).toBe(before);
  });

  it('runs that overlap: eight people from one corner leave one hole at most, not eight whose middle is the corner', async () => {
    const corner = at(SEA, 1300, 1400);
    for (let n = 0; n < 8; n++) {
      person(n); history(n, HOMES[n]);
      const start = at(corner, noise(25), noise(25));
      run(n, trace(start, [0, 0], [900, 200], [2600, 500 + n * 15], [2700, 1500], [700, 1300], [0, 0]));
    }
    const { lines } = await look();
    const drawnPeople = new Set(db.evening_map_lines.map((x) => x.athlete_id));
    expect(drawnPeople.size).toBeGreaterThanOrEqual(4);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const p of ends()) expect(nearest(lines, p)).toBeGreaterThan(SAFE_M);
    const near = new Set(db.evening_map_squares.filter((q) => haversineM(L.middleOf({ row: q.cell_row as number, col: q.cell_col as number }), corner) < 900).map((q) => `${q.cell_row}:${q.cell_col}`));
    expect(near.size).toBe(1);
  });

  it('a hole in the recording: both its sides are treated as ends, and it is not bridged', async () => {
    pack(4);
    const row = db.athlete_activities.find((r) => r.athlete_id === id(1) && r.gps_points) as { gps_points: P[] };
    // The watch was stopped at a friend's door in the middle and started again a kilometre on.
    const mid = Math.floor(row.gps_points.length * 0.45);
    const stop = row.gps_points[mid];
    let next = mid; while (haversineM(row.gps_points[next], stop) < 900) next++;
    const go = row.gps_points[next];
    row.gps_points.splice(mid + 1, next - mid - 1);
    const { lines } = await look();
    expect(lines.length).toBeGreaterThan(3);
    for (const p of [...ends(), stop, go]) expect(nearest(lines, p)).toBeGreaterThan(SAFE_M);
    for (const l of lines) for (let i = 1; i < l.length; i++) expect(haversineM(l[i - 1], l[i])).toBeLessThan(75);
  });

  it('a pause in the middle, at home, with the watch running: cut there too', async () => {
    pack(5); // the one who paused has no line now ("a stop…" below), and four others have
    const row = db.athlete_activities.find((r) => r.athlete_id === id(2) && r.gps_points) as { gps_points: P[] } & Row;
    const start = at(HOMES[2], 3000, 200);
    const home = Array.from({ length: 200 }, () => at(HOMES[2], noise(8), noise(8)));
    const pts = [...trace(start, [0, 0], [-1500, 60], [-3000, -200]), ...home, ...trace(HOMES[2], [0, 0], [300, 1500], [2600, 1700])];
    Object.assign(row, { gps_points: pts, start_lat: start.lat, start_lng: start.lng, end_lat: pts[pts.length - 1].lat, end_lng: pts[pts.length - 1].lng });
    const { lines } = await look();
    expect(lines.length).toBeGreaterThan(3);
    for (const p of [...ends(), HOMES[2]]) expect(nearest(lines, p)).toBeGreaterThan(SAFE_M);
    expect(kept(2)).toEqual([]);
  });

  it('a lost fix (0,0) and a run with one point draw nothing and break nothing', async () => {
    pack(5);
    const [a, b] = db.athlete_activities.filter((r) => r.gps_points) as Array<{ gps_points: P[] }>;
    a.gps_points.splice(40, 1, { lat: 0, lng: 0 });
    b.gps_points = b.gps_points.slice(0, 1);
    const { lines, runners } = await look();
    expect(runners).toHaveLength(5);
    expect(lines.flat().every((p) => p.lat > 32)).toBe(true);
    for (const p of ends()) expect(nearest(lines, p)).toBeGreaterThan(SAFE_M);
  });

  it('evenings compared: twelve evenings from one door, the first fix wandering, are one hole every time', async () => {
    pack(4);
    await look();
    const first = JSON.stringify(db.evening_map_squares.map((q) => [q.athlete_id, q.cell_row, q.cell_col]).sort());
    for (let day = 1; day <= 12; day++) {
      const now = new Date(NOW.getTime() + day * 86_400_000);
      vi.setSystemTime(now);
      again();
      const date = eveningAt(now).date;
      for (let n = 0; n < 4; n++) run(n, loop(at(HOMES[n], noise(60), noise(60))), { start_time: `${date}T19:0${n}:00+00:00`, created_at: `${date}T18:00:00Z` });
      expect((await look()).lines.length).toBeGreaterThan(3);
    }
    expect(JSON.stringify(db.evening_map_squares.map((q) => [q.athlete_id, q.cell_row, q.cell_col]).sort())).toBe(first);
  });

  it('a door whose first fix wanders 50 m keeps its square whenever the page\'s own circle stays', () => {
    let moves = 0; let same = 0; let changed = 0;
    for (let i = 0; i < 400; i++) {
      const door = at(SEA, rnd() * 40_000, rnd() * 40_000);
      const seen = (p: P) => moved('k'.repeat(40), `r${i}`, p);
      const all: Array<{ row: number; col: number; since: string }> = [];
      const first = L.squareKey(L.pickSquare(seen(door), new Set(), all, 'a'));
      for (let k = 0; k < 5; k++) {
        const c = seen(at(door, noise(25), noise(25)));
        // Over the edge of one of the circle's own cells of 1 km the page's circle jumps, and the map can only follow it.
        if (haversineM(c, seen(door)) > 55) { moves++; continue; }
        same++;
        expect(L.squareKey(L.pickSquare(c, new Set([first]), all, 'b'))).toBe(first);
        if (L.squareKey(L.squareOf(c)) !== first) changed++;
      }
    }
    expect(moves / (moves + same)).toBeLessThan(0.1);
    expect(changed).toBeGreaterThan(20);
  });

  it('`route_area_cut` off, or its setting missing: closed, and nothing is made or read', async () => {
    pack(5);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const close of [() => { areaOn = false; }, () => { areaOn = true; vi.stubEnv('ROUTE_AREA_KEY', ''); }]) {
      close(); again(); reads = [];
      expect(await tick()).toEqual({ made: 0, failed: 0 });
      const res = await ask();
      expect([res.status, (await res.json()).code]).toEqual([404, 'feature_off']);
      expect(reads).toEqual([]);
      expect(db.evening_map_people ?? []).toEqual([]);
    }
  });
});

describe('a stop in the middle, away from the usual places', () => {
  const nth = (n: number) => db.athlete_activities.find((r) => r.athlete_id === id(n) && r.gps_points) as { gps_points: P[]; distance: number; duration: number } & Row;
  /** Gives one person's run a trace with these stops. */
  const stopAt = (n: number, ...stops: Array<[number, number]>) => {
    const r = nth(n);
    const { series, elapsed } = traced(r.distance, r.duration, ...stops);
    r.elapsed_duration = elapsed;
    (db.activity_streams ??= []).push({ activity_id: r.id, series });
    return r;
  };
  const without = async (n: number) => {
    const { lines, runners } = await look();
    expect(runners.map((x) => x.name)).toContain(NAMES[n]);
    expect(runners).toHaveLength(6);
    expect(kept(n)).toEqual([]);
    expect(new Set(db.evening_map_lines.map((x) => x.athlete_id)).size).toBe(5);
    expect(lines.length).toBeGreaterThan(4);
    // Nothing in the answer says why.
    expect(Object.keys(runners[0]).sort()).toEqual(['avatarUrl', 'km', 'name']);
  };

  it('ten minutes at a door with the watch running: a name without a line', async () => {
    pack(6); stopAt(2, [3000, 600]);
    await without(2);
  });
  it('a watch that was stopped there and started again at the same place', async () => {
    pack(6);
    const r = nth(2);
    r.elapsed_duration = r.duration + 600; // the trace has no time in it for the stop
    await without(2);
    // The same with a trace that jumps over the ten minutes.
    for (const k of ['evening_map_lines', 'evening_map_people', 'evening_map_squares']) delete db[k];
    const s = (db.activity_streams.find((x) => x.activity_id === r.id)!.series as { t: number[] });
    s.t = s.t.map((x, i) => (i > s.t.length / 2 ? x + 600 : x));
    again();
    await without(2);
  });
  it('walking to and fro at one place: the distance goes on, the place does not', async () => {
    pack(6);
    const r = nth(2);
    const mid = Math.floor(r.gps_points.length / 2);
    const here = r.gps_points[mid];
    r.gps_points.splice(mid, 0, ...Array.from({ length: 40 }, (_, i) => at(here, i % 2 ? 0 : 20, noise(4))));
    r.distance = lengthM(r.gps_points);
    await without(2);
  });
  it('not known is not shown: no trace, half a trace, no whole time, a trace of another length, one that is out of order', async () => {
    const cases: Array<(r: ReturnType<typeof nth>) => void> = [
      (r) => { r.noTrace = true; },
      (r) => { const { series } = traced(r.distance, r.duration); db.activity_streams = [{ activity_id: r.id, series: { t: series.t.slice(0, 200), d: series.d.slice(0, 200) } }]; },
      (r) => { db.activity_streams = [{ activity_id: r.id, series: {} }]; },
      (r) => { r.elapsed_duration = null; },
      (r) => { db.activity_streams = [{ activity_id: r.id, series: traced(r.distance * 1.3, r.duration).series }]; },
      (r) => { const { series } = traced(r.distance, r.duration); series.d[300] = 0; db.activity_streams = [{ activity_id: r.id, series }]; },
    ];
    for (const spoil of cases) {
      for (const k of Object.keys(db)) delete db[k];
      nextRun = 0; again();
      pack(6); spoil(nth(2));
      await without(2);
    }
  });
  it('one run of two with a stop: none of this person\'s lines', async () => {
    pack(6); stopAt(2, [3000, 600]);
    run(2, loop(HOMES[2], 1500), { start_time: `${EVENING}T17:00:00+00:00` });
    await without(2);
  });
  it('a traffic light, and a wait at the start or the end, are not a stop', async () => {
    pack(6); stopAt(2, [20, 600], [3000, 30]);
    await look();
    expect(kept(2).length).toBeGreaterThan(0);
  });
  it('three who are known to have gone on, and three who are not: names only', async () => {
    pack(6);
    for (const n of [1, 2, 3]) stopAt(n, [3000, 90]);
    const body = await look();
    expect(body.runners).toHaveLength(6);
    expect(body.lines).toEqual([]);
    expect(db.evening_map_lines ?? []).toEqual([]);
  });
  it('the traces were not read: nothing is shown, and the next tick makes it', async () => {
    pack(6);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    failing.add('activity_streams');
    expect((await tick()).failed).toBe(1);
    expect(await (await ask()).json()).toMatchObject({ lines: [], runners: [] });
    failing.clear();
    expect((await look()).lines.length).toBeGreaterThan(5);
  });
  it('over 200 made-up runs: a stop of a minute or more anywhere away from the ends is found, whatever its place', () => {
    for (let i = 0; i < 200; i++) {
      const distance = 3000 + rnd() * 15_000;
      const seconds = distance * (0.22 + rnd() * 0.38); // 3:40 to 10:00 for a kilometre
      const points = trace(SEA, [0, 0], [distance * 0.7, 0], [distance * 0.7, distance * 0.3]);
      const whole = traced(distance, seconds);
      expect(isSteady({ distance, elapsed: whole.elapsed, points, trace: whole.series })).toBe(true);
      const one = traced(distance, seconds, [120 + rnd() * (distance - 260), 60 + Math.floor(rnd() * 900)]);
      expect(isSteady({ distance, elapsed: one.elapsed, points, trace: one.series })).toBe(false);
    }
  });
});

describe('two requests compared', () => {
  const later = (minutes: number) => { vi.setSystemTime(new Date(NOW.getTime() + minutes * 60_000)); again(); };

  it('another viewer, a coach, another server: the same answer', async () => {
    pack(5);
    const one = JSON.stringify(await look());
    for (const who of [1, 4, 'coach'] as const) { again(); as(who); expect(JSON.stringify(await look())).toBe(one); }
  });

  it('nothing before 21:30, and a request never makes the map', async () => {
    pack(5);
    later(-11);
    expect(await tick()).toEqual({ made: 0, failed: 0 });
    const early = JSON.stringify(await (await ask()).json());
    later(0);
    const unmade = await (await ask()).json() as Body;
    expect(JSON.stringify(unmade)).toBe(early);
    expect(unmade).toMatchObject({ lines: [], runners: [], asOf: '2026-12-29T21:30:00+02:00' });
    expect(db.evening_map_people ?? []).toEqual([]);
    expect([[21, 29], [21, 30], [21, 59], [22, 0]].map(([h, m]) => isEveningMapTick(h, m))).toEqual([false, true, true, false]);
  });

  it('nothing is added after it: a late sync, a second run, a run that is opened again, somebody new in the pack', async () => {
    const ids = pack(6);
    db.feed_items.find((x) => x.activity_id === ids[5])!.visibility = 'private';
    const before = await look();
    expect(before.runners).toHaveLength(5);
    db.feed_items.find((x) => x.activity_id === ids[5])!.visibility = 'club';
    run(0, loop(HOMES[0], 1500), { start_time: `${EVENING}T21:20:00+00:00`, created_at: `${EVENING}T19:31:00Z` });
    for (const n of [6, 7, 8]) { person(n); history(n, HOMES[n]); run(n, loop(HOMES[n])); }
    for (const m of [5, 60, 600]) { later(m); expect(await look()).toEqual(before); }
  });

  it('a better copy of a run that comes after 21:30 changes nothing', async () => {
    const ids = pack(5);
    const mine = db.athlete_activities.find((x) => x.id === ids[1])!;
    mine.source = 'strava';
    const before = await look();
    expect(before.lines.length).toBeGreaterThan(4);
    run(1, mine.gps_points as P[], { start_time: mine.start_time, distance: mine.distance, duration: mine.duration, source: 'garmin', created_at: `${EVENING}T19:35:00Z` });
    later(5);
    expect(await look()).toEqual(before);
  });

  it('somebody whose line was deleted does not enter another map, of this pack or of another', async () => {
    const ids = pack(5);
    await look();
    db.feed_items.find((x) => x.activity_id === ids[1])!.visibility = 'private';
    await forgetEveningRun(client, ids[1]);
    await look();
    db.feed_items.find((x) => x.activity_id === ids[1])!.visibility = 'club';
    const back = await look();
    expect(back.runners.map((x) => x.name)).not.toContain(NAMES[1]);
    expect(back.lines).toEqual([]);
    // Moves to a pack that has no map yet, with four others.
    db.athletes.find((x) => x.id === id(1))!.group_id = PACK2;
    for (const n of [5, 6, 7, 8]) { person(n, { group_id: PACK2 }); history(n, HOMES[n]); run(n, loop(HOMES[n])); }
    as(5);
    const other = await look(PACK2);
    expect(other.lines.length).toBeGreaterThan(3);
    expect(other.runners.map((x) => x.name)).toEqual([5, 6, 7, 8].map((n) => NAMES[n]));
    expect(kept(1)).toEqual([]);
  });

  it('an admin who looks as a member writes nothing', async () => {
    const ids = pack(6);
    await look();
    db.feed_items.find((x) => x.activity_id === ids[1])!.visibility = 'private';
    writes = [];
    as(0, { viewingAsBy: 'admin' });
    const res = await ask();
    expect((await res.json() as Body).lines).toEqual([]);
    expect(writes).toEqual([]);
  });

  for (const [what, go] of [
    ['deletes the run', (r: string) => { db.athlete_activities = db.athlete_activities.filter((x) => x.id !== r); db.evening_map_lines = db.evening_map_lines.filter((x) => x.activity_id !== r); }],
    ['marks it "only me"', (r: string) => { db.feed_items.find((x) => x.activity_id === r)!.visibility = 'private'; }],
    ['leaves the pack', () => { db.athletes.find((x) => x.id === id(1))!.group_id = PACK2; }],
  ] as const) {
    it(`somebody ${what}: the whole group's lines go, not one person's, and do not come back`, async () => {
      const ids = pack(6);
      expect((await look()).lines.length).toBeGreaterThan(5);
      go(ids[1]);
      const after = await look();
      expect(after.runners).toHaveLength(5);
      expect(after.lines).toEqual([]);
      expect(db.evening_map_lines.some((r) => r.athlete_id === id(1))).toBe(false);
      expect(db.evening_map_people.filter((r) => r.gone).map((r) => r.athlete_id)).toEqual([id(1)]);
      later(60);
      expect((await look()).lines).toEqual([]);
    });
  }

  it('blocking somebody takes the whole group off too, so blocking one by one tells nothing', async () => {
    pack(6);
    db.athlete_blocks = [{ blocker_athlete_id: id(0), blocked_athlete_id: id(3) }];
    const mine = await look();
    expect(mine.lines).toEqual([]);
    expect(mine.runners.map((r) => r.name)).not.toContain(NAMES[3]);
    as(3);
    expect((await look()).runners.map((r) => r.name)).not.toContain(NAMES[0]);
    as(1);
    expect((await look()).lines.length).toBeGreaterThan(5);
  });
});

describe('no name on a line, no time, no pace, no ranking', () => {
  it('the answer has these fields and no others', async () => {
    pack(6);
    const body = await look();
    expect(Object.keys(body).sort()).toEqual(['asOf', 'date', 'lines', 'packId', 'runners', 'showUntil']);
    for (const r of body.runners) expect(Object.keys(r).sort()).toEqual(['avatarUrl', 'km', 'name']);
    for (const p of body.lines.flat()) expect(Object.keys(p).sort()).toEqual(['lat', 'lng']);
    const text = JSON.stringify(body);
    for (const r of [...db.athletes, ...db.athlete_activities]) expect(text).not.toContain(String(r.id));
    // The only hours in it: 21:30, and 16:00 tomorrow.
    expect(text.match(/\d\d:\d\d:\d\d[+-]\d\d:\d\d/g)).toEqual(['21:30:00+02:00', '16:00:00+02:00']);
    expect(body).toMatchObject({ date: EVENING, asOf: '2026-12-29T21:30:00+02:00', showUntil: '2026-12-30T16:00:00+02:00' });
  });

  it('the order of the lines is by place, whoever ran them and whenever they came', async () => {
    pack(6);
    const one = await look();
    const starts = one.lines.map((l) => l[0].lat);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    for (const l of one.lines) expect(l[0].lat).toBeLessThanOrEqual(l[l.length - 1].lat);
    // The ids turned round: the circles are others (they hang on the runner), the rule for the order is the same.
    const flip = (v: unknown) => (/^0{8}-/.test(String(v)) ? id(5 - Number(String(v).slice(-12))) : v);
    for (const t of ['athletes', 'athlete_activities']) db[t] = db[t].map((r) => ({ ...r, ...(t === 'athletes' ? { id: flip(r.id) } : { athlete_id: flip(r.athlete_id) }) }));
    for (const t of ['evening_map_lines', 'evening_map_people', 'evening_map_squares']) delete db[t];
    again();
    const two = (await look()).lines.map((l) => l[0].lat);
    expect(two).toHaveLength(starts.length);
    expect(two).toEqual([...two].sort((x, y) => x - y));
  });

  it('no line is too long for anybody\'s kilometres', async () => {
    pack(5);
    person(5); history(5, HOMES[5]); run(5, loop(HOMES[5], 6500));
    const body = await look();
    const least = Math.min(...body.runners.map((r) => r.km!));
    expect(Math.max(...body.runners.map((r) => r.km!))).toBeGreaterThan(least * 2);
    for (const l of body.lines) expect((l.length - 1) * L.STEP_M).toBeLessThanOrEqual(least * 1000);
    for (const r of db.evening_map_lines) expect((r.lines as P[][]).reduce((s, l) => s + (l.length - 1) * L.STEP_M, 0)).toBeLessThanOrEqual(least * 1000);
  });

  it('a slow run and a fast one over the same streets are the same line: the spacing says no pace', () => {
    const way = trace(SEA, [0, 0], [1500, 300], [1600, 2200]);
    const dense = way.flatMap((p, i) => (way[i + 1] ? [p, { lat: (p.lat + way[i + 1].lat) / 2, lng: (p.lng + way[i + 1].lng) / 2 }] : [p]));
    const [a, b] = [L.drawn([way], []), L.drawn([dense], [])];
    expect(a[0].length).toBe(b[0].length);
    a[0].forEach((p, i) => expect(haversineM({ lat: p[0], lng: p[1] }, { lat: b[0][i][0], lng: b[0][i][1] })).toBeLessThan(16));
  });

  it('names are in the order of the alphabet, not of kilometres or of who came first', async () => {
    pack(6);
    const names = (await look()).runners.map((r) => r.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'he')));
  });
});

describe('who sees it', () => {
  it('switch off, and it is off by default: 404', async () => {
    pack(5); flagOn = false;
    const res = await ask();
    expect([res.status, (await res.json()).code]).toEqual([404, 'feature_off']);
    expect(FEATURES.native_pack_evening_map.defaultEnabled).toBe(false);
  });
  it('no pack, another pack, no such pack, not approved, signed out: nothing', async () => {
    pack(5);
    person(6, { group_id: null }); person(7, { group_id: PACK2 }); person(8, { approved: false });
    for (const n of [6, 7, 8]) { as(n); expect((await ask()).status).toBe(403); }
    as(0); expect((await ask(PACK2)).status).toBe(403);
    expect((await ask('nope')).status).toBe(403);
    caller = { ...caller, athleteId: null }; expect((await ask()).status).toBe(403);
    caller = null; expect((await ask()).status).toBe(401);
  });
  it('staff under 21, with no birth date, a test account, or with no member row: no map; not read: 503', async () => {
    pack(5);
    await tick();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    as('coach');
    const row = db.athletes.find((a) => a.id === id(50))!;
    expect((await ask()).status).toBe(200);
    for (const bad of [{ birth_date: '2006-06-06' }, { birth_date: null }, { is_youth: true }, { is_test_account: true }]) {
      const was = { ...row };
      Object.assign(row, bad);
      expect((await ask()).status).toBe(404);
      Object.assign(row, was);
    }
    failing.add('athletes'); expect((await ask()).status).toBe(503); failing.clear();
    as('coach', { athleteId: null }); expect((await ask()).status).toBe(404);
    db.athletes[0].is_test_account = true; as(0); expect((await ask()).status).toBe(404);
  });
  it('a coach gets what a member gets: "only me", under 21 and the areas too', async () => {
    const ids = pack(7);
    db.feed_items.find((r) => r.activity_id === ids[1])!.visibility = 'private';
    db.athletes[2].birth_date = '2008-01-01';
    const member = JSON.stringify(await look());
    again(); as('coach');
    expect(JSON.stringify(await look())).toBe(member);
    expect(member).not.toContain(NAMES[1]); expect(member).not.toContain(NAMES[2]);
  });
});

describe('who is left out', () => {
  it('"only me", a second copy of such a run, one that Strava has as private, a deleted post', async () => {
    const ids = pack(8);
    db.feed_items.find((r) => r.activity_id === ids[1])!.visibility = 'private';
    const shown = db.athlete_activities.find((r) => r.id === ids[1])!;
    run(1, shown.gps_points as P[], { start_time: shown.start_time, distance: shown.distance, duration: shown.duration, source: 'strava' });
    db.athlete_activities.find((r) => r.id === ids[2])!.strava_private = true;
    db.feed_items.find((r) => r.activity_id === ids[3])!.deleted_at = '2026-12-29T19:00:00Z';
    const { runners } = await look();
    expect(runners.map((r) => r.name)).toEqual([0, 4, 5, 6, 7].map((n) => NAMES[n]));
    expect(new Set(db.evening_map_lines.map((r) => r.athlete_id))).toEqual(new Set([0, 4, 5, 6, 7].map((n) => id(n))));
  });
  it('a hidden run from before 16:00 whose copy says after it, and any run that began within ten minutes of a hidden one', async () => {
    const ids = pack(8);
    const hide = (n: number, start: string, extra: Row = {}) => {
      const h = run(n, loop(HOMES[n]), { start_time: `${EVENING}T${start}:00+00:00`, ...extra });
      db.feed_items.find((x) => x.activity_id === h)!.visibility = 'private';
    };
    db.athlete_activities.find((x) => x.id === ids[1])!.start_time = `${EVENING}T16:02:00+00:00`;
    hide(1, '15:55');
    hide(2, '19:10', { distance: 900, duration: 200 });
    hide(3, '18:20', { distance: 900, duration: 200 }); // forty minutes before: another run
    expect((await look()).runners.map((x) => x.name)).toEqual([0, 3, 4, 5, 6, 7].map((n) => NAMES[n]));
  });
  it('a run for "my pack" only: on the map of the pack its post carries; for another pack or an unknown one its runner is out, name and all', async () => {
    const ids = pack(8);
    const card = (n: number) => db.feed_items.find((x) => x.activity_id === ids[n])!;
    Object.assign(card(1), { visibility: 'group' });
    Object.assign(card(2), { visibility: 'group', group_id: PACK2 });
    Object.assign(card(3), { visibility: 'group', group_id: null });
    run(3, loop(HOMES[3], 1500), { start_time: `${EVENING}T17:00:00+00:00` }); // for the whole club
    const body = await look();
    expect(body.runners.map((x) => x.name)).toEqual([0, 1, 4, 5, 6, 7].map((n) => NAMES[n]));
    expect([kept(2), kept(3)]).toEqual([[], []]);
    expect(kept(1).length).toBeGreaterThan(0);
    // Afterwards too.
    Object.assign(card(4), { visibility: 'group', group_id: PACK2 });
    const after = await look();
    expect(after.lines).toEqual([]);
    expect(after.runners.map((x) => x.name)).not.toContain(NAMES[4]);
  });
  it('under 21, marked as youth, no birth date: no name and no line, and no map for them either', async () => {
    pack(8);
    Object.assign(db.athletes[1], { birth_date: '2006-01-01' }); // 20
    Object.assign(db.athletes[2], { is_youth: true });
    Object.assign(db.athletes[3], { birth_date: null });
    expect((await look()).runners.map((r) => r.name)).toEqual([0, 4, 5, 6, 7].map((n) => NAMES[n]));
    expect(db.evening_map_lines.some((r) => [1, 2, 3].map((n) => id(n)).includes(String(r.athlete_id)))).toBe(false);
    for (const n of [1, 2, 3]) { as(n); const res = await ask(); expect([res.status, (await res.json()).code]).toEqual([404, 'feature_off']); }
  });
  it('a run that is not known, a ride, a morning run and a test account are not in it', async () => {
    pack(4);
    person(4); run(4, loop(HOMES[4]), { activity_type: 'cycling' });
    person(5); run(5, loop(HOMES[5]), { start_time: `${EVENING}T06:00:00+00:00` });
    person(6, { is_test_account: true }); run(6, loop(HOMES[6]));
    expect((await look()).runners).toHaveLength(4);
  });
  it('four names and three routes: names only', async () => {
    const ids = pack(4);
    db.athlete_activities.find((r) => r.id === ids[2])!.gps_points = null;
    const body = await look();
    expect(body.runners).toHaveLength(4);
    expect(body.lines).toEqual([]);
  });
  it('the tick could not read something: nothing is shown, and the next tick makes it', async () => {
    pack(5);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failing.add('feed_items');
    expect((await tick()).failed).toBeGreaterThan(0);
    failing.clear();
    expect(await (await ask()).json()).toMatchObject({ lines: [], runners: [] });
    expect((await look()).lines.length).toBeGreaterThan(4);
  });
  it('names are written before the lines and opened after them; a stop between shows nothing, and the next tick makes it', async () => {
    pack(5);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    noInsert = 'evening_map_lines';
    expect((await tick()).failed).toBe(1);
    expect(await (await ask()).json()).toMatchObject({ lines: [], runners: [] });
    noInsert = ''; writes = [];
    expect((await look()).lines.length).toBeGreaterThan(4);
    expect(writes).toEqual(['evening_map_people', 'evening_map_lines', 'evening_map_lines', 'evening_map_people']);
    expect(goneThen).toEqual([true, true, true, true, true]);
    expect(db.evening_map_people.map((x) => x.gone)).toEqual([false, false, false, false, false]);
    // The whole process stopped there: names that were never opened. Nothing is shown and nobody gets a second map.
    for (const x of db.evening_map_people) x.gone = true;
    expect(await look()).toMatchObject({ lines: [], runners: [] });
  });
  it('blocks, members, marks or runs not read: 503 with no name', async () => {
    pack(5);
    await tick();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const t of ['athlete_blocks', 'athletes', 'feed_items', 'athlete_activities', 'evening_map_lines', 'evening_map_people']) {
      failing.clear(); failing.add(t); again();
      const res = await ask();
      expect(res.status, t).toBe(503);
      expect(await res.json()).toEqual({ error: 'not read', code: 'unavailable' });
    }
  });
});

describe('what is kept', () => {
  it('only what is already cut and coarse: no start or end, no hour of a run, no whole line', async () => {
    pack(5);
    await look();
    expect(db.evening_map_lines.length).toBe(5);
    for (const r of db.evening_map_lines) {
      expect(Object.keys(r).sort()).toEqual(['activity_id', 'athlete_id', 'evening', 'group_size', 'lines', 'pack_id']);
      const lines = (r.lines as Array<Array<[number, number]>>).map((l) => l.map(([lat, lng]) => ({ lat, lng })));
      for (const p of ends()) expect(nearest(lines, p)).toBeGreaterThan(SAFE_M);
      for (const p of lines.flat()) expect(Math.abs(p.lat * 1e4 - Math.round(p.lat * 1e4))).toBeLessThan(1e-6);
    }
    for (const q of db.evening_map_people) expect(Object.keys(q).sort()).toEqual(['athlete_id', 'evening', 'gone', 'pack_id']);
    for (const q of db.evening_map_squares) expect(Object.keys(q).sort()).toEqual(['athlete_id', 'cell_col', 'cell_row', 'since', 'used_on']);
  });
  it('deleted by age; "only me" and leaving delete at once', async () => {
    const ids = pack(5);
    await look();
    await forgetEveningRun(client, ids[0]);
    expect(db.evening_map_lines.some((r) => r.activity_id === ids[0])).toBe(false);
    await forgetEveningMember(client, id(1));
    expect([...db.evening_map_lines, ...db.evening_map_squares].some((r) => r.athlete_id === id(1))).toBe(false);
    await purgeEveningMap(client, new Date('2026-12-30T02:50:00Z'));
    expect(db.evening_map_lines).toHaveLength(3); // still last evening's map
    await purgeEveningMap(client, new Date('2026-12-31T02:50:00Z'));
    expect(db.evening_map_lines).toHaveLength(0);
    expect(db.evening_map_people).toHaveLength(0);
    expect(db.evening_map_squares.length).toBeGreaterThan(0);
    await purgeEveningMap(client, new Date('2027-04-01T02:50:00Z'));
    expect(db.evening_map_squares).toHaveLength(0);
  });
  it('the next day until 16:00 it is still last evening\'s, and then it is not', () => {
    expect(eveningAt(new Date('2026-12-30T13:59:00Z'))).toMatchObject({ date: '2026-12-29', asOf: '2026-12-29T21:30:00+02:00' });
    expect(eveningAt(new Date('2026-12-30T14:00:00Z'))).toMatchObject({ date: '2026-12-30', showUntil: '2026-12-31T16:00:00+02:00' });
    expect(eveningAt(new Date('2026-07-01T19:10:00Z'))).toMatchObject({ date: '2026-07-01', asOf: '2026-07-01T21:30:00+03:00' });
  });
  it('without the tables: nothing yet, and nothing throws', async () => {
    pack(6);
    missing.add('evening_map_lines'); missing.add('evening_map_squares'); missing.add('evening_map_people');
    expect(await look()).toMatchObject({ lines: [], runners: [] });
    await forgetEveningMember(client, id(1));
    expect(await purgeEveningMap(client)).toEqual({ failed: [] });
  });
  it('the migration: RLS on all three, nobody but the service role, all cascade, and a way back', () => {
    const sql = readFileSync('supabase/migrations/469_evening_map.sql', 'utf8');
    for (const t of ['evening_map_lines', 'evening_map_people', 'evening_map_squares']) {
      expect(sql).toContain(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`REVOKE ALL ON ${t} FROM anon, authenticated;`);
      expect(sql).toContain(`DROP TABLE IF EXISTS ${t};`);
    }
    expect(sql).not.toMatch(/CREATE POLICY/i);
    expect(sql.match(/ON DELETE CASCADE/g)).toHaveLength(4);
  });
});

describe('what it costs', () => {
  it('recordings are read once an evening, by the tick, and never by a request; every read is by person, run, row or evening', async () => {
    pack(8);
    await tick();
    expect(reads.filter((x) => x.select.includes('gps_points')).length).toBe(1);
    expect(reads.length).toBeLessThanOrEqual(24); // two packs, one of them empty
    for (const x of reads.filter((y) => !['athletes', 'groups'].includes(y.table))) expect(x.filters.some((f) => /^(eq|in):(athlete_id|id|activity_id|cell_row|pack_id|blocke[rd]_athlete_id|evening)$/.test(f)), JSON.stringify(x)).toBe(true);
    reads = [];
    await tick();
    expect(reads.length).toBeLessThanOrEqual(5); // it is made: asked and left
    reads = [];
    expect((await ask()).status).toBe(200);
    expect(reads.filter((x) => x.select.includes('gps_points') || x.table === 'evening_map_squares')).toEqual([]);
    expect(reads.length).toBeLessThanOrEqual(8);
  });
  it('over 1,000 rows of history are read to the end: a door seen only in the last of them is cut', async () => {
    pack(4);
    const other = at(HOMES[0], 1500, 560);
    for (let i = 0; i < 1100; i++) db.athlete_activities.push({ id: id(i, 6), athlete_id: id(1), start_time: '2026-12-02T06:00:00+00:00', start_lat: HOMES[1].lat, start_lng: HOMES[1].lng, end_lat: HOMES[1].lat, end_lng: HOMES[1].lng });
    db.athlete_activities.push({ id: id(1, 9), athlete_id: id(0), start_time: '2026-12-02T06:00:00+00:00', start_lat: other.lat, start_lng: other.lng, end_lat: other.lat, end_lng: other.lng });
    const { lines } = await look();
    expect(lines.length).toBeGreaterThan(3);
    expect(nearest(lines, other)).toBeGreaterThan(SAFE_M);
  });
});
