import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fileLine, realPoints, routeGpx as fileOf } from '@/lib/activities/route-gpx';
import { FEATURES } from '@/lib/features/flags';
import type { Circle } from '@/lib/privacy/area-cut';
import { gpxRef } from '@/lib/strava/gpx-store';

// R159: the runner's own route file in the app. A Garmin run has no stored GPX, so it is made from the points the run has.
// The file goes where the runner sends it, so its ends are cut, and Strava's stored file with the whole route is not handed over.
/** 21 points, about 111 m apart, so about 2.2 km. The first and last two are inside the 200 m that are cut. */
const LINE = Array.from({ length: 21 }, (_, i) => ({ lat: Number((32 + i / 1000).toFixed(3)), lng: 34.8 }));

/** An area over the middle of the line, points 9 to 11. */
const MIDDLE: Circle = { lat: 32.01, lng: 34.8, r: 150 };
const routeGpx = (stored: unknown, meta: { name: string | null }, areas: Circle[] = []) => {
  const line = fileLine(stored);
  return line && fileOf(line, areas, meta);
};
const lats = (gpx: string) => gpx.split('<trkseg>').slice(1).map((seg) => [...seg.matchAll(/lat="([^"]+)"/g)].map((m) => Number(m[1])));

describe('the file made from the points', () => {
  it('has the line and the name, and no hour or height', () => {
    const gpx = routeGpx(LINE, { name: 'Long & easy <3' })!;
    expect(gpx.startsWith('<?xml')).toBe(true);
    expect(gpx).toContain('<trkpt lat="32.01" lon="34.8"></trkpt>');
    expect(gpx).toContain('<name>Long &amp; easy &lt;3</name>');
    expect(gpx).not.toContain('<time>');
    expect(gpx).not.toContain('<ele>');
  });
  it('a point that is no place is left out, and one point is no line', () => {
    expect(realPoints([{ lat: 0, lng: 0 }, null, { lat: '1', lng: 2 }, { lat: 95, lng: 2 }, { lat: Number.NaN, lng: 2 }, LINE[0]])).toEqual([LINE[0]]);
    expect(routeGpx([LINE[0]], { name: null })).toBeNull();
    expect(routeGpx(null, { name: null })).toBeNull();
    expect(routeGpx('x', { name: null })).toBeNull();
  });
  it('the first and last 200 m are not in it, and a run that is only those has no file', () => {
    expect(lats(routeGpx(LINE, { name: null })!)).toEqual([LINE.slice(2, -2).map((p) => p.lat)]);
    expect(routeGpx(LINE.slice(0, 4), { name: null })).toBeNull();
  });
  it('a hidden area on the way: two segments, and nothing drawn across it', () => {
    const parts = lats(routeGpx(LINE, { name: null }, [MIDDLE])!);
    expect(parts).toEqual([LINE.slice(2, 9).map((p) => p.lat), LINE.slice(12, -2).map((p) => p.lat)]);
  });
  it('an area over all of it: no file', () => expect(routeGpx(LINE, { name: null }, [{ ...MIDDLE, r: 5000 }])).toBeNull());
  it('no name still gives a file', () => {
    const gpx = routeGpx(LINE, { name: '  ' })!;
    expect(gpx).toContain('<name>Run</name>');
  });
});

const h = {
  on: true as boolean | null, stored: null as string | null, points: LINE as unknown, pointsError: null as { message: string } | null,
  asked: [] as string[], youth: false, throws: false,
  areas: [] as Circle[] | null | 'switch off', areasFor: [] as unknown[],
};
let caller: { athleteId: string; isSuperUser: boolean; isStaff?: boolean; viewingAsBy?: string };
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/youth/world', async (real) => ({
  ...(await real<typeof import('@/lib/youth/world')>()),
  youthAthleteIds: async () => ({ failed: false, ids: new Set<string>() }), // the cached list knows of nobody
  isYouthNow: async () => h.youth,
}));
vi.mock('@/lib/privacy/hidden-areas', () => ({
  loadPictureAreas: async (_db: unknown, runs: unknown[]) => { h.areasFor.push(...runs); return h.areas === 'switch off' ? null : { of: () => h.areas }; },
}));
vi.mock('@/lib/features/server', () => ({ featureKnown: async (key: string, who: string) => { h.asked.push(`${key}:${who}`); return h.on; } }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      select: (cols: string) => ({ eq: () => ({ maybeSingle: async () => {
        if (!cols.includes('gps_points')) return { data: { athlete_id: 'owner', strava_gpx_url: h.stored }, error: null };
        if (h.throws) throw new Error('socket closed');
        return h.pointsError ? { data: null, error: h.pointsError }
          : { data: { athlete_id: 'owner', gps_points: h.points, activity_name: 'Morning' }, error: null };
      } }) }),
    }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://signed/x' }, error: null }) }) },
  }),
}));
const { GET } = await import('@/app/api/activities/gpx/route');
const ask = async (built = true) => {
  const res = await GET(new Request(`http://x/api/activities/gpx?activityId=11111111-2222-3333-4444-555555555555${built ? '&built=1' : ''}`));
  return { status: res.status, cache: res.headers.get('cache-control'), body: res.status === 307 ? {} : await res.json() };
};

