import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { COACH_ID } from '@/lib/constants';
import { FEATURES } from '@/lib/features/flags';
import { clearYouthCache } from '@/lib/youth/world';
import { chosenTrack, nextZoomDate, parseSeason, splitContent, trackOf, validGoalTitle } from '@/lib/academy/online';

/**
 * The online academy (set 13.12, native r-academy-online, flag native_academy_online): the pure rules,
 * then every route against an in-memory DB — the member reads only their own home and ticks only their own
 * goals; the trainee's coaches and the manager add / list / remove; another coach, a runner, flag off and
 * the pre-411 schema each get the answer the app expects. Shapes match AcademyOnlineModel.swift (AOParse).
 */

const TRAINEE = uid(), OTHER_TRAINEE = uid(), COACH = uid(), OTHER_COACH = uid(), MANAGER = uid(), RUNNER = uid();

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────────────

describe('online academy rules', () => {
  it('track: only "online" is online; null / junk is frontal', () => {
    expect(trackOf('online')).toBe('online');
    expect(trackOf(null)).toBe('frontal');
    expect(trackOf('zoom')).toBe('frontal');
    expect([chosenTrack('online'), chosenTrack('frontal'), chosenTrack(null), chosenTrack('zoom')]).toEqual(['online', 'frontal', null, null]);
  });

  it('goal titles: trimmed, 1…120 characters', () => {
    expect(validGoalTitle('  שלוש ריצות  ')).toBe('שלוש ריצות');
    expect(validGoalTitle('   ')).toBeNull();
    expect(validGoalTitle('א'.repeat(121))).toBeNull();
    expect(validGoalTitle(5)).toBeNull();
  });

  it('next Zoom every 14 days from the first, as AORules.nextZoom', () => {
    expect(nextZoomDate('2026-11-02', 14, '2026-10-01')).toBe('2026-11-02');
    expect(nextZoomDate('2026-11-02', 14, '2026-11-16')).toBe('2026-11-16');
    expect(nextZoomDate('2026-11-02', 14, '2026-11-17')).toBe('2026-11-30');
    expect(nextZoomDate(null, 14, '2026-11-17')).toBeNull();
  });

  it('season: one https link; bad fields drop out; no link → no next date', () => {
    const s = parseSeason(JSON.stringify({ name: 'חורף', zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-11-02', zoomTime: '20:30' }), '2026-12-13');
    expect(s).toEqual({ name: 'חורף', zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-11-02', zoomTime: '20:30', zoomEveryDays: 14, zoomNextDate: '2026-12-14' });
    expect(parseSeason(JSON.stringify({ zoomLink: 'http://zoom.us/j/1', zoomTime: '25:00' }), '2026-12-13'))
      .toMatchObject({ zoomLink: null, zoomTime: null, zoomNextDate: null });
    expect(parseSeason('not json', '2026-12-13')).toBeNull();
    expect(parseSeason(null, '2026-12-13')).toBeNull();
  });

  it('content vs events: academy + club only, past events dropped, soonest first', () => {
    const rows = [
      { id: 'c1', kind: 'content', title: 'תזונה', audience: 'academy', created_at: '2026-12-08T10:00:00Z', link: 'javascript:x' },
      { id: 'c2', kind: 'content', title: 'לדבוקה', audience: 'pack', created_at: '2026-12-09T10:00:00Z' },
      { id: 'e1', kind: 'event', title: 'מרוץ', audience: 'club', date: '2026-12-20', start_time: '07:00:00' },
      { id: 'z1', kind: 'zoom', title: 'הרצאה', audience: 'academy', date: '2026-12-15' },
      { id: 'e0', kind: 'event', title: 'עבר', audience: 'academy', date: '2026-12-01' },
    ];
    const { content, events } = splitContent(rows, '2026-12-13');
    expect(content).toEqual([{ id: 'c1', title: 'תזונה', body: null, link: null, date: '2026-12-08' }]);
    expect(events).toEqual([
      { id: 'z1', title: 'הרצאה', date: '2026-12-15', startTime: null, location: 'זום' },
      { id: 'e1', title: 'מרוץ', date: '2026-12-20', startTime: '07:00', location: null },
    ]);
  });
});

// ── routes ───────────────────────────────────────────────────────────────────────────────────────────────

type Caller = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; role: string; roles: string[]; viewingAsBy?: string };
const caller: { current: Caller } = { current: { athleteId: TRAINEE, isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'] } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => (r.headers.get('authorization')
    ? { denied: null, caller: { email: 'x', canApprove: false, isCoreRunner: false, ...caller.current } }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: {} }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
/** `current` = the online academy; `choice` = the manager's choice of a track, a switch of its own. */
const flagOn = { current: true, choice: true };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string) => (f === 'academy_track_choice' ? flagOn.choice : flagOn.current) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-13' }));

const { GET: ME } = await import('@/app/api/academy/online/me/route');
const { GET: LIST, POST: ADD } = await import('@/app/api/academy/online/goals/route');
const { PATCH: TICK, DELETE: REMOVE } = await import('@/app/api/academy/online/goals/[id]/route');
const { PUT: SET_TRACK } = await import('@/app/api/academy/online/track/route');
const { GET: GET_SEASON, PUT: SET_SEASON } = await import('@/app/api/academy/online/season/route');

const H = { authorization: 'Bearer t', 'content-type': 'application/json' };
const json = async (r: Response) => ({ status: r.status, body: r.status === 204 ? null : await r.json() });
const me = (headers: Record<string, string> = H) => ME(new Request('http://x/api/academy/online/me', { headers }));
const list = (athleteId: string) => LIST(new Request(`http://x/api/academy/online/goals?athleteId=${athleteId}`, { headers: H }));
const add = (body: unknown) => ADD(new Request('http://x/api/academy/online/goals', { method: 'POST', headers: H, body: JSON.stringify(body) }));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const tick = (id: string, done: unknown) => TICK(new Request(`http://x/api/academy/online/goals/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ done }) }), ctx(id));
const setTrack = (body: unknown, headers: Record<string, string> = H) => SET_TRACK(new Request('http://x/api/academy/online/track', { method: 'PUT', headers, body: JSON.stringify(body) }));
const setSeason = (body: unknown, headers: Record<string, string> = H) => SET_SEASON(new Request('http://x/api/academy/online/season', { method: 'PUT', headers, body: JSON.stringify(body) }));
const getSeason = (headers: Record<string, string> = H) => GET_SEASON(new Request('http://x/api/academy/online/season', { headers }));
const remove = (id: string) => REMOVE(new Request(`http://x/api/academy/online/goals/${id}`, { method: 'DELETE', headers: H }), ctx(id));

const as = (athleteId: string, kind: 'trainee' | 'coach' | 'manager' | 'runner') => {
  caller.current = {
    trainee: { athleteId, isStaff: false, isSuperUser: false, role: 'academy_user', roles: ['academy_user'] },
    coach: { athleteId, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'] },
    manager: { athleteId, isStaff: true, isSuperUser: false, role: 'academy_manager', roles: ['academy_manager'] },
    runner: { athleteId, isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] },
  }[kind];
};

const ATHLETE_COLS = ['id', 'name', 'coach_id', 'role', 'extra_roles', 'is_academy', 'is_youth', 'academy_track', 'academy_track_source', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec'];
function makeDb(opts: { migrated?: boolean; without?: string[] } = {}) {
  const migrated = opts.migrated ?? true;
  const without = opts.without ?? [];
  db = createMemoryDb({
    schema: {
      athletes: ATHLETE_COLS.filter((c) => !without.includes(c) && (migrated || !c.startsWith('academy_track'))),
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      app_settings: ['key', 'value', 'updated_at'],
      content_items: ['id', 'kind', 'title', 'body', 'date', 'start_time', 'link', 'audience', 'pack_id', 'event_id', 'created_at'],
      ...(migrated ? { academy_online_goals: ['id', 'athlete_id', 'set_by', 'text', 'done', 'done_at', 'created_at'] } : {}),
    },
    defaults: migrated ? { academy_online_goals: () => ({ id: uid(), created_at: new Date().toISOString(), done_at: null }) } : {},
  });
  db.tables.athletes.push(
    { id: TRAINEE, name: 'נועה', coach_id: COACH_ID, is_academy: true, ...(migrated ? { academy_track: 'online' } : {}), academy_coach_id: COACH },
    { id: OTHER_TRAINEE, name: 'עומר', coach_id: COACH_ID, is_academy: true, ...(migrated ? { academy_track: null } : {}), academy_coach_id: OTHER_COACH },
    { id: COACH, name: 'דן', coach_id: COACH_ID, is_academy: false, academy_coach_id: null },
    { id: OTHER_COACH, name: 'רוני', coach_id: COACH_ID, is_academy: false, academy_coach_id: null },
    { id: MANAGER, name: 'מנהלת', coach_id: COACH_ID, is_academy: false, academy_coach_id: null },
    { id: RUNNER, name: 'רץ', coach_id: COACH_ID, is_academy: false, academy_coach_id: null },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH }, { athlete_id: OTHER_TRAINEE, coach_id: OTHER_COACH });
  db.tables.app_settings.push({ key: 'academy_online_season', value: JSON.stringify({ name: 'עונת חורף 2026', zoomLink: 'https://zoom.us/j/123456', zoomFirstDate: '2026-11-02', zoomTime: '20:30' }) });
  db.tables.content_items.push(
    { id: uid(), kind: 'content', title: 'תזונה לפני מרתון', body: 'מה אוכלים', audience: 'academy', created_at: '2026-12-08T08:00:00Z', link: 'https://madregot.app' },
    { id: uid(), kind: 'event', title: 'מרוץ חנוכה', audience: 'club', date: '2026-12-20', start_time: '07:00:00', event_id: uid(), created_at: '2026-12-01T08:00:00Z' },
    { id: uid(), kind: 'content', title: 'סודי לדבוקה', audience: 'pack', pack_id: uid(), created_at: '2026-12-09T08:00:00Z' },
  );
}

beforeEach(() => {
  makeDb();
  clearYouthCache();
  flagOn.current = true;
  flagOn.choice = true;
  as(TRAINEE, 'trainee');
});

/** The AOParse.home shape: every field the app reads, with its type. */
function expectAOHome(b: Record<string, any>) {
  expect(typeof b.track).toBe('string');
  expect(b.coach === null || typeof b.coach.name === 'string').toBe(true);
  for (const c of b.content) expect(c).toEqual({ id: expect.any(String), title: expect.any(String), body: expect.toBeOneOf([null, expect.any(String)]), link: expect.toBeOneOf([null, expect.any(String)]), date: expect.toBeOneOf([null, expect.any(String)]) });
  for (const e of b.events) expect(Object.keys(e).sort()).toEqual(['date', 'id', 'location', 'startTime', 'title']);
  for (const g of b.goals) expect(Object.keys(g).sort()).toEqual(['done', 'doneAt', 'id', 'title']);
}

describe('GET /api/academy/online/me', () => {
  it('the member: online track, own coach, season Zoom, academy content + upcoming events, own goals', async () => {
    db.tables.academy_online_goals.push(
      { id: uid(), athlete_id: TRAINEE, set_by: COACH, text: 'שלוש ריצות בשבוע', done: true, done_at: '2026-12-10T10:00:00Z', created_at: '2026-12-01T00:00:00Z' },
      { id: uid(), athlete_id: OTHER_TRAINEE, set_by: OTHER_COACH, text: 'של מישהו אחר', done: false, done_at: null, created_at: '2026-12-01T00:00:00Z' },
    );
    const r = await json(await me());
    expect(r.status).toBe(200);
    expectAOHome(r.body);
    expectIosContract('academy-online.me', r.body);
    expect(r.body).toMatchObject({
      track: 'online',
      coach: { name: 'דן' },
      season: { name: 'עונת חורף 2026', zoomLink: 'https://zoom.us/j/123456', zoomEveryDays: 14, zoomNextDate: '2026-12-14', zoomTime: '20:30' },
      events: [{ title: 'מרוץ חנוכה', date: '2026-12-20', startTime: '07:00' }],
      goals: [{ title: 'שלוש ריצות בשבוע', done: true }],
    });
    expect(r.body.content.map((c: { title: string }) => c.title)).toEqual(['תזונה לפני מרתון']);
    expect(JSON.stringify(r.body)).not.toContain('של מישהו אחר');
    expect(JSON.stringify(r.body)).not.toContain('סודי לדבוקה');
  });

  it('identity is the JWT: a query athleteId changes nothing', async () => {
    const r = await json(await ME(new Request(`http://x/api/academy/online/me?athleteId=${OTHER_TRAINEE}`, { headers: H })));
    expect(r.body.track).toBe('online');
    expect(r.body.coach).toEqual({ name: 'דן' });
  });

  it('a frontal trainee reads "frontal"; a runner outside the academy is 403', async () => {
    as(OTHER_TRAINEE, 'trainee');
    expect((await json(await me())).body.track).toBe('frontal');
    as(RUNNER, 'runner');
    expect(await json(await me())).toMatchObject({ status: 403, body: { code: 'not_academy' } });
  });

  it('flag off → 404 (the app says "not available yet"); no session → 401', async () => {
    flagOn.current = false;
    expect((await me()).status).toBe(404);
    flagOn.current = true;
    expect((await me({})).status).toBe(401);
  });

  it('before migration 411: frontal, no goals, still 200', async () => {
    makeDb({ migrated: false });
    const r = await json(await me());
    expect(r).toMatchObject({ status: 200, body: { track: 'frontal', goals: [] } });
  });
});

describe('goals', () => {
  it('the coach adds; the member sees and ticks; the coach removes', async () => {
    as(COACH, 'coach');
    const a = await json(await add({ athleteId: TRAINEE, title: '  שני אימוני כוח בשבוע ' }));
    expect(a).toMatchObject({ status: 201, body: { goal: { title: 'שני אימוני כוח בשבוע', done: false, doneAt: null } } });
    expectIosContract('academy-online.goals.create', a.body);
    const id = a.body.goal.id as string;
    expect(db.tables.academy_online_goals[0]).toMatchObject({ athlete_id: TRAINEE, set_by: COACH });
    const l = await json(await list(TRAINEE));
    expectIosContract('academy-online.goals.list', l.body);
    expect(l.body.goals.map((g: { id: string }) => g.id)).toEqual([id]);

    as(TRAINEE, 'trainee');
    const t = await json(await tick(id, true));
    expect(t).toMatchObject({ status: 200, body: { goal: { id, done: true, doneAt: expect.any(String) } } });
    expectIosContract('academy-online.goals.update', t.body);
    expect((await json(await tick(id, false))).body.goal).toMatchObject({ done: false, doneAt: null });

    as(COACH, 'coach');
    expect((await remove(id)).status).toBe(204);
    expect(db.tables.academy_online_goals).toEqual([]);
  });

  it('the manager may manage any trainee; another coach may not', async () => {
    as(MANAGER, 'manager');
    expect((await add({ athleteId: OTHER_TRAINEE, title: 'מטרה' })).status).toBe(201);
    as(COACH, 'coach');
    expect(await json(await list(OTHER_TRAINEE))).toMatchObject({ status: 403, body: { code: 'not_your_trainee' } });
    expect((await add({ athleteId: OTHER_TRAINEE, title: 'לא שלי' })).status).toBe(403);
    expect((await remove(db.tables.academy_online_goals[0].id)).status).toBe(403);
    expect(db.tables.academy_online_goals).toHaveLength(1);
  });

  it('a member can neither list, add nor remove — not even their own', async () => {
    as(TRAINEE, 'trainee');
    expect((await list(TRAINEE)).status).toBe(403);
    expect((await add({ athleteId: TRAINEE, title: 'אני אחליט' })).status).toBe(403);
    as(COACH, 'coach');
    const id = (await json(await add({ athleteId: TRAINEE, title: 'מטרה' }))).body.goal.id as string;
    as(TRAINEE, 'trainee');
    expect((await remove(id)).status).toBe(403);
  });

  it("ticking someone else's goal is the same 404 as a missing one — staff included", async () => {
    as(OTHER_COACH, 'coach');
    const id = (await json(await add({ athleteId: OTHER_TRAINEE, title: 'של עומר' }))).body.goal.id as string;
    as(TRAINEE, 'trainee');
    expect(await json(await tick(id, true))).toMatchObject({ status: 404, body: { code: 'not_found' } });
    as(OTHER_COACH, 'coach');
    expect((await tick(id, true)).status).toBe(404);
    expect((await tick(uid(), true)).status).toBe(404);
    expect(db.tables.academy_online_goals[0].done).toBe(false);
  });

  it('validation: athleteId, title 1–120, done boolean; a non-academy athlete is 400', async () => {
    as(COACH, 'coach');
    expect((await add({ title: 'x' })).status).toBe(400);
    expect((await add({ athleteId: TRAINEE, title: 'א'.repeat(121) })).status).toBe(400);
    expect(await json(await add({ athleteId: RUNNER, title: 'x' }))).toMatchObject({ status: 403 });
    as(MANAGER, 'manager');
    expect(await json(await add({ athleteId: RUNNER, title: 'x' }))).toMatchObject({ status: 400, body: { code: 'not_academy' } });
    as(TRAINEE, 'trainee');
    expect((await tick(uid(), 'yes')).status).toBe(400);
  });

  it('view-as never writes', async () => {
    caller.current = { ...caller.current, viewingAsBy: MANAGER };
    expect(await json(await tick(uid(), true))).toMatchObject({ status: 403, body: { code: 'view_as' } });
  });

  it('flag off → 404 everywhere; before 411 → 503 unavailable', async () => {
    as(COACH, 'coach');
    flagOn.current = false;
    expect((await list(TRAINEE)).status).toBe(404);
    expect((await add({ athleteId: TRAINEE, title: 'x' })).status).toBe(404);
    flagOn.current = true;
    makeDb({ migrated: false });
    expect(await json(await list(TRAINEE))).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    expect((await add({ athleteId: TRAINEE, title: 'x' })).status).toBe(503);
  });
});

describe('staff: PUT /api/academy/online/track', () => {
  const rowOf = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
  const trackOfRow = (id: string) => rowOf(id)?.academy_track;

  it('works while the online academy is closed, says a person chose, and the trainee sees nothing of it', async () => {
    expect(FEATURES.academy_track_choice.defaultEnabled).toBe(true);
    flagOn.current = false;
    as(MANAGER, 'manager');
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toEqual({ status: 200, body: { athleteId: OTHER_TRAINEE, track: 'online' } });
    expect(rowOf(OTHER_TRAINEE)).toMatchObject({ academy_track: 'online', academy_track_source: 'staff', academy_coach_id: OTHER_COACH });
    expect((await getSeason()).status).toBe(404);
    as(OTHER_TRAINEE, 'trainee');
    expect((await me()).status).toBe(404);
  });

  it('back to "not chosen" is an explicit null, and takes the mark with it', async () => {
    as(MANAGER, 'manager');
    rowOf(TRAINEE).academy_track_source = 'staff';
    expect(await json(await setTrack({ athleteId: TRAINEE, track: null }))).toEqual({ status: 200, body: { athleteId: TRAINEE, track: null } });
    expect(rowOf(TRAINEE)).toMatchObject({ academy_track: null, academy_track_source: null });
  });

  it('before 420 the track is saved without who chose it', async () => {
    makeDb({ without: ['academy_track_source'] });
    as(MANAGER, 'manager');
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'frontal' })).status).toBe(200);
    expect(trackOfRow(OTHER_TRAINEE)).toBe('frontal');
  });

  it('an under-21 member has no track to choose; with no such column nobody is one', async () => {
    as(MANAGER, 'manager');
    rowOf(OTHER_TRAINEE).is_youth = true;
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toMatchObject({ status: 400, body: { code: 'u21_member' } });
    expect(trackOfRow(OTHER_TRAINEE)).toBeNull();
    for (const held of [{ role: 'u21' }, { role: 'runner', extra_roles: ['u21'] }]) {
      makeDb();
      Object.assign(rowOf(OTHER_TRAINEE), held);
      expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toMatchObject({ status: 400, body: { code: 'u21_member' } });
    }
    makeDb({ without: ['is_youth', 'extra_roles'] });
    rowOf(OTHER_TRAINEE).role = 'u21';
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' })).status).toBe(400);
    rowOf(OTHER_TRAINEE).role = 'runner';
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' })).status).toBe(200);
  });

  it('an admin chooses too', async () => {
    caller.current = { athleteId: MANAGER, isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'] };
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' })).status).toBe(200);
  });

  it('the manager moves a trainee to online and back; /me follows', async () => {
    as(MANAGER, 'manager');
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toEqual({ status: 200, body: { athleteId: OTHER_TRAINEE, track: 'online' } });
    expect(trackOfRow(OTHER_TRAINEE)).toBe('online');
    as(OTHER_TRAINEE, 'trainee');
    expect((await json(await me())).body.track).toBe('online');
    as(MANAGER, 'manager');
    expect((await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'frontal' }))).body.track).toBe('frontal');
    expect(trackOfRow(OTHER_TRAINEE)).toBe('frontal');
  });

  it('no session 401; a runner / trainee 403 staff_required; a coach 403 manager_required; view-as 403', async () => {
    as(MANAGER, 'manager');
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }, { 'content-type': 'application/json' })).status).toBe(401);
    as(RUNNER, 'runner');
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    as(TRAINEE, 'trainee');
    expect(await json(await setTrack({ athleteId: TRAINEE, track: 'frontal' }))).toMatchObject({ status: 403, body: { code: 'staff_required' } });
    as(OTHER_COACH, 'coach');
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toMatchObject({ status: 403, body: { code: 'manager_required' } });
    as(MANAGER, 'manager');
    caller.current = { ...caller.current, viewingAsBy: MANAGER };
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toMatchObject({ status: 403, body: { code: 'view_as' } });
    expect(trackOfRow(OTHER_TRAINEE)).toBeNull();
    expect(trackOfRow(TRAINEE)).toBe('online');
  });

  it('400 on bad input; 404 unknown athlete; 400 not_academy; flag off 404; before 411 503', async () => {
    as(MANAGER, 'manager');
    expect((await setTrack({ track: 'online' })).status).toBe(400);
    expect((await setTrack({ athleteId: 'nope', track: 'online' })).status).toBe(400);
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'zoom' })).status).toBe(400);
    expect((await setTrack({ athleteId: OTHER_TRAINEE })).status).toBe(400);
    expect(await json(await setTrack({ athleteId: uid(), track: 'online' }))).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await json(await setTrack({ athleteId: RUNNER, track: 'online' }))).toMatchObject({ status: 400, body: { code: 'not_academy' } });
    flagOn.choice = false;
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' })).status).toBe(200); // the online pane's own move
    flagOn.current = false;
    expect((await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' })).status).toBe(404);
    flagOn.choice = true;
    makeDb({ migrated: false });
    expect(await json(await setTrack({ athleteId: OTHER_TRAINEE, track: 'online' }))).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  });
});

