import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { FEATURES, isAdminOnlyFeature } from '@/lib/features/flags';
import { clearHiddenAreas } from '@/lib/privacy/hidden-areas';
import { haversineM } from '@/lib/privacy/route-ends';

// GET /api/activities/[id]/share (switch `manager_share_run`): who gets it, what is refused and how, and that nothing about the runner
// is anywhere in the answer.

const MANAGER = '11111111-1111-4111-8111-111111111111';
const RUNNER = '22222222-2222-4222-8222-222222222222';
const RUN = '33333333-3333-4333-8333-333333333333';
const COPY = '44444444-4444-4444-8444-444444444444';
const FRIEND = '55555555-5555-4555-8555-555555555555';

/** Everything that says who ran, or that somebody typed. */
const IDENTITY = {
  name: 'ZZNAME', nick: 'ZZNICK', avatar: 'https://files.example/avatars/ZZAVATAR.jpg', email: 'zzmail@example.com', title: 'ZZTITLE', description: 'ZZDESCRIPTION',
  place: 'ZZPLACE', body: 'ZZBODY', media: `feed-media/${RUNNER}/ZZPHOTO.jpg`, mate: 'ZZMATE', comment: 'ZZCOMMENT', lap: 'ZZLAPNAME', point: 'ZZPOINT',
  garmin: '987650001', strava: '987650002', device: '987650003', stravaAthlete: '987650004', gpx: 'ZZGPX', handle: 'ZZHANDLE',
};

vi.mock('@/lib/maintenance', async (original) => ({
  ...(await original<typeof import('@/lib/maintenance')>()), readMaintenance: async () => ({ on: false, allow: [] }),
}));
type Who = { role: string; roles?: string[]; isStaff?: boolean; isSuperUser?: boolean; athleteId?: string | null; viewingAsBy?: string };
let who: Who | null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (who
    ? { ok: true, user: { email: 'm@example.com', athleteEmail: null, athleteId: MANAGER, roles: [who.role], isStaff: false, isSuperUser: false, canApprove: false, isCoreRunner: false, groupId: null, ...who } }
    : { ok: false, status: 401, error: 'Not signed in' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error, code: 'unauthenticated' }, { status: r.status }),
}));
let mem: ReturnType<typeof createMemoryDb>;
let fail: (q: QueryLog) => boolean;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

const { GET } = await import('@/app/api/activities/[id]/share/route');

