import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { cutHiddenAreas, longestPiece } from '@/lib/privacy/area-cut';
import { AREA_R_M, AREA_SHIFT_M, clearHiddenAreas, groupPlaces, loadRouteAreas, moved } from '@/lib/privacy/hidden-areas';
import { haversineM, routeForOthers, routeForViewer, trimRouteEnds, type LatLng } from '@/lib/privacy/route-trim';
import { projectFeedItem } from '@/lib/feed/project';
import { loadFeedContext } from '@/lib/feed/context';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';

/** The areas left out of a member's line for other members (switch route_area_cut). Made-up places in open sea. */
const KEY = 'k'.repeat(40);
const HOME = { lat: 33.0123, lng: 33.5021 };
const at = (p: LatLng, northM: number, eastM: number): LatLng => ({
  lat: p.lat + northM / 111_320, lng: p.lng + eastM / (111_320 * Math.cos((p.lat * Math.PI) / 180)),
});
/** A line through the given corners (metres from HOME), a point every 25 m. */
const line = (...corners: Array<[number, number]>): LatLng[] => {
  const out: LatLng[] = [];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 25));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) out.push(at(HOME, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n));
  }
  return out;
};
const LOOP = line([0, 0], [3000, 0], [3000, 2000], [0, 2000], [0, 0]);
const nearest = (pts: LatLng[], p: LatLng) => Math.min(...pts.map((q) => haversineM(p, q)));

type Row = Record<string, unknown>;
const run = (id: string, athlete: string, pts: LatLng[], extra: Row = {}): Row => ({
  id, athlete_id: athlete, start_time: new Date(Date.now() - 86_400_000).toISOString(),
  start_lat: pts[0].lat, start_lng: pts[0].lng, end_lat: pts[pts.length - 1].lat, end_lng: pts[pts.length - 1].lng, gps_points: pts, ...extra,
});
const world = { rows: [] as Row[], on: true, switchFails: false, historyFails: false, endsFail: false, linesFail: false, reads: [] as string[] };

/** The few PostgREST calls these files make, with the project's 1,000-row page cap. */
function fakeDb() {
  return {
    from(table: string) {
      let rows = table === 'athlete_activities' ? [...world.rows] : [];
      let sel = '';
      let history = false;
      let range: [number, number] = [0, 999];
      const b: Record<string, unknown> = {};
      for (const m of ['eq', 'is', 'order', 'limit', 'lte', 'or', 'neq']) b[m] = () => b;
      b.select = (s: string) => { sel = s; return b; };
      b.in = (col: string, ids: string[]) => {
        if (col === 'athlete_id') history = true;
        rows = rows.filter((r) => ids.includes(String(r[col])));
        return b;
      };
      b.gte = (_c: string, from: string) => { rows = rows.filter((r) => String(r.start_time) >= from); return b; };
      b.range = (f: number, t: number) => { range = [f, t]; return b; };
      b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        if (table === 'feature_enablements') {
          world.reads.push('switch');
          return Promise.resolve(world.switchFails ? { data: null, error: { code: '57014' } }
            : { data: world.on ? [{ feature: 'route_area_cut', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true }] : [], error: null }).then(ok, bad);
        }
        if (table === 'athlete_activities' && sel.includes('start_lat')) {
          world.reads.push(history ? 'history' : 'ends');
          if (history ? world.historyFails : world.endsFail) return Promise.resolve({ data: null, error: { code: '57014' } }).then(ok, bad);
        }
        if (sel === 'id, gps_points') {
          world.reads.push('lines');
          if (world.linesFail) return Promise.resolve({ data: null, error: { code: '57014' } }).then(ok, bad);
        }
        return Promise.resolve({ data: rows.slice(range[0], Math.min(range[1] + 1, range[0] + 1000)), error: null }).then(ok, bad);
      };
      return b;
    },
  } as never;
}
const MATE = { athleteId: 'mate', isStaff: false };
const shown = async (id: string, pts: LatLng[], athlete = 'runner') =>
  routeForViewer(pts, MATE, athlete, undefined, (await loadRouteAreas(fakeDb(), MATE, [{ id, athleteId: athlete }])).of(id));