describe('staff: /api/academy/online/season', () => {
  const stored = () => JSON.parse(String(db.tables.app_settings.find((r) => r.key === 'academy_online_season')?.value));

  it('staff set the Zoom link; /me reads the new season', async () => {
    as(COACH, 'coach');
    const r = await json(await setSeason({ name: ' עונת אביב 2027 ', zoomLink: 'https://zoom.us/j/999', zoomFirstDate: '2026-12-15', zoomTime: '21:00', zoomEveryDays: 7 }));
    expect(r).toEqual({ status: 200, body: { season: { name: 'עונת אביב 2027', zoomLink: 'https://zoom.us/j/999', zoomFirstDate: '2026-12-15', zoomTime: '21:00', zoomEveryDays: 7, zoomNextDate: '2026-12-15' } } });
    expect(db.tables.app_settings.filter((x) => x.key === 'academy_online_season')).toHaveLength(1);
    expect(stored()).toMatchObject({ zoomLink: 'https://zoom.us/j/999', zoomEveryDays: 7 });
    expect((await json(await getSeason())).body.season).toEqual(r.body.season);
    as(TRAINEE, 'trainee');
    expect((await json(await me())).body.season).toMatchObject({ zoomLink: 'https://zoom.us/j/999', zoomNextDate: '2026-12-15' });
  });

  it('zoomLink null takes the link down; the season stays', async () => {
    as(MANAGER, 'manager');
    const r = await json(await setSeason({ name: 'חורף', zoomLink: null }));
    expect(r.body.season).toMatchObject({ name: 'חורף', zoomLink: null, zoomNextDate: null, zoomEveryDays: 14 });
  });

  it('no session 401; non-staff 403 (read and write); view-as 403; flag off 404', async () => {
    const good = { zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-12-15' };
    expect((await setSeason(good, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await getSeason({})).status).toBe(401);
    for (const who of [TRAINEE, RUNNER]) {
      as(who, who === TRAINEE ? 'trainee' : 'runner');
      expect(await json(await setSeason(good))).toMatchObject({ status: 403, body: { code: 'staff_required' } });
      expect((await getSeason()).status).toBe(403);
    }
    as(COACH, 'coach');
    caller.current = { ...caller.current, viewingAsBy: MANAGER };
    expect(await json(await setSeason(good))).toMatchObject({ status: 403, body: { code: 'view_as' } });
    as(COACH, 'coach');
    flagOn.current = false;
    expect((await setSeason(good)).status).toBe(404);
    expect(stored()).toMatchObject({ zoomLink: 'https://zoom.us/j/123456' });
  });

  it('400 names each bad field; nothing is written', async () => {
    as(COACH, 'coach');
    const bad = async (body: unknown) => (await json(await setSeason(body)));
    expect(await bad({ zoomLink: 'http://zoom.us/j/1', zoomFirstDate: '2026-12-15' })).toMatchObject({ status: 400, body: { fields: ['zoomLink'] } });
    expect((await bad({ zoomFirstDate: '2026-12-15' })).body.fields).toEqual(['zoomLink']);
    expect((await bad({ zoomLink: 'https://zoom.us/j/1' })).body.fields).toEqual(['zoomFirstDate']);
    expect((await bad({ zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-02-31' })).body.fields).toEqual(['zoomFirstDate']);
    expect((await bad({ zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-12-15', zoomTime: '25:00', zoomEveryDays: 0, name: 'א'.repeat(121) })).body.fields.sort())
      .toEqual(['name', 'zoomEveryDays', 'zoomTime']);
    expect((await bad([1])).status).toBe(400);
    expect((await bad(null)).status).toBe(400);
    expect(stored()).toMatchObject({ zoomLink: 'https://zoom.us/j/123456' });
  });
});