const ENABLED = ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'];
const ATHLETE = ['id', 'name', 'nickname', 'avatar_url', 'email', 'strava_athlete_id', 'instagram', 'group_id', 'role', 'extra_roles', 'is_academy', 'status', 'approved', 'removed_at', 'birth_date', 'is_youth', 'default_hidden_fields'];
const ACTIVITY = ['id', 'athlete_id', 'source', 'garmin_activity_id', 'strava_activity_id', 'strava_gpx_url', 'device_id', 'activity_name', 'description', 'location_name', 'activity_type', 'start_time',
  'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'max_hr', 'calories', 'elevation_gain', 'splits', 'laps', 'gps_points', 'start_lat', 'start_lng', 'end_lat', 'end_lng'];
const CARD = ['id', 'activity_id', 'author_athlete_id', 'body', 'media', 'visibility', 'payload', 'deleted_at'];

/** A straight line of 3 km, a point every 30 m. */
const LINE = Array.from({ length: 101 }, (_, i) => ({ lat: 32 + (i * 30) / 111_195, lng: 34.8, t: IDENTITY.point }));
const lap = (distance: number, duration: number, step: number, intensityType: string) =>
  ({ distance, duration, averageHR: 151, wktStepIndex: step, intensityType, name: IDENTITY.lap, deviceId: IDENTITY.device });

const runner = () => mem.tables.athletes.find((a) => a.id === RUNNER)!;
const run = () => mem.tables.athlete_activities.find((a) => a.id === RUN)!;
const card = () => mem.tables.feed_items.find((f) => f.activity_id === RUN)!;
const switchOn = () => { mem.tables.feature_enablements.push({ feature: 'manager_share_run', scope_type: 'athlete', scope_id: MANAGER, enabled: true }); };
const areasOn = () => { mem.tables.feature_enablements.push({ feature: 'route_area_cut', scope_type: 'club', scope_id: '*', enabled: true }); };

beforeEach(() => {
  who = { role: 'admin', isStaff: true };
  fail = () => false;
  clearHiddenAreas();
  vi.unstubAllEnvs();
  vi.stubEnv('ROUTE_AREA_KEY', '');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mem = createMemoryDb({
    schema: { feature_enablements: ENABLED, athletes: ATHLETE, athlete_activities: ACTIVITY, feed_items: CARD },
    fail: (q) => (fail(q) ? { code: '57014', message: 'timeout' } : null),
  });
  mem.tables.athletes.push(
    { id: MANAGER, role: 'admin', extra_roles: [], status: 'active', birth_date: '1980-01-01' },
    {
      id: RUNNER, name: IDENTITY.name, nickname: IDENTITY.nick, avatar_url: IDENTITY.avatar, email: IDENTITY.email, strava_athlete_id: IDENTITY.stravaAthlete, instagram: IDENTITY.handle,
      role: 'runner', extra_roles: [], status: 'active', approved: true, removed_at: null, birth_date: '1990-05-05', is_youth: false, default_hidden_fields: null,
    },
  );
  mem.tables.athlete_activities.push({
    id: RUN, athlete_id: RUNNER, source: 'garmin', garmin_activity_id: IDENTITY.garmin, strava_activity_id: IDENTITY.strava, strava_gpx_url: IDENTITY.gpx, device_id: IDENTITY.device,
    activity_name: IDENTITY.title, description: IDENTITY.description, location_name: IDENTITY.place, activity_type: 'running', start_time: '2026-12-20T06:12:34+00:00',
    distance: 3000, duration: 900, moving_duration: 890, average_pace: 300, average_hr: 152, max_hr: 171, calories: 222, elevation_gain: 12,
    splits: null, laps: [lap(1000, 330, 0, 'WARMUP'), lap(500, 120, 1, 'ACTIVE'), lap(1500, 450, 2, 'COOLDOWN')], gps_points: LINE,
    start_lat: LINE[0].lat, start_lng: LINE[0].lng, end_lat: LINE[100].lat, end_lng: LINE[100].lng,
  });
  mem.tables.feed_items.push({
    id: 'card-1', activity_id: RUN, author_athlete_id: RUNNER, body: IDENTITY.body, media: [{ path: IDENTITY.media, url: IDENTITY.media }], visibility: 'club', deleted_at: null,
    payload: { tag: IDENTITY.mate, mates: [{ id: FRIEND, name: IDENTITY.mate }], comments: [IDENTITY.comment] },
  });
});

const ask = async (id = RUN) => {
  const res = await GET(new Request(`https://madregot.app/api/activities/${id}/share`, { headers: { authorization: 'Bearer x' } }), { params: Promise.resolve({ id }) });
  const text = await res.text();
  return { status: res.status, text, headers: JSON.stringify([...res.headers]), body: JSON.parse(text) };
};
const REFUSED = { error: 'run_not_shareable', code: 'run_not_shareable' };
const refused = async (id?: string) => { const r = await ask(id); expect([r.status, r.body]).toEqual([404, REFUSED]); };

describe('the switch', () => {
  it('is off by default and only an admin turns it on', () => {
    expect(FEATURES.manager_share_run.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('manager_share_run')).toBe(true);
  });
  it('off: 404 feature_off for everybody, and no run is read', async () => {
    for (const w of [{ role: 'admin', isStaff: true }, { role: 'runner' }, { role: 'runner', isSuperUser: true }]) {
      who = w;
      const r = await ask();
      expect([r.status, r.body]).toEqual([404, { error: 'feature_off', code: 'feature_off' }]);
    }
    expect(mem.log.some((q) => q.table === 'athlete_activities' || q.table === 'feed_items')).toBe(false);
  });
  it('not read: 503, never open', async () => {
    switchOn();
    fail = (q) => q.table === 'feature_enablements';
    expect((await ask()).status).toBe(503);
  });
});

describe('who may', () => {
  beforeEach(switchOn);
  it.each<[string, Who]>([
    ['admin', { role: 'admin', isStaff: true }],
    ['admin beside another role', { role: 'coach', roles: ['coach', 'admin'], isStaff: true }],
    ['super user', { role: 'runner', isSuperUser: true }],
  ])('%s: yes', async (_n, w) => { who = w; expect((await ask()).status).toBe(200); });
  it.each<[string, Who]>([
    ['runner', { role: 'runner' }],
    ['the runner of the run', { role: 'runner', athleteId: RUNNER }],
    ['core runner', { role: 'core_runner' }],
    ['coach', { role: 'coach', isStaff: true }],
    ['academy coach', { role: 'academy_coach', isStaff: true }],
    ['academy manager', { role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true }],
    ['coach who is an academy manager', { role: 'coach', roles: ['coach', 'academy_manager'], isStaff: true }],
    ['pack leader', { role: 'runner', roles: ['runner', 'pack_leader'] }],
  ])('%s: no', async (_n, w) => {
    who = w;
    if (w.athleteId) mem.tables.feature_enablements.push({ feature: 'manager_share_run', scope_type: 'athlete', scope_id: w.athleteId, enabled: true });
    const r = await ask();
    expect([r.status, r.body.code]).toEqual([403, 'forbidden']);
    expect(mem.log.some((q) => q.table === 'athlete_activities')).toBe(false);
  });
  it('nobody while viewing as somebody, and nobody signed out', async () => {
    who = { role: 'admin', isStaff: true, viewingAsBy: 'other@example.com' };
    expect([(await ask()).status, (await ask()).body.code]).toEqual([403, 'view_as_read_only']);
    who = null;
    expect((await ask()).status).toBe(401);
  });
});

describe('the answer', () => {
  beforeEach(switchOn);
  it('has these fields and no others', async () => {
    areasOn(); vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40)); clearHiddenAreas();
    const { body, headers } = await ask();
    expect(Object.keys(body)).toEqual(['run']);
    expect(body.run).toEqual({
      kind: 'run', title: { he: 'ריצה', en: 'Running' }, date: '2026-12-20', distance: 3000, duration: 900, movingDuration: 890, averagePace: 300, averageHr: 152, maxHr: 171,
      calories: 222, elevationGain: 12, paceBands: expect.any(Array),
      lapBands: [{ m: 1000, pace: 330, hr: 151 }, { m: 500, pace: 240, hr: 151 }, { m: 1500, pace: 300, hr: 151 }],
      stepBands: [{ m: 1000, pace: 330, kind: 'warmup', hr: 151 }, { m: 500, pace: 240, kind: 'active', hr: 151 }, { m: 1500, pace: 300, kind: 'cooldown', hr: 151 }],
      route: expect.any(Array),
    });
    for (const p of body.run.route) expect(Object.keys(p)).toEqual(['lat', 'lng']);
    expect(headers).toContain('no-store');
  });
  it('carries nothing about who ran, in the body or in the headers', async () => {
    for (const areas of [false, true]) {
      if (areas) { areasOn(); vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40)); clearHiddenAreas(); }
      const { status, text, headers } = await ask();
      expect(status).toBe(200);
      for (const secret of [...Object.values(IDENTITY), RUNNER, FRIEND, MANAGER, RUN, 'card-1', '06:12', 'ZZ', '98765', '1990']) {
        expect(text + headers, secret).not.toContain(secret);
      }
    }
  });
  it('does not even read the name, the text or the ids of the source', async () => {
    await ask();
    const read = mem.log.filter((q) => q.table !== 'feature_enablements' && !q.filters.includes(`id=eq.${MANAGER}`)).map((q) => q.columns).join(' ');
    expect(read).not.toMatch(/\*|name|avatar|email|description|body|media|garmin|strava|source|device|location/);
  });
  it.each([['trail_running', 'trail', 'Trail Running'], ['treadmill_running', 'treadmill', 'Treadmill Running'], ['track_running', 'track', 'Track Running'], [null, 'run', 'Running']])('%s is called by its kind', async (type, kind, en) => {
    run().activity_type = type;
    const { body } = await ask();
    expect([body.run.kind, body.run.title.en]).toEqual([kind, en]);
  });
  it('writes nothing', async () => {
    await ask();
    expect(mem.log.every((q) => q.op === 'select')).toBe(true);
  });
});

