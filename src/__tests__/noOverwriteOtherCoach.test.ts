import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Two coaches have the same staff screen open. The one who saves later sent the whole board as it was read, and took back
 * what the other had saved in between. A screen that says what it read is told, and nothing of the other's is lost; one
 * that says nothing (an app from before) saves as it always did. Synthetic data only.
 */
let db: ReturnType<typeof createMemoryDb>;
/** Runs once, right before the first write of `table`: the other coach, in that very moment. */
let between: null | { table: string; run: () => void } = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const caller = { athleteId: 'me', email: 'me@x.test', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaff: async () => null,
  requireStaffCaller: async () => ({ denied: null, caller }),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { ...caller, name: 'Me' } }) }));
vi.mock('@/lib/academy/online-server', async (orig) => ({ ...(await orig<object>()), onlineStaffGate: async () => ({ denied: null, caller, db: db.client }) }));

const pace = await import('@/app/api/events/[id]/pace-groups/route');
const season = await import('@/app/api/academy/online/season/route');
const owners = await import('@/app/api/week-setup/owners/route');
const quality = await import('@/app/api/quality-session/plan-days/route');
const analysis = await import('@/app/api/academy/test-analysis/route');
const { logWeek } = await import('@/lib/week-setup/server');
const { DEFAULT_OWNERS, OWNERS_KEY } = await import('@/lib/week-setup/model');
const { PLAN_DAYS_KEY } = await import('@/lib/quality-session/plan-days');
const { LOG_KEY } = await import('@/lib/week-setup/log');

const ask = async (call: (r: Request) => Promise<Response>, method: string, body: unknown) => {
  const r = await call(new Request('http://x/api', { method, headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }));
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};
const setting = (key: string) => { const r = db.tables.app_settings.find((x) => x.key === key); return r ? JSON.parse(r.value) : undefined; };
const put = (key: string, value: unknown) => {
  const row = db.tables.app_settings.find((x) => x.key === key);
  const next = { key, value: JSON.stringify(value), updated_at: `2026-12-27T08:00:0${db.tables.app_settings.length}.${Math.floor(Math.random() * 900) + 100}Z` };
  if (row) Object.assign(row, next); else db.tables.app_settings.push(next);
};

beforeEach(() => {
  between = null;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      event_pace_groups: ['id', 'event_id', 'label', 'target_pace_sec_per_km', 'position'],
      event_group_assignments: ['id', 'event_id', 'athlete_id', 'group_id', 'source', 'approved', 'updated_at'],
      app_settings: ['key', 'value', 'updated_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'avg_hr', 'excluded_reason'],
      athletes: ['id', 'name', 'is_academy', 'academy_coach_id', 'academy_band_id', 'coach_id'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active', 'sort_order'],
      academy_test_analyses: ['id', 'test_id', 'athlete_id', 'derived', 'approved', 'recommended_band_id', 'band_id', 'summary', 'status', 'author_id', 'approved_by', 'approved_at', 'created_at', 'updated_at', 'sent_at', 'sent_by', 'sent_summary'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    },
    unique: { app_settings: [['key']], event_group_assignments: [['event_id', 'athlete_id']], academy_test_analyses: [['test_id']] },
    fail: (q) => {
      if (between && q.table === between.table && q.op !== 'select') { const b = between; between = null; b.run(); }
      return null;
    },
  });
});