beforeEach(() => {
  vi.stubEnv('ROUTE_AREA_KEY', KEY);
  clearHiddenAreas();
  Object.assign(world, { rows: [], on: true, switchFails: false, historyFails: false, endsFail: false, linesFail: false, reads: [] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('cutting a line', () => {
  it('leaves out what is inside, and never joins the two sides', () => {
    const pts = line([-2000, 0], [3000, 0]);
    const pieces = cutHiddenAreas(pts, [{ ...HOME, r: 420 }]);
    expect(pieces).toHaveLength(2);
    for (const p of pieces.flat()) expect(haversineM(p, HOME)).toBeGreaterThan(415);
    expect(longestPiece(pieces)).toBe(pieces[1]);
  });
  it('two far points on either side of a circle are not joined either', () => {
    const sparse = [at(HOME, -900, 0), at(HOME, -600, 0), at(HOME, 600, 0), at(HOME, 1000, 0)];
    expect(cutHiddenAreas(sparse, [{ ...HOME, r: 420 }]).map((p) => p.length)).toEqual([2, 2]);
  });
  it('a piece under 100 m is dropped; nothing left is no line', () => {
    expect(cutHiddenAreas(line([0, 0], [480, 0]), [{ ...HOME, r: 420 }])).toEqual([]);
    expect(routeForOthers(line([0, 0], [450, 0], [0, 0]), [{ ...HOME, r: 420 }])).toBeNull();
  });
});

describe('places and circles', () => {
  it('nearby starts are one place, a far one is another, and every point is near its place', () => {
    const pts = [at(HOME, 5, 5), at(HOME, -12, 8), at(HOME, 20, -15), at(HOME, 90, 60), at(HOME, 3000, 0)];
    const places = groupPlaces(pts);
    expect(places.length).toBeLessThan(pts.length);
    for (const p of pts) expect(nearest(places, p)).toBeLessThanOrEqual(100);
    expect(groupPlaces([...pts].reverse())).toEqual(places);
  });
  it('the circle is moved by at most 200 m, always covers the place, and needs the key and the runner', () => {
    for (let i = 0; i < 300; i++) {
      const p = at(HOME, i * 137, i * 211);
      expect(haversineM(moved(KEY, 'runner', p), p)).toBeLessThan(AREA_SHIFT_M + 2);
    }
    expect(AREA_R_M - AREA_SHIFT_M - 100).toBeGreaterThan(100);
    expect(moved(KEY, 'runner', HOME)).toEqual(moved(KEY, 'runner', HOME));
    expect(moved(KEY, 'other', HOME)).not.toEqual(moved(KEY, 'runner', HOME));
    expect(moved('z'.repeat(40), 'runner', HOME)).not.toEqual(moved(KEY, 'runner', HOME));
  });
  it('starts that differ by a few metres give nearly the same circle, except over a cell edge, where both still cover the place', () => {
    const a = moved(KEY, 'runner', HOME);
    const b = moved(KEY, 'runner', at(HOME, 6, 4));
    expect(haversineM(a, b)).toBeLessThan(10);
    const edge = { lat: Math.round(HOME.lat * 111.32) / 111.32, lng: HOME.lng };
    for (const p of [at(edge, 3, 0), at(edge, -3, 0)]) expect(haversineM(moved(KEY, 'runner', p), edge)).toBeLessThan(AREA_SHIFT_M + 6);
  });
});

describe('what another member gets with the switch on', () => {
  it('a loop from one place: one piece, well away from it, and shorter than today', async () => {
    world.rows = [run('a', 'runner', LOOP)];
    const pts = (await shown('a', LOOP))!;
    expect(nearest(pts, HOME)).toBeGreaterThan(AREA_R_M - AREA_SHIFT_M - 2);
    expect(pts.length).toBeLessThan(trimRouteEnds(LOOP)!.length);
    for (let i = 1; i < pts.length; i++) expect(haversineM(pts[i - 1], pts[i])).toBeLessThan(30);
  });
  it('two directions leave out the same circle', async () => {
    const south = line([0, 0], [-3000, 0], [-3000, 500]);
    world.rows = [run('a', 'runner', LOOP), run('b', 'runner', south)];
    const areas = await loadRouteAreas(fakeDb(), MATE, [{ id: 'a', athleteId: 'runner' }, { id: 'b', athleteId: 'runner' }]);
    const a = areas.of('a') as LatLng[];
    const b = areas.of('b') as LatLng[];
    expect(a[0]).toEqual(b[0]);
  });
  it('a run from elsewhere that passes the place is cut there, with no straight stroke across', async () => {
    const past = line([-4000, 0], [2500, 0]);
    world.rows = [run('home', 'runner', LOOP), run('past', 'runner', past)];
    const pts = (await shown('past', past))!;
    expect(nearest(pts, HOME)).toBeGreaterThan(AREA_R_M - AREA_SHIFT_M - 2);
    for (let i = 1; i < pts.length; i++) expect(haversineM(pts[i - 1], pts[i])).toBeLessThan(30);
  });
  it('a run older than 90 days still leaves out its own start and end', async () => {
    world.rows = [run('old', 'runner', LOOP, { start_time: '2020-01-01T06:00:00+00:00' })];
    expect(nearest((await shown('old', LOOP))!, HOME)).toBeGreaterThan(AREA_R_M - AREA_SHIFT_M - 2);
  });
  it('an import without start and end columns takes them from its line', async () => {
    const none = { start_lat: null, start_lng: null, end_lat: 0, end_lng: 0, start_time: '2020-01-01T06:00:00+00:00' };
    world.rows = [run('bare', 'runner', LOOP, none)];
    expect(nearest((await shown('bare', LOOP))!, HOME)).toBeGreaterThan(AREA_R_M - AREA_SHIFT_M - 2);
  });
  it('a page over 1,000 rows is read to its end', async () => {
    const far = line([9000, 9000], [12000, 9000]);
    world.rows = Array.from({ length: 1000 }, (_, i) => run(`f${i}`, 'busy', far));
    world.rows.push(run('z-home', 'runner', LOOP), run('past', 'runner', line([-4000, 0], [2500, 0])));
    const areas = await loadRouteAreas(fakeDb(), MATE, [{ id: 'past', athleteId: 'runner' }, { id: 'f1', athleteId: 'busy' }]);
    expect((areas.of('past') as LatLng[]).some((c) => haversineM(c, HOME) < AREA_SHIFT_M + 2)).toBe(true);
  });
});

describe('not known is no line', () => {
  beforeEach(() => { world.rows = [run('a', 'runner', LOOP)]; vi.spyOn(console, 'error').mockImplementation(() => {}); });
  it('the usual places not read', async () => { world.historyFails = true; expect(await shown('a', LOOP)).toBeNull(); });
  it('the run\'s own ends not read', async () => { world.endsFail = true; expect(await shown('a', LOOP)).toBeNull(); });
  it('after one good read, a failed one keeps the older places', async () => {
    expect(await shown('a', LOOP)).not.toBeNull();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3_600_000);
    world.historyFails = true;
    expect(await shown('a', LOOP)).not.toBeNull();
  });
  it('the switch not read: on for a process that never knew it, else the last answer', async () => {
    world.switchFails = true;
    expect((await loadRouteAreas(fakeDb(), MATE, [{ id: 'a', athleteId: 'runner' }])).of('a')).not.toBe('off');
    clearHiddenAreas();
    Object.assign(world, { switchFails: false, on: false });
    expect((await loadRouteAreas(fakeDb(), MATE, [{ id: 'a', athleteId: 'runner' }])).of('a')).toBe('off');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    world.switchFails = true;
    expect((await loadRouteAreas(fakeDb(), MATE, [{ id: 'a', athleteId: 'runner' }])).of('a')).toBe('off');
  });
});

describe('a value outside the map is not a point', () => {
  const FAR = AREA_R_M - AREA_SHIFT_M - 2;
  const OLD = { start_time: '2020-01-01T06:00:00+00:00' };
  const PAST = line([-4000, 0], [2500, 0]);
  const OUT: Array<[string, unknown, unknown]> = [['both', 180, 180], ['the latitude', 90.1, 33], ['the longitude', 33, -180.1], ['no number', 'x', 33]];
  const near = (areas: unknown) => (areas as LatLng[]).filter((c) => haversineM(c, HOME) < AREA_SHIFT_M + 2);
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it.each(OUT)('a stored start with %s out: the first recorded point is the start', async (_n, lat, lng) => {
    world.rows = [run('a', 'runner', LOOP, { ...OLD, start_lat: lat, start_lng: lng })];
    expect(nearest((await shown('a', LOOP))!, HOME)).toBeGreaterThan(FAR);
  });
  it.each(OUT)('a recorded first and last point with %s out: the next one counts', async (_n, lat, lng) => {
    world.rows = [];
    const points = [{ lat, lng }, { lat: 0, lng: 0 }, ...LOOP, { lat, lng }];
    const areas = (await loadRouteAreas(fakeDb(), MATE, [{ id: 'a', athleteId: 'runner', points }])).of('a');
    expect(areas).toHaveLength(1);
    expect(near(areas)).toHaveLength(1);
    expect(world.reads).not.toContain('ends');
  });
  it('the start of another run of the runner counts by its line too', async () => {
    world.rows = [run('home', 'runner', LOOP, { start_lat: 180, start_lng: 180, end_lat: 180, end_lng: 180 }), run('past', 'runner', PAST)];
    expect(nearest((await shown('past', PAST))!, HOME)).toBeGreaterThan(FAR);
  });
  it('no usable point anywhere: not known, so no line, also when the usual places are known', async () => {
    const bad = { start_lat: 180, start_lng: 180, end_lat: 180, end_lng: 180, gps_points: [{ lat: 180, lng: 180 }] };
    world.rows = [run('home', 'runner', LOOP), run('a', 'runner', LOOP, bad)];
    expect(await shown('a', LOOP)).toBeNull();
    expect(await shown('home', LOOP)).not.toBeNull();
    clearHiddenAreas();
    world.rows = [run('a', 'runner', LOOP, bad)];
    expect(await shown('a', LOOP)).toBeNull();
  });
  it('the recorded lines not read: no line, for the run itself and for the runner\'s others', async () => {
    world.linesFail = true;
    world.rows = [run('a', 'runner', LOOP, { ...OLD, start_lat: 180, start_lng: 180 })];
    expect(await shown('a', LOOP)).toBeNull();
    clearHiddenAreas();
    world.rows = [run('home', 'runner', LOOP, { start_lat: 180, start_lng: 180 }), run('past', 'runner', PAST)];
    expect(await shown('past', PAST)).toBeNull();
  });
  it('the edge of the map is a point, and runs with good or empty columns read no line', async () => {
    world.rows = [run('edge', 'runner', [{ lat: -90, lng: 180 }, { lat: 90, lng: -180 }]),
      run('home', 'runner', LOOP), run('indoor', 'runner', LOOP, { start_lat: null, start_lng: null, end_lat: null, end_lng: null, gps_points: null })];
    expect((await loadRouteAreas(fakeDb(), MATE, [{ id: 'edge', athleteId: 'runner' }])).of('edge')).not.toBeNull();
    expect(world.reads.sort()).toEqual(['ends', 'history', 'switch']);
  });
});

describe('off, and who is never cut', () => {
  beforeEach(() => { world.rows = [run('a', 'runner', LOOP)]; });
  it('switch off: today\'s line, and only the switch was read', async () => {
    world.on = false;
    expect(await shown('a', LOOP)).toEqual(trimRouteEnds(LOOP));
    expect(world.reads).toEqual(['switch']);
  });
  it.each(['', 'short'])('setting %j: today\'s line, nothing read, said once and without the value', async (v) => {
    vi.stubEnv('ROUTE_AREA_KEY', v);
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await shown('a', LOOP)).toEqual(trimRouteEnds(LOOP));
    await shown('a', LOOP);
    expect(world.reads).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain('ROUTE_AREA_KEY');
    if (v) expect(String(log.mock.calls[0][0])).not.toContain(`"${v}"`);
  });
  it('the runner and staff: the whole line, nothing read', async () => {
    for (const v of [{ athleteId: 'runner', isStaff: false }, { athleteId: 'coach', isStaff: true }, { athleteId: null, isStaff: false, isSuperUser: true }]) {
      const areas = await loadRouteAreas(fakeDb(), v, [{ id: 'a', athleteId: 'runner' }]);
      expect(routeForViewer(LOOP, v, 'runner', undefined, areas.of('a'))).toBe(LOOP);
    }
    expect(world.reads).toEqual([]);
  });
  it('an under-21 runner has no line whatever the areas say', () => {
    const youth = { ids: new Set(['runner']), failed: false };
    expect(routeForViewer(LOOP, MATE, 'runner', youth, 'off')).toBeNull();
    expect(routeForViewer(LOOP, MATE, 'runner', youth, [])).toBeNull();
  });
});

describe('the feed', () => {
  const item = (id: string, athlete: string) => ({
    id: `item-${id}`, type: 'activity', author_athlete_id: athlete, body: null, media: [], payload: null,
    occurred_at: '2026-11-20T06:00:00Z', like_count: 0, comment_count: 0,
    athletes: { id: athlete, name: athlete, avatar_url: null, groups: null },
    athlete_activities: {
      id, athlete_id: athlete, garmin_activity_id: null, activity_name: 'Run', activity_type: 'running', start_time: '2026-11-20T06:00:00Z',
      distance: 10000, duration: 3000, route_preview: LOOP, route_preview_hd: null, has_polyline: true, splits: null, laps: null,
    },
  });
  const page = async (viewer: { athleteId: string; isStaff: boolean }) => {
    const rows = [item('a', 'runner'), item('m', 'mate')];
    const ctx = await loadFeedContext(fakeDb(), rows, viewer);
    return rows.map((r) => projectFeedItem(r, ctx));
  };
  beforeEach(() => { world.rows = [run('a', 'runner', LOOP), run('m', 'mate', LOOP)]; });

  it('on: another member\'s card is cut, the viewer\'s own is whole, and no start or end travels', async () => {
    const [other, own] = await page(MATE);
    expect(nearest(other.activity!.routePreview!, HOME)).toBeGreaterThan(AREA_R_M - AREA_SHIFT_M - 2);
    expect(own.activity!.routePreview).toHaveLength(LOOP.length);
    expect(JSON.stringify(other)).not.toMatch(/start_lat|end_lat|routeAreas/);
  });
  it('on, places not read: the card stays, without a map', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    world.historyFails = true;
    const [other] = await page(MATE);
    expect(other.activity).toMatchObject({ routePreview: null, hasRoute: false, distance: 10000 });
  });
  it('the answer knows it was made with the switch on, and asks for nothing more', async () => {
    const made = async (viewer: { athleteId: string; isStaff: boolean }) => (await loadRouteAreas(fakeDb(), viewer, [{ id: 'a', athleteId: 'runner' }])).on;
    // Staff get the whole line: the switch is not read for them, only said when this process has just read it.
    expect(await made({ athleteId: 'coach', isStaff: true })).toBeUndefined();
    expect(world.reads).toEqual([]);
    expect(await made(MATE)).toBe(true);
    const reads = world.reads.length;
    expect(await made({ athleteId: 'coach', isStaff: true })).toBe(true);
    expect(world.reads).toHaveLength(reads);
    expect((await loadFeedContext(fakeDb(), [item('a', 'runner')], MATE)).routeAreas?.on).toBe(true);
    clearHiddenAreas();
    world.on = false;
    expect(await made(MATE)).toBeUndefined();
  });
  it('off: exactly the answer of a server without the setting', async () => {
    world.on = false;
    const off = JSON.stringify(await page(MATE));
    vi.stubEnv('ROUTE_AREA_KEY', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    clearHiddenAreas();
    expect(JSON.stringify(await page(MATE))).toBe(off);
    expect(JSON.parse(off)[0].activity.routePreview).toEqual(trimRouteEnds(LOOP));
  });
});

describe('every route that answers other members passes the areas', () => {
  it('the feed page says how it was made, for the copy the browser keeps', () => {
    expect(readFileSync('src/app/api/feed/route.ts', 'utf8')).toContain("...(ctx.routeAreas?.on ? { routesCut: true } : {})");
  });
  const src = (p: string) => readFileSync(p, 'utf8');
  it.each([
    ['src/app/api/activities/details/route.ts', /routeForViewer\([^;]*hiddenAreas\)/],
    ['src/app/api/feed/items/[id]/route.ts', /routeForViewer\([^;]*routeAreas\.of/],
    ['src/app/api/birthday-year/route.ts', /routeForViewer\([^;]*areas\.of/],
    ['src/lib/feed/project.ts', /routeForOthers\([^;]*routeAreas/],
    ['src/lib/feed/context.ts', /routeAreas: await areasRead/],
  ])('%s', (p, re) => { expect(src(p)).toMatch(re); });
});