describe("the runner's own choices", () => {
  beforeEach(switchOn);
  const places: Array<[string, (f: string[]) => void]> = [
    ['on this run', (f) => { card().payload = { ...card().payload, hiddenFields: f }; }],
    ['by default', (f) => { runner().default_hidden_fields = f; }],
    ['on a second recording', (f) => {
      mem.tables.athlete_activities.push({ id: COPY, athlete_id: RUNNER, start_time: '2026-12-20T06:14:00+00:00' });
      mem.tables.feed_items.push({ activity_id: COPY, visibility: 'club', deleted_at: '2026-12-21T00:00:00Z', payload: { hiddenFields: f } });
    }],
  ];
  it.each(places)('%s: a stored pace is ignored (31.12.2026): the times stay', async (_n, hide) => {
    hide(['pace']);
    const run = (await ask()).body.run;
    expect(run).toMatchObject({ duration: 900, movingDuration: 890, averagePace: 300, averageHr: 152, distance: 3000 });
    expect(run.paceBands).not.toBeNull();
    expect(run.lapBands).not.toBeNull();
    expect(run.stepBands).not.toBeNull();
  });
  it.each(places)('%s: heart rate and calories', async (_n, hide) => {
    hide(['heart_rate', 'calories']);
    const { body, text } = await ask();
    expect(body.run).toMatchObject({ averageHr: null, maxHr: null, calories: null, averagePace: 300 });
    expect(text).not.toContain('"hr"');
  });
  it('a list that is not a list hides everything that can be hidden (heart rate, calories; not pace)', async () => {
    runner().default_hidden_fields = 'pace';
    expect((await ask()).body.run).toMatchObject({ averagePace: 300, averageHr: null, calories: null });
  });
});

