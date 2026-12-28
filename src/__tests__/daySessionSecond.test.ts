// R56: a second one-day session on a date, for some of the packs (`day_session_second`, off). The real routes and the real send
// over an in-memory database; Garmin is a list. Synthetic people only.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

const h = vi.hoisted(() => ({ after: [] as Array<Promise<unknown>>, created: 0, deleted: [] as string[], me: { athleteId: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } as Record<string, unknown> }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: Promise<unknown>) => { h.after.push(p); } }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.me }) }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout() { return `w${++h.created}`; }
    async scheduleWorkout() {}
    async deleteWorkout(id: string) { h.deleted.push(id); }
    async verifyWorkoutOnAccount() {}
  },
}));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => {}, localesForAthletes: async () => new Map(), subscriptionsForAthletes: async () => [] }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));

const DATE = '2026-12-29', WEEK = '2026-12-27'; // a Tuesday
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T08:00:00Z') });
afterAll(() => { vi.useRealTimers(); });

const DRAFT = join(__dirname, '../../supabase/drafts/day_sessions_second.NOT-RUN.sql');
const SECOND_COLS = ['id', 'session_date', 'pack_ids', 'also', 'start_time', 'place', 'title', 'quick_text', 'steps', 'description', 'quality', 'nutrition', 'published_at', 'created_by', 'updated_by', 'created_at', 'updated_at'];
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let mem: ReturnType<typeof createMemoryDb>;
let broken: string | null = null;
let seq = 0;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => mem.client.from(t), rpc: async () => ({ data: true, error: null }) }) }));

const second = await import('@/app/api/day-session/second/route');
const day = await import('@/app/api/day-session/route');
const watch = await import('@/app/api/day-session/watch/route');
const late = await import('@/app/api/day-session/late/route');
const { daySessionRecipients, lateRecipients } = await import('@/lib/day-session/server');
const { daySessionWorkouts } = await import('@/lib/day-session/week-merge');
const { packSession } = await import('@/lib/packs/server');
const { qualityNames } = await import('@/lib/activities/quality-name');

const step = (m: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }];
const world = (table = true) => {
  mem = createMemoryDb({
    schema: { ...SCHEMA, ...(table ? { day_sessions_second: SECOND_COLS } : {}) },
    unique: { day_sessions: [['session_date']], day_sessions_second: [['session_date']] },
    defaults: {
      day_sessions: () => ({ id: uid() }), day_sessions_second: () => ({ id: uid() }),
      workout_deliveries: () => ({ provider: 'garmin', created_at: new Date(Date.now() + ++seq).toISOString() }),
    },
    fail: (q) => (broken === q.table ? { code: '57014', message: 'timeout' } : null),
  });
  for (const g of ['g1', 'g2', 'g3']) mem.tables.groups.push({ id: g, name: g, coach_id: COACH_ID, pace_profile: null, created_at: `2026-01-0${g[1]}` });
  for (const [id, group] of [['coach', null], ['one', 'g1'], ['two', 'g2'], ['three', 'g3'], ['none', null]] as const) {
    mem.tables.athletes.push({
      id, name: id, email: `${id}@example.test`, role: id === 'coach' ? 'coach' : 'runner', extra_roles: [], is_super_user: false, status: 'active', approved: true,
      is_academy: false, is_youth: false, group_id: group, coach_id: COACH_ID, garmin_auth: { t: 1 }, has_garmin: true,
    });
  }
  mem.tables.day_sessions.push({ id: 'first', session_date: DATE, start_time: '18:30:00', place: 'Track', title: '6 × 1000', quick_text: '', steps: step(6000), pack_paces: [], nutrition: [], quality: true, published_at: '2026-12-27T00:00:00Z', notify: true, updated_at: '2026-12-27T00:00:00Z' });
};
const on = () => mem.tables.feature_enablements.push({ id: uid(), feature: 'day_session_second', scope_type: 'club', scope_id: '*', enabled: true });
const as = (athleteId: string, role = 'runner') => { h.me = { athleteId, role, roles: [role], isStaff: role !== 'runner', isSuperUser: false }; };
const answer = async (r: Response) => ({ status: r.status, body: await r.json() });
const put = async (over: object = {}) => answer(await second.PUT(new Request('http://x/', { method: 'PUT', body: JSON.stringify({ date: DATE, startTime: '19:00', place: 'Park', title: 'Easy 8', quickText: '', steps: step(8000), nutrition: [], packIds: ['g3'], ...over }) })));
const get = async (q = `?date=${DATE}`) => answer(await second.GET(new Request(`http://x/${q}`)));
const feed = async (who: string) => { as(who); const r = await answer(await day.GET(new Request('http://x/'))); as('coach', 'coach'); return r.body.sessions; };
const list = async () => (await answer(await day.GET(new Request('http://x/?list=1')))).body;
const send = async (athleteIds: string[]) => {
  const r = await answer(await watch.POST(new Request('http://x/', { method: 'POST', body: JSON.stringify({ date: DATE, athleteIds }) })));
  while (h.after.length) await h.after.shift();
  return r;
};
const onWatch = () => mem.tables.workout_deliveries.filter((r) => r.garmin_workout_id).map((r) => [r.athlete_id, r.workout_key]).sort();
const titles = (s: Array<{ title: string }>) => s.map((x) => x.title);