describe('pace groups of an event', () => {
  const ctx = { params: Promise.resolve({ id: 'e1' }) };
  const save = (assignments: unknown[]) => ask((r) => pace.POST(r, ctx), 'POST', { assignments });
  const where = () => Object.fromEntries(db.tables.event_group_assignments.map((r) => [r.athlete_id, r.group_id]));
  const other = (athlete_id: string, group_id: string) => {
    const row = db.tables.event_group_assignments.find((r) => r.athlete_id === athlete_id);
    if (row) row.group_id = group_id; else db.tables.event_group_assignments.push({ id: athlete_id, event_id: 'e1', athlete_id, group_id, source: 'coach', approved: true, updated_at: 'x' });
  };
  beforeEach(() => {
    for (const id of ['g1', 'g2', 'g3']) db.tables.event_pace_groups.push({ id, event_id: 'e1', label: id, target_pace_sec_per_km: 300, position: 1 });
    other('a', 'g1'); other('b', 'g1');
  });

  it('a runner whom another coach moved meanwhile stays there, and nothing at all is written', async () => {
    other('a', 'g3');
    const r = await save([{ athleteId: 'a', groupId: 'g2', approved: true, was: { groupId: 'g1', approved: true } }, { athleteId: 'b', groupId: 'g2', approved: true, was: { groupId: 'g1', approved: true } }]);
    expect(r).toMatchObject({ status: 409, body: { code: 'groups_changed', changed: ['a'] } });
    expect(where()).toEqual({ a: 'g3', b: 'g1' });
  });
  it('a runner who had no group and got one meanwhile, too', async () => {
    other('c', 'g3');
    expect((await save([{ athleteId: 'c', groupId: 'g1', approved: true, was: null }])).status).toBe(409);
    expect(where().c).toBe('g3');
  });
  it('nothing changed: moved and new runners are saved, and the same request again is no conflict', async () => {
    const list = [{ athleteId: 'a', groupId: 'g2', approved: true, was: { groupId: 'g1', approved: true } }, { athleteId: 'c', groupId: 'g1', approved: true, was: null }];
    expect(await save(list)).toEqual({ status: 200, body: { saved: 2 } });
    expect(await save(list)).toEqual({ status: 200, body: { saved: 2 } });
    expect(where()).toEqual({ a: 'g2', b: 'g1', c: 'g1' });
  });
  it('moved in the very moment of the save: that runner stays, and it is said', async () => {
    between = { table: 'event_group_assignments', run: () => other('a', 'g3') };
    const r = await save([{ athleteId: 'a', groupId: 'g2', approved: true, was: { groupId: 'g1', approved: true } }]);
    expect(r).toMatchObject({ status: 409, body: { changed: ['a'] } });
    expect(where().a).toBe('g3');
  });
  it('an app that does not say what it read saves as before', async () => {
    other('a', 'g3');
    expect(await save([{ athleteId: 'a', groupId: 'g2', approved: true }])).toEqual({ status: 200, body: { saved: 1 } });
    expect(where().a).toBe('g2');
  });
});

describe('the online season', () => {
  const KEY = 'academy_online_season';
  const A = { name: 'חורף', zoomLink: 'https://zoom.us/j/1', zoomFirstDate: '2026-11-02', zoomTime: '20:30', zoomEveryDays: 14 };
  const B = { ...A, zoomLink: 'https://zoom.us/j/2' }, MINE = { ...A, name: 'אביב' };
  const save = (body: unknown) => ask(season.PUT, 'PUT', body);
  it('another link was saved meanwhile: it stays, and comes back', async () => {
    put(KEY, B);
    expect(await save({ ...MINE, seen: A })).toMatchObject({ status: 409, body: { code: 'season_changed', season: { zoomLink: B.zoomLink } } });
    expect(setting(KEY)).toEqual(B);
  });
  it('the season that was read still stands, or is already the one sent: saved', async () => {
    put(KEY, A);
    expect((await save({ ...MINE, seen: A })).status).toBe(200);
    expect((await save({ ...MINE, seen: A })).status).toBe(200);
    expect(setting(KEY)).toEqual(MINE);
  });
  it('an empty season is what stands when nobody set one', async () => {
    expect((await save({ ...A, seen: { zoomLink: null, zoomEveryDays: 14 } })).status).toBe(200);
    expect((await save({ ...B, seen: { zoomLink: null, zoomEveryDays: 14 } })).status).toBe(409);
  });
  it('without `seen`: as before', async () => {
    put(KEY, B);
    expect((await save(MINE)).status).toBe(200);
    expect(setting(KEY)).toEqual(MINE);
  });
});

describe('who is in charge of what', () => {
  const save = (body: unknown) => ask(owners.PUT, 'PUT', body);
  const BASE = { ...DEFAULT_OWNERS };
  it('two parts, two people: both stay', async () => {
    put(OWNERS_KEY, { ...BASE, polls: 'coach' });
    const r = await save({ owners: { ...BASE, quality: 'both' }, seen: BASE });
    expect(r).toEqual({ status: 200, body: { owners: { ...BASE, polls: 'coach', quality: 'both' } } });
    expect(setting(OWNERS_KEY)).toMatchObject({ polls: 'coach', quality: 'both' });
  });
  it('the same part, otherwise: said, and nothing is written', async () => {
    put(OWNERS_KEY, { ...BASE, quality: 'coach' });
    expect(await save({ owners: { ...BASE, quality: 'both' }, seen: BASE })).toMatchObject({ status: 409, body: { code: 'owners_changed', owners: { quality: 'coach' } } });
    expect(setting(OWNERS_KEY).quality).toBe('coach');
  });
  it('without `seen`: as before', async () => {
    put(OWNERS_KEY, { ...BASE, polls: 'coach' });
    expect((await save({ owners: BASE })).status).toBe(200);
    expect(setting(OWNERS_KEY)).toEqual(BASE);
  });
});