describe('the line', () => {
  beforeEach(switchOn);
  const farFromEnds = (route: Array<{ lat: number; lng: number }>) => {
    for (const p of route) for (const end of [LINE[0], LINE[100]]) expect(haversineM(p, end)).toBeGreaterThan(199);
  };
  it('none while the areas are off: only the ends would be cut', async () => {
    const { status, body } = await ask();
    expect([status, body.run.route]).toEqual([200, null]);
  });
  it('with the areas on, it is cut by them: no start and no finish', async () => {
    areasOn(); vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40)); clearHiddenAreas();
    const { route } = (await ask()).body.run;
    expect(route.length).toBeGreaterThan(1);
    expect(route.length).toBeLessThan(LINE.length);
    farFromEnds(route);
  });
  it('none when it can not be cut: no setting, areas not read, a short run, no points', async () => {
    areasOn(); clearHiddenAreas();
    expect((await ask()).body.run.route).toBeNull();
    vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40)); clearHiddenAreas();
    fail = (q) => q.table === 'athlete_activities' && !!q.columns?.includes('end_lat');
    expect((await ask()).body.run.route).toBeNull();
    fail = () => false;
    run().gps_points = LINE.slice(0, 10);
    expect((await ask()).body.run.route).toBeNull();
    run().gps_points = null;
    expect((await ask()).body.run.route).toBeNull();
  });
});

describe('refused, always with the same answer', () => {
  beforeEach(switchOn);
  const day = (years: number, days = 0) => {
    const d = new Date(Date.now() + days * 86_400_000);
    d.setUTCFullYear(d.getUTCFullYear() - years);
    return d.toISOString().slice(0, 10);
  };
  it('no such run, and an id that is not one', async () => {
    await refused(FRIEND);
    await refused('abc');
    await refused('-'.repeat(36));
  });
  it.each<[string, () => void]>([
    ['only me', () => { card().visibility = 'private'; }],
    ['only for the pack', () => { card().visibility = 'group'; }],
    ['visibility not known', () => { card().visibility = null; }],
    ['the card was deleted', () => { card().deleted_at = '2026-12-21T00:00:00Z'; }],
    ['no card', () => { mem.tables.feed_items.length = 0; }],
    ['a second recording is only me', () => {
      mem.tables.athlete_activities.push({ id: COPY, athlete_id: RUNNER, start_time: '2026-12-20T06:05:00+00:00' });
      mem.tables.feed_items.push({ activity_id: COPY, visibility: 'private', payload: null, deleted_at: null });
    }],
    ['under 21', () => { runner().birth_date = day(21, 3); }],
    ['marked as youth', () => { runner().is_youth = true; }],
    ['no birth date', () => { runner().birth_date = null; }],
    ['a birth date that is not one', () => { runner().birth_date = 'soon'; }],
    ['removed', () => { runner().status = 'removed'; }],
    ['left', () => { runner().removed_at = '2026-12-01T00:00:00Z'; }],
    ['disconnected', () => { runner().status = 'disconnected'; }],
    ['waiting for approval', () => { runner().approved = false; }],
    ['the runner is gone', () => { mem.tables.athletes.splice(1, 1); }],
    ['a run of nobody', () => { run().athlete_id = null; }],
    ['not a run', () => { run().activity_type = 'strength_training'; }],
  ])('%s', async (_n, set) => { set(); await refused(); });
  it('somebody of 21 is shared', async () => {
    runner().birth_date = day(21, -3);
    expect((await ask()).status).toBe(200);
  });
  it.each<[string, (q: QueryLog) => boolean]>([
    ['the run', (q) => q.table === 'athlete_activities' && !!q.columns?.includes('distance')],
    ['the second recordings', (q) => q.table === 'athlete_activities' && q.columns === 'id'],
    ['the cards', (q) => q.table === 'feed_items'],
    ['the runner', (q) => q.table === 'athletes' && !!q.columns?.includes('birth_date')],
  ])('not read: %s', async (_n, f) => { fail = f; await refused(); });
  it('before the youth column there is the birth date alone', async () => {
    const at = ATHLETE.indexOf('is_youth');
    ATHLETE.splice(at, 1);
    try {
      expect((await ask()).status).toBe(200);
      runner().birth_date = day(20);
      await refused();
    } finally { ATHLETE.splice(at, 0, 'is_youth'); }
  });
});
