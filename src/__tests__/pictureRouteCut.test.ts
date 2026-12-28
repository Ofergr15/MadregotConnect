import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';
import { AREA_R_M, AREA_SHIFT_M, clearHiddenAreas, loadRouteAreas } from '@/lib/privacy/hidden-areas';
import { haversineM, trimRouteEnds, type LatLng } from '@/lib/privacy/route-trim';
import { loadPictureLine } from '@/lib/share/picture-route';
import { longFor, weekPictureLine } from '@/lib/week-story/server';

/** The line on a shared picture with the switch route_area_cut (lib/share/picture-route.ts). Made-up places in open sea. */
const HOME = { lat: 33.0123, lng: 33.5021 };
const at = (northM: number, eastM: number): LatLng => ({
  lat: HOME.lat + northM / 111_320, lng: HOME.lng + eastM / (111_320 * Math.cos((HOME.lat * Math.PI) / 180)),
});
const line = (...corners: Array<[number, number]>): LatLng[] => corners.slice(1).flatMap((b, i) => {
  const a = corners[i];
  const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 25);
  return Array.from({ length: n + (i ? 0 : 1) }, (_, k) => at(a[0] + ((b[0] - a[0]) * (k + (i ? 1 : 0))) / n, a[1] + ((b[1] - a[1]) * (k + (i ? 1 : 0))) / n));
});
const LOOP = line([0, 0], [3000, 0], [3000, 2000], [0, 2000], [0, 0]);
/** Passes HOME in its middle, and starts and ends far from it. */
const PAST = line([-4000, 0], [3000, 0]);
const nearest = (pts: LatLng[]) => Math.min(...pts.map((q) => haversineM(HOME, q)));
const COVER = AREA_R_M - AREA_SHIFT_M - 2;

type Row = Record<string, unknown>;
const run = (id: string, athlete: string, pts: LatLng[]): Row => ({
  id, athlete_id: athlete, start_time: new Date(Date.now() - 86_400_000).toISOString(), distance: 10_000, duration: 3000, laps: null,
  start_lat: pts[0].lat, start_lng: pts[0].lng, end_lat: pts[pts.length - 1].lat, end_lng: pts[pts.length - 1].lng, gps_points: pts, route_preview: pts,
});
const world = { rows: [] as Row[], items: [] as Row[], on: true, switchFails: false, historyFails: false, endsFail: false, reads: [] as string[] };
const failed = { data: null, error: { code: '57014' } };

function fakeDb() {
  return {
    from(table: string) {
      let rows: Row[] = table === 'athlete_activities' ? [...world.rows] : table === 'feed_items' ? [...world.items] : [];
      let sel = '';
      let history = false;
      const answer = () => {
        if (table === 'feature_enablements') {
          world.reads.push('switch');
          return world.switchFails ? failed
            : { data: world.on ? [{ feature: 'route_area_cut', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true }] : [], error: null };
        }
        if (table === 'athlete_activities' && sel.includes('start_lat')) {
          world.reads.push(history ? 'history' : 'ends');
          if (history ? world.historyFails : world.endsFail) return failed;
        }
        return { data: rows, error: null };
      };
      const b: Record<string, unknown> = {};
      for (const m of ['is', 'order', 'limit', 'lte', 'lt', 'or', 'neq', 'not', 'gte', 'range']) b[m] = () => b;
      b.select = (s: string) => { sel = s; return b; };
      b.eq = (col: string, v: unknown) => { rows = rows.filter((r) => !(col in r) || r[col] === v); return b; };
      b.in = (col: string, ids: string[]) => {
        if (col === 'athlete_id') history = true;
        rows = rows.filter((r) => ids.includes(String(r[col])));
        return b;
      };
      b.maybeSingle = async () => { const a = answer(); return { ...a, data: a.data?.[0] ?? null }; };
      b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, bad);
      return b;
    },
  } as never;
}