beforeEach(() => { broken = null; h.created = 0; h.deleted = []; as('coach', 'coach'); world(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('switch off: one a date, as before', () => {
  it('the route is not there, and nothing is written', async () => {
    for (const r of [await put(), await get()]) expect(r).toMatchObject({ status: 404, body: { code: 'feature_off' } });
    expect(mem.tables.day_sessions_second).toEqual([]);
  });

  it('a row that is there all the same changes no answer, and its table is not read', async () => {
    const everything = async () => {
      const one = [await list(), await feed('three'), await daySessionWorkouts(WEEK, 'three'), await packSession(mem.client as never, DATE, 'g3'), await daySessionRecipients('coach', DATE, true),
        [...await qualityNames(mem.client as never, [{ id: 'r', athlete_id: 'three', start_time: `${DATE}T19:00:00` }])]];
      const sent = await send(['one', 'three']);
      return JSON.stringify([one, sent, onWatch()]);
    };
    const before = await everything();
    world();
    h.created = 0;
    mem.tables.day_sessions_second.push({ id: 's', session_date: DATE, pack_ids: ['g3'], also: false, title: 'Easy 8', steps: step(8000), quality: false, nutrition: [], published_at: '2026-12-27T00:00:00Z' });
    expect(await everything()).toBe(before);
    expect(before).not.toContain('seconds');
    expect(mem.log.filter((q) => q.table === 'day_sessions_second')).toEqual([]);
  });

  it('one person is not enough: only the row of the whole club counts', async () => {
    mem.tables.feature_enablements.push({ id: uid(), feature: 'day_session_second', scope_type: 'athlete', scope_id: 'coach', enabled: true });
    expect((await put()).status).toBe(404);
  });
});

describe('switch on: two on one date', () => {
  beforeEach(() => { on(); });

  it('saved beside the first, which is not touched; the answer says it is on no watch', async () => {
    const first = structuredClone(mem.tables.day_sessions);
    const r = await put();
    expect(r).toMatchObject({ status: 200, body: { onWatch: false, notified: false, firstOnWatch: [], session: { second: true, title: 'Easy 8', packIds: ['g3'], onWatch: false } } });
    expect(mem.tables.day_sessions).toEqual(first);
    expect((await get()).body).toMatchObject({
      setup: true, first: { title: '6 × 1000', published: true },
      packs: [{ id: 'g1', has: 'first' }, { id: 'g2', has: 'first' }, { id: 'g3', has: 'second' }],
    });
    const l = await list();
    expect(titles(l.sessions)).toEqual(['6 × 1000']);
    expect(titles(l.seconds)).toEqual(['Easy 8']);
    expect(mem.tables.workout_deliveries).toEqual([]);
  });

  it('each person sees one: their pack\'s, and whoever has no pack the first', async () => {
    await put();
    expect(titles(await feed('three'))).toEqual(['Easy 8']);
    for (const who of ['one', 'two', 'none']) expect(titles(await feed(who))).toEqual(['6 × 1000']);
    const mine = await daySessionWorkouts(WEEK, 'three');
    expect(mine).toMatchObject([{ name: 'Easy 8', workoutKey: `day2:${DATE}`, dayOfWeek: 2, daySession: { second: true, onWatch: false, startTime: '19:00' } }]);
    expect(await daySessionWorkouts(WEEK, 'one')).toEqual(await daySessionWorkouts(WEEK));
    expect(await packSession(mem.client as never, DATE, 'g3')).toMatchObject({ title: 'Easy 8', time: '19:00', place: 'Park' });
    expect(await packSession(mem.client as never, DATE, 'g1')).toMatchObject({ title: '6 × 1000' });
  });

  it('a draft is seen by the staff only', async () => {
    await put({ publish: false });
    expect(titles((await list()).seconds)).toEqual(['Easy 8']);
    expect(titles(await feed('three'))).toEqual(['6 × 1000']);
    expect((await send(['three'])).body).toEqual({ queued: 1, skipped: 0 });
  });

  it('the run takes the name of the workout its runner had', async () => {
    const runs = [{ id: 'r1', athlete_id: 'one', start_time: `${DATE}T19:00:00` }, { id: 'r3', athlete_id: 'three', start_time: `${DATE}T19:00:00` }];
    await put({ quality: false });
    expect([...await qualityNames(mem.client as never, runs)]).toEqual([['r1', '6 × 1000']]);
    await put({ quality: true });
    expect([...await qualityNames(mem.client as never, runs)]).toEqual([['r1', '6 × 1000'], ['r3', 'Easy 8']]);
  });

  it('refused: no packs, an unknown one, all of them, a date with no first, a date that passed', async () => {
    for (const [packIds, code] of [[[], 'packs_required'], [['x'], 'pack_unknown'], [['g1', 'g2', 'g3'], 'all_packs']] as const) {
      expect(await put({ packIds })).toMatchObject({ status: 400, body: { code } });
    }
    expect(await put({ date: '2026-12-30' })).toMatchObject({ status: 409, body: { code: 'no_first' } });
    expect(await put({ date: '2026-12-22' })).toMatchObject({ status: 400, body: { code: 'past_date' } });
    expect(mem.tables.day_sessions_second).toEqual([]);
    as('one');
    expect((await put()).status).toBe(403);
  });

  it('two coaches: the later save is stopped, and the same save again is not', async () => {
    const a = await put({ updatedAt: null });
    vi.setSystemTime(Date.now() + 60_000);
    expect((await put({ updatedAt: null })).status).toBe(200);
    expect(await put({ updatedAt: null, place: 'Beach' })).toMatchObject({ status: 409, body: { code: 'session_changed', session: { place: 'Park' } } });
    expect(a.body.session.publishedAt).toBe(mem.tables.day_sessions_second[0].published_at);
  });

  it('deleting one leaves the other', async () => {
    await put();
    expect((await answer(await second.DELETE(new Request(`http://x/?date=${DATE}`, { method: 'DELETE' })))).body).toEqual({ deleted: true });
    expect(titles(await feed('three'))).toEqual(['6 × 1000']);
    await put();
    await day.DELETE(new Request(`http://x/?date=${DATE}`, { method: 'DELETE' }));
    expect(titles(await feed('three'))).toEqual(['Easy 8']);
    expect(await feed('one')).toEqual([]);
  });

  it('before the table is there: said, and everything else as before', async () => {
    world(false); on();
    expect((await get()).body).toMatchObject({ setup: false, session: null });
    expect(await put()).toMatchObject({ status: 503, body: { error: 'not_set_up' } });
    expect(titles(await feed('three'))).toEqual(['6 × 1000']);
    expect((await send(['three'])).body).toEqual({ queued: 1, skipped: 0 });
  });
});

describe('the watches', () => {
  beforeEach(() => { on(); });

  it('the first goes to its own people only, and saving or deleting the second takes nothing off a watch', async () => {
    await put();
    expect((await send(['one', 'three', 'none'])).body).toEqual({ queued: 2, skipped: 0, otherSession: 1 });
    expect(onWatch()).toEqual([['none', `day:${DATE}`], ['one', `day:${DATE}`]]);
    await second.DELETE(new Request(`http://x/?date=${DATE}`, { method: 'DELETE' }));
    expect(onWatch()).toHaveLength(2);
    expect(h.deleted).toEqual([]);
  });

  it('the first is already on their watch: it stays, and the coach is told whose', async () => {
    await send(['one', 'three']);
    const rows = structuredClone(mem.tables.workout_deliveries);
    expect((await put()).body.firstOnWatch).toEqual([{ athleteId: 'three', name: 'three' }]);
    expect(mem.tables.workout_deliveries).toEqual(rows);
    expect(h.deleted).toEqual([]);
  });

  it('whose session is the second was not read: nothing is sent to anybody', async () => {
    await put();
    broken = 'day_sessions_second';
    expect((await send(['one', 'three'])).status).toBe(503);
    expect(mem.tables.workout_deliveries).toEqual([]);
  });

  it('the switch was not read: it is not taken for off, the table is asked', async () => {
    await put();
    broken = 'feature_enablements';
    expect((await send(['one', 'three'])).body).toEqual({ queued: 1, skipped: 0, otherSession: 1 });
  });
});

describe('what is said about the first', () => {
  beforeEach(async () => { on(); await put(); });

  it('its publish and its "coach is late" do not reach the other pack', async () => {
    expect((await daySessionRecipients('coach', DATE, true)).sort()).toEqual(['coach', 'none', 'one', 'two']);
    for (const athlete_id of ['one', 'three']) mem.tables.workout_attendance.push({ id: uid(), athlete_id, week_start_date: WEEK, day_of_week: 2, attending: true });
    expect(await lateRecipients(DATE)).toEqual(['one']);
    Object.assign(mem.tables.day_sessions[0], { late_minutes: 10, late_at: '2026-12-28T08:00:00Z' });
    const notice = async (who: string) => { as(who); return (await answer(await late.GET(new Request(`http://x/?date=${DATE}`)))).body.late; };
    expect(await notice('one')).toMatchObject({ minutes: 10 });
    expect(await notice('three')).toBeNull();
  });

  it('not read: it throws, so nobody is told by mistake', async () => {
    broken = 'day_sessions_second';
    await expect(daySessionRecipients('coach', DATE, true)).rejects.toBeTruthy();
    mem.tables.workout_attendance.push({ id: uid(), athlete_id: 'three', week_start_date: WEEK, day_of_week: 2, attending: true });
    await expect(lateRecipients(DATE)).rejects.toBeTruthy();
  });
});

describe('both on one day (item 143, `also`)', () => {
  beforeEach(() => { on(); });
  const both = (over: object = {}) => put({ also: true, startTime: '06:00', packIds: ['g3'], ...over });

  it('its packs have the morning and the evening one, in the order of the hours; everybody else has the one', async () => {
    expect((await both()).body.session).toMatchObject({ also: true, packIds: ['g3'], onWatch: false });
    expect(titles(await feed('three'))).toEqual(['Easy 8', '6 × 1000']);
    expect(titles(await feed('one'))).toEqual(['6 × 1000']);
    expect((await daySessionWorkouts(WEEK, 'three')).map((w) => [w.workoutKey, w.name])).toEqual([[`day2:${DATE}`, 'Easy 8'], [`day:${DATE}`, '6 × 1000']]);
  });
  it('the date\'s own is sent, told, late, registered and named for them as before', async () => {
    await both();
    expect((await send(['one', 'three'])).body).toEqual({ queued: 2, skipped: 0 });
    expect(onWatch()).toEqual([['one', `day:${DATE}`], ['three', `day:${DATE}`]]);
    mem.tables.workout_attendance.push({ id: uid(), athlete_id: 'three', week_start_date: WEEK, day_of_week: 2, attending: true });
    expect(await lateRecipients(DATE)).toEqual(['three']);
    Object.assign(mem.tables.day_sessions[0], { late_minutes: 10, late_at: '2026-12-28T08:00:00Z' });
    as('three');
    expect((await answer(await late.GET(new Request(`http://x/?date=${DATE}`)))).body.late).toMatchObject({ minutes: 10 });
    as('coach', 'coach');
    expect(await packSession(mem.client as never, DATE, 'g3')).toMatchObject({ title: '6 × 1000' });
    const runs = [{ id: 'am', athlete_id: 'three', start_time: `${DATE}T06:00:00`, distance: 8000 }, { id: 'pm', athlete_id: 'three', start_time: `${DATE}T18:30:00`, distance: 11000 }];
    expect([...await qualityNames(mem.client as never, runs)]).toEqual([['pm', '6 × 1000']]);
    expect((await get()).body.firstOnWatch).toEqual([]);
  });
  it('all the packs may have both; an app that does not send the word keeps what was saved', async () => {
    expect((await both({ packIds: ['g1', 'g2', 'g3'] })).status).toBe(200);
    expect((await put({ packIds: ['g1', 'g2', 'g3'], place: 'Beach' })).body.session).toMatchObject({ also: true, place: 'Beach' });
    expect(await put({ also: false, packIds: ['g1', 'g2', 'g3'] })).toMatchObject({ status: 400, body: { code: 'all_packs' } });
  });
});

describe('the draft of the table', () => {
  const sql = readFileSync(DRAFT, 'utf8');
  it('is marked not run, is not among the migrations, and is closed to the public key', () => {
    expect(sql).toMatch(/^-- DRAFT\. NOT RUN/);
    const dir = join(__dirname, '../../supabase/migrations');
    expect(existsSync(dir) && readdirSync(dir).some((f) => f.includes('day_sessions_second'))).toBe(false);
    expect(sql).toMatch(/REVOKE ALL ON TABLE day_sessions_second FROM anon, authenticated/);
    expect(sql).not.toMatch(/^(ALTER|DROP|UPDATE|DELETE).*\bday_sessions\b/m);
  });
  it('has the columns these tests stand on', () => {
    const body = /CREATE TABLE IF NOT EXISTS day_sessions_second \(([\s\S]*?)\n\);/.exec(sql)![1];
    expect(body.split('\n').flatMap((l) => /^  ([a-z_]+) /.exec(l)?.[1] ?? [])).toEqual(SECOND_COLS);
  });
});