describe('the week\'s quality days', () => {
  const WEEK = '2026-12-27', NEXT = '2027-01-03';
  const save = (body: unknown) => ask(quality.PUT, 'PUT', { week: WEEK, ...(body as object) });
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-26T18:00:00Z'), toFake: ['Date'] }); return () => { vi.useRealTimers(); }; });
  it('other days were picked meanwhile: they stay, and come back', async () => {
    put(PLAN_DAYS_KEY, { [WEEK]: [3] });
    expect(await save({ days: [5], seen: [2] })).toMatchObject({ status: 409, body: { code: 'quality_changed', days: [3] } });
    expect(await save({ days: null, seen: [2] })).toMatchObject({ status: 409 });
    expect(setting(PLAN_DAYS_KEY)).toEqual({ [WEEK]: [3] });
  });
  it('the days that were read still stand, or are already the ones sent: saved', async () => {
    put(PLAN_DAYS_KEY, { [WEEK]: [3] });
    expect((await save({ days: [5], seen: [3] })).status).toBe(200);
    expect((await save({ days: [5], seen: [3] })).status).toBe(200);
    expect(setting(PLAN_DAYS_KEY)).toEqual({ [WEEK]: [5] });
  });
  it('another week, picked in the very moment of the save, stays; an app that says nothing saves as before', async () => {
    put(PLAN_DAYS_KEY, { [WEEK]: [3] });
    between = { table: 'app_settings', run: () => put(PLAN_DAYS_KEY, { [WEEK]: [3], [NEXT]: [1] }) };
    expect((await save({ days: [5] })).status).toBe(200);
    expect(setting(PLAN_DAYS_KEY)).toEqual({ [WEEK]: [5], [NEXT]: [1] });
  });
  it('two marks of the week at once: both are in its log', async () => {
    const mark = (step: 'polls' | 'quality') => logWeek(db.client, WEEK, { athleteId: step, name: step }, step, 'skipped');
    expect(await Promise.all([mark('polls'), mark('quality')])).toEqual([true, true]);
    expect(setting(LOG_KEY)[WEEK].map((e: { step: string }) => e.step).sort()).toEqual(['polls', 'quality']);
  });
});

describe('the analysis of a test', () => {
  const save = (body: object) => ask(analysis.POST, 'POST', { testId: 't1', status: 'draft', bandId: null, summary: 'mine', ...body });
  const row = () => db.tables.academy_test_analyses[0];
  const THEN = '2026-12-27T08:00:00.123+00:00', LATER = '2026-12-27T09:00:00.456+00:00';
  const stands = (summary: string, updated_at: string) => { db.tables.academy_test_analyses = [{ id: 'n1', test_id: 't1', athlete_id: 'a1', approved: {}, band_id: null, summary, status: 'draft', updated_at, sent_at: null }]; };
  beforeEach(() => {
    db.tables.academy_tests.push({ id: 't1', athlete_id: 'a1', test_date: '2026-09-14', protocol: '30min', duration_sec: 1800, distance_m: 6420, avg_hr: 178, excluded_reason: null });
    db.tables.athletes.push({ id: 'a1', name: 'Dor', is_academy: true, academy_coach_id: 'me', academy_band_id: null, coach_id: COACH_ID });
  });
  it('other words were saved meanwhile: they stay', async () => {
    stands('theirs', LATER);
    expect(await save({ seen: THEN })).toMatchObject({ status: 409, body: { code: 'analysis_changed' } });
    expect(await save({ seen: null })).toMatchObject({ status: 409 });
    expect(row().summary).toBe('theirs');
  });
  it('the one that was read still stands: saved, and the answer says its new moment', async () => {
    stands('before', THEN);
    const r = await save({ seen: '2026-12-27T08:00:00.123Z' });
    expect(r.status).toBe(200);
    expect(row().summary).toBe('mine');
    expect(r.body.updatedAt).toBe(row().updated_at);
    // The answer got lost and the same save comes again.
    expect((await save({ seen: THEN })).status).toBe(200);
  });
  it('the first one, and a save in the very same moment', async () => {
    expect((await save({ seen: null })).status).toBe(200);
    stands('before', THEN);
    between = { table: 'academy_test_analyses', run: () => stands('theirs', LATER) };
    expect((await save({ seen: THEN })).status).toBe(409);
    expect(row().summary).toBe('theirs');
  });
  it('without `seen`: as before', async () => {
    stands('theirs', LATER);
    expect((await save({})).status).toBe(200);
    expect(row().summary).toBe('mine');
  });
});