const who = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, moment: null as unknown, youth: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: who.caller }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: who.caller }) }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), hiddenFromCaller: async () => false }));
vi.mock('@/lib/activities/strength-feed', async (orig) => ({ ...(await orig<object>()), strengthForFeed: async (_db: unknown, items: unknown[]) => items }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(who.youth), failed: false }) }));
vi.mock('@/lib/stories/access', () => ({ defaultAccessDeps: () => ({}), storyAccess: async () => ({ allowed: true, preview: true, tester: false, settings: {}, instance: null }) }));
vi.mock('@/lib/share/mask-server', () => ({ readYearShareHidden: async () => [], readShareHidden: async () => [], readRunsHidden: async () => new Map() }));
/** One object for every reader, as the year's numbers are kept in memory. */
const kept = vi.hoisted(() => ({ stats: { runs: 20, km: 2450, moment: null as unknown } }));
const story = async (_db: unknown, athleteId: string) => ({ athleteId, name: 'Dana', birthday: '2026-12-20', stats: kept.stats, config: {} });
vi.mock('@/lib/birthday-year/server', () => ({ legacyClosed: () => false, loadStory: story, loadAnnualStory: story }));

const RUNNER = { athleteId: 'runner', isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
const COACH = { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
const BOSS = { athleteId: 'boss', isStaff: true, isSuperUser: true, role: 'admin', roles: ['admin'] };

beforeEach(() => {
  vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearHiddenAreas();
  Object.assign(world, { rows: [run('a', 'runner', LOOP)], items: [], on: true, switchFails: false, historyFails: false, endsFail: false, reads: [] });
  Object.assign(who, { caller: RUNNER, youth: [] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const cut = async (id = 'a', pts = LOOP, athleteId = 'runner') => (await loadPictureLine(fakeDb(), [{ id, athleteId }]))!(id, pts);
/** Everything that must leave a picture without a line. */
const NONE: Array<[string, () => void]> = [
  ['the setting is missing', () => vi.stubEnv('ROUTE_AREA_KEY', '')],
  ['the setting is too short', () => vi.stubEnv('ROUTE_AREA_KEY', 'short')],
  ['the usual places are not read', () => { world.historyFails = true; }],
  ['the ends of the run are not read', () => { world.endsFail = true; }],
];

describe('the one cut', () => {
  it('off: nothing but the switch is read, and there is no line from here', async () => {
    world.on = false;
    expect(await loadPictureLine(fakeDb(), [{ id: 'a', athleteId: 'runner' }])).toBeNull();
    expect(world.reads).toEqual(['switch']);
  });
  it('on: far from where the runner starts, also on a run that only passes there', async () => {
    world.rows.push(run('p', 'runner', PAST));
    expect(nearest((await cut())!)).toBeGreaterThan(COVER);
    expect(nearest(trimRouteEnds(PAST)!)).toBeLessThan(30);
    expect(nearest((await cut('p', PAST))!)).toBeGreaterThan(COVER);
  });
  it('by the areas of the runner whose run it is: another runner\'s areas do not count', async () => {
    world.rows.push(run('p', 'other', PAST));
    expect(nearest((await cut('p', PAST, 'other'))!)).toBeLessThan(30);
  });
  it('the same line as another member sees on the map', async () => {
    const { routeForViewer } = await import('@/lib/privacy/route-trim');
    const mate = { athleteId: 'mate', isStaff: false };
    const map = routeForViewer(LOOP, mate, 'runner', undefined, (await loadRouteAreas(fakeDb(), mate, [{ id: 'a', athleteId: 'runner' }])).of('a'));
    expect(await cut()).toEqual(map);
  });
  it.each(NONE)('%s: no line', async (_n, broken) => { broken(); expect(await cut()).toBeNull(); });
  it('the switch was never read: no line', async () => { world.switchFails = true; vi.stubEnv('ROUTE_AREA_KEY', ''); expect(await cut()).toBeNull(); });
  it('places read earlier do not stand in for a read that fails now', async () => {
    expect(await cut()).not.toBeNull();
    world.historyFails = true;
    expect(await cut()).toBeNull();
  });
  it('a place added a moment ago is left out at once', async () => {
    world.rows = [run('p', 'runner', PAST)];
    expect(nearest((await cut('p', PAST))!)).toBeLessThan(30);
    world.rows.push(run('a', 'runner', LOOP));
    expect(nearest((await cut('p', PAST))!)).toBeGreaterThan(COVER);
  });
  it('a recorded value outside the map changes nothing: the same line as without it', async () => {
    const good = await cut();
    const raw = [{ lat: 180, lng: 180 }, ...LOOP, { lat: 95, lng: 33 }];
    expect((await loadPictureLine(fakeDb(), [{ id: 'a', athleteId: 'runner', points: raw }]))!('a', raw)).toEqual(good);
    world.rows = [{ ...run('a', 'runner', raw), gps_points: raw }];
    expect(await cut('a', raw)).toEqual(good);
  });
  it('a run that is not there, or has no runner: no line', async () => {
    expect(await cut('gone')).toBeNull();
    expect((await loadPictureLine(fakeDb(), [{ id: 'a', athleteId: null }]))!('a', LOOP)).toBeNull();
    expect((await loadPictureLine(fakeDb(), []))!('a', LOOP)).toBeNull();
  });
});

describe('the run\'s card: GET /api/feed/items/[id]', () => {
  const item = async (q: string) => {
    const { GET } = await import('@/app/api/feed/items/[id]/route');
    const res = await GET(new Request(`http://x/api/feed/items/i${q}`), { params: Promise.resolve({ id: 'i' }) });
    expect(res.status).toBe(200);
    return { res, item: (await res.json()).item };
  };
  const thin = LOOP.filter((_, i) => i % 4 === 0);
  beforeEach(() => {
    world.items = [{
      id: 'i', type: 'activity', author_athlete_id: 'runner', body: null, media: [], payload: null, occurred_at: '2026-11-20T06:00:00Z', like_count: 0, comment_count: 0,
      athletes: { id: 'runner', name: 'Dana', avatar_url: null, groups: null },
      athlete_activities: {
        id: 'a', athlete_id: 'runner', activity_name: 'Run', activity_type: 'running', start_time: '2026-11-20T06:00:00Z',
        distance: 10000, duration: 3000, route_preview: thin, route_preview_hd: null, has_polyline: true, splits: null, laps: null,
      },
    }];
  });

  it.each([['the runner', RUNNER], ['a coach', COACH], ['a teammate', { ...RUNNER, athleteId: 'mate' }]])('on, asked by %s: both lines are cut', async (_n, caller) => {
    who.caller = caller;
    const { res, item: { activity } } = await item('?route=full');
    expect(activity.routeCut).toBe(true);
    expect(nearest(activity.routePreview)).toBeGreaterThan(COVER);
    expect(nearest(activity.routeFull)).toBeGreaterThan(COVER);
    expect(activity.routeFull.length).toBeGreaterThan(activity.routePreview.length);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(JSON.stringify(activity)).not.toMatch(/start_lat|end_lat/);
    expect(nearest((await item('?for=picture')).item.activity.routePreview)).toBeGreaterThan(COVER);
  });
  it('on, not for a picture: the runner still sees the whole line', async () => {
    const { activity } = (await item('')).item;
    expect(activity.routePreview).toHaveLength(thin.length);
    expect(activity).not.toHaveProperty('routeCut');
  });
  it.each(NONE)('%s: no line in either place, and the rest of the run stays', async (_n, broken) => {
    broken();
    for (const q of ['?route=full', '?for=picture']) {
      const { activity } = (await item(q)).item;
      expect(activity).toMatchObject({ activityName: 'Run', distance: 10000, duration: 3000, routePreview: null, hasRoute: false, routeCut: true });
      expect(activity).not.toHaveProperty('routeFull');
      expect(JSON.stringify(activity)).not.toContain('"lat"');
    }
  });
  it('an under-21 runner has no line whatever the areas say', async () => {
    who.youth = ['runner'];
    expect((await item('?route=full')).item.activity.routePreview).toBeNull();
  });
  it('off: the whole track for the runner, and ?for=picture changes nothing', async () => {
    world.on = false;
    const { activity } = (await item('?route=full')).item;
    expect(activity.routeFull).toEqual(LOOP);
    expect(activity.routePreview).toEqual(thin);
    expect(activity).not.toHaveProperty('routeCut');
    expect(JSON.stringify(await item('?for=picture'))).toBe(JSON.stringify(await item('')));
  });
});

describe('the year\'s stories', () => {
  const moment = { activityId: 'a', key: 'fm', name: null, date: '2026-03-01', km: 42.2, seconds: 11_400, route: LOOP };
  const birthday = async (caller: Record<string, unknown> = RUNNER) => {
    who.caller = caller;
    const { GET } = await import('@/app/api/birthday-year/route');
    return (await (await GET(new Request('http://x/api/birthday-year?athleteId=runner'))).json()).story;
  };
  const annual = async () => {
    const { GET } = await import('@/app/api/stories/annual/route');
    return (await (await GET(new Request('http://x/api/stories/annual'))).json()).story;
  };
  beforeEach(() => { kept.stats.moment = moment; });

  it.each([['birthday', birthday], ['annual', annual]])('%s, on: the line is cut, and the kept numbers are not touched', async (_n, ask) => {
    const { stats } = await ask();
    expect(stats.moment).toMatchObject({ routeCut: true, seconds: 11_400 });
    expect(nearest(stats.moment.route)).toBeGreaterThan(COVER);
    expect(kept.stats.moment).toBe(moment);
  });
  it('birthday, opened by a coach or an admin: by the areas of the person whose year it is', async () => {
    for (const c of [COACH, BOSS]) expect(nearest((await birthday(c)).stats.moment.route)).toBeGreaterThan(COVER);
  });
  it.each(NONE)('%s: the slide stays, without a line', async (_n, broken) => {
    broken();
    for (const ask of [birthday, annual]) expect((await ask()).stats.moment).toMatchObject({ route: [], routeCut: true, seconds: 11_400, km: 42.2 });
  });
  it('off: as before, for the runner and for a teammate after another teammate', async () => {
    world.on = false;
    for (const ask of [birthday, annual]) expect((await ask()).stats.moment).toEqual(moment);
    const mate = { ...RUNNER, athleteId: 'mate' };
    for (const c of [mate, mate]) expect((await birthday(c)).stats.moment).toEqual({ ...moment, route: trimRouteEnds(LOOP) });
  });
});

describe('the week\'s story, asked again before a picture is sent', () => {
  const far = (route: Array<[number, number]>) => nearest(route.map(([lat, lng]) => ({ lat, lng })));
  it('on: the run\'s line, cut and thinned', async () => {
    const r = await weekPictureLine(fakeDb(), 'runner', 'a');
    expect(r.route!.length).toBeLessThanOrEqual(61);
    expect(far(r.route!)).toBeGreaterThan(COVER);
  });
  it('off: nothing is said', async () => { world.on = false; expect(await weekPictureLine(fakeDb(), 'runner', 'a')).toEqual({}); });
  it.each(NONE)('%s: no line', async (_n, broken) => { broken(); expect(await weekPictureLine(fakeDb(), 'runner', 'a')).toEqual({ routeCut: true }); });
  it('the story itself carries the same line and names the run; without a line the rest of the slide stays; off, as before', async () => {
    const step = { type: 'interval', durationType: 'distance', durationValue: 10_000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 300 };
    const plan = { sessions: [{ type: 'long_run', dayOfWeek: 5, name: 'long', steps: [step] }] };
    world.rows[0].splits = Array.from({ length: 10 }, () => ({ distance: 1000, averagePace: 290, duration: 290 }));
    const runs = [{ id: 'a', start_time: '2026-12-18T06:00:00', distance: 10_000 }];
    const long = () => longFor(fakeDb(), 'runner', plan as never, { weekStart: '2026-12-13', weekEnd: '2026-12-19' } as never, runs as never);
    const on = await long();
    expect(on).toMatchObject({ km: 10, routeCut: { run: 'a' }, route: (await weekPictureLine(fakeDb(), 'runner', 'a')).route });
    world.historyFails = true;
    const bare = await long();
    expect(bare).toMatchObject({ km: 10, onPlan: 10, routeCut: { run: 'a' } });
    expect(bare).not.toHaveProperty('route');
    world.on = false; clearHiddenAreas();
    const off = (await long())!;
    expect(off).not.toHaveProperty('routeCut');
    expect(far(off.route!)).toBeLessThan(2);
  });
  it('no run, somebody else\'s run, an under-21: no line', async () => {
    expect(await weekPictureLine(fakeDb(), 'runner', null)).toEqual({ routeCut: true });
    expect(await weekPictureLine(fakeDb(), 'other', 'a')).toEqual({ routeCut: true });
    who.youth = ['runner'];
    expect(await weekPictureLine(fakeDb(), 'runner', 'a')).toEqual({ routeCut: true });
  });
  it('the route answers it beside the list, for the caller\'s own run', async () => {
    const { GET } = await import('@/app/api/week-story/route');
    const ask = async () => (await GET(new Request('http://x/api/week-story?mode=share&from=2026-12-06&to=2026-12-19&run=a'))).json();
    expect(far((await ask()).route)).toBeGreaterThan(COVER);
    world.on = false; clearHiddenAreas();
    expect(await ask()).toEqual({ hidden: [] });
  });
});

describe('the pack stories: GET /api/pack-stories', () => {
  const day = async () => {
    who.caller = BOSS;
    const { GET } = await import('@/app/api/pack-stories/route');
    return (await GET(new Request('http://x/api/pack-stories?date=2026-12-22'))).json();
  };
  /** The drawn line's shape: its first point against its last, apart when the start is cut away. */
  const points = (b: { runs: Array<{ id: string; route: unknown[] | null }> }, id: string) => b.runs.find((r) => r.id === id)!.route;
  it('on: every run by its own runner\'s areas', async () => {
    world.rows = [run('a', 'runner', PAST), run('h', 'runner', LOOP), run('b', 'other', PAST)];
    const b = await day();
    expect(b.routeCut).toBe(true);
    expect(points(b, 'a')!.length).toBeLessThan(points(b, 'b')!.length * 0.75);
  });
  it.each(NONE.slice(0, 3))('%s: the runs stay, without lines', async (_n, broken) => {
    broken();
    expect((await day()).runs).toEqual([expect.objectContaining({ id: 'a', dist: 10_000, route: null })]);
  });
  it('off: as before', async () => {
    world.on = false;
    const { normaliseRoute } = await import('@/lib/pack-stories/build');
    const b = await day();
    expect(b).not.toHaveProperty('routeCut');
    expect(points(b, 'a')).toEqual(normaliseRoute(trimRouteEnds(LOOP)));
  });
});

describe('who may cut a line for a picture', () => {
  it.each([
    ['src/app/api/feed/items/[id]/route.ts', /loadPictureLine\(/], ['src/app/api/pack-stories/route.ts', /loadPictureLine\(/],
    ['src/lib/week-story/server.ts', /loadPictureLine\(/], ['src/app/api/birthday-year/route.ts', /pictureMoment\(/],
    ['src/app/api/stories/annual/route.ts', /pictureMoment\(/], ['src/components/share/PackShareFlow.tsx', /picture: true/],
  ])('%s', (p, re) => { expect(readFileSync(p, 'utf8')).toMatch(re); });
});