describe('GET /api/activities/gpx?built=1', () => {
  beforeEach(() => {
    Object.assign(h, { on: true, stored: null, points: LINE, pointsError: null, asked: [], youth: false, throws: false, areas: [], areasFor: [] });
    caller = { athleteId: 'owner', isSuperUser: false };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  it('is off until somebody opens it', () => expect(FEATURES.native_run_file.defaultEnabled).toBe(false));
  it('my run with no stored file: the file itself, kept nowhere', async () => {
    const r = await ask();
    expect(r.status).toBe(200);
    expect(r.body.gpx).toContain('<trkpt lat="32.01" lon="34.8">');
    expect(r.cache).toBe('private, no-store');
    expect(h.asked).toEqual(['native_run_file:owner']);
  });
  it('a stored file, with the whole route and exact times, is not handed over: the made one is', async () => {
    h.stored = gpxRef('owner/9.gpx');
    const r = await ask();
    expect(r.body.url).toBeUndefined();
    expect(r.body.gpx).toContain('<trkpt lat="32.01"');
    expect(r.body.gpx).not.toContain('lat="32"');
    h.points = null;
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'no_gpx' } });
  });
  it('switch off, or not asked for: as before', async () => {
    h.on = false;
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'no_gpx' } });
    h.on = true;
    expect(await ask(false)).toMatchObject({ status: 404, body: { code: 'no_gpx' } });
    h.stored = gpxRef('owner/9.gpx');
    expect((await ask(false)).status).toBe(307);
  });
  it('switch not read: try again, not "off"', async () => {
    h.on = null;
    expect(await ask()).toMatchObject({ status: 503, body: { code: 'gpx_unread' } });
  });
  it("the runner's own hidden areas are left out", async () => {
    h.areas = [MIDDLE];
    expect(lats((await ask()).body.gpx)).toHaveLength(2);
    expect(h.areasFor).toEqual([{ id: '11111111-2222-3333-4444-555555555555', athleteId: 'owner', points: LINE }]);
  });
  it('a first point that is no place is not the start: the areas are asked for with the cleaned points', async () => {
    h.points = [{ lat: 180, lng: 180 }, { lat: 0, lng: 0 }, ...LINE, { lat: 95, lng: 34.8 }];
    expect(lats((await ask()).body.gpx)).toEqual([LINE.slice(2, -2).map((p) => p.lat)]);
    expect(h.areasFor).toEqual([{ id: '11111111-2222-3333-4444-555555555555', athleteId: 'owner', points: LINE }]);
  });
  it('areas not read, or their switch off: an error and no file', async () => {
    for (const areas of [null, 'switch off'] as const) {
      h.areas = areas;
      const r = await ask();
      expect(r).toMatchObject({ status: 503, body: { code: 'gpx_unread' } });
      expect(r.body.gpx).toBeUndefined();
    }
  });
  it('a bad id has a code too', async () => {
    const res = await GET(new Request('http://x/api/activities/gpx?activityId=7&built=1'));
    expect([res.status, (await res.json()).code]).toEqual([400, 'bad_request']);
  });
  it('support gets a stored file as before, and no made one', async () => {
    caller = { athleteId: 'admin', isSuperUser: true, isStaff: true };
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'no_gpx' } });
    expect(h.asked).toEqual([]);
  });
  it('a teammate, a coach, and whoever views as the runner get nothing', async () => {
    caller = { athleteId: 'mate', isSuperUser: false, isStaff: true };
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'not_found' } });
    caller = { athleteId: 'owner', isSuperUser: false, viewingAsBy: 'admin@x.test' };
    expect(await ask()).toMatchObject({ status: 403 });
  });
  it('under 21 by the database now, whatever the cached list says: no file', async () => {
    h.youth = true;
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'youth_no_location' } });
  });
  it('no line, and points that were not read, are two answers', async () => {
    h.points = null;
    expect(await ask()).toMatchObject({ status: 404, body: { code: 'no_gpx' } });
    h.pointsError = { message: 'timeout' };
    expect(await ask()).toMatchObject({ status: 503, body: { code: 'gpx_unread' } });
    h.throws = true;
    expect(await ask()).toMatchObject({ status: 503, body: { code: 'gpx_unread' } });
  });
});
