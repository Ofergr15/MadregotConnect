import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import expected from '@/lib/supabase/expected-schema.json';
import { clearYouthCache } from '@/lib/youth/world';

/**
 * POST /api/garmin/push-workouts, who may put a workout on whose watch (25.12). First: every send of today still goes,
 * as each screen sends it. Then: the one send with no stored plan is the pack library's own, by a mark no request can
 * set, and there academy-only staff reach nobody's trainee but their own. The real routes; the watch itself is a fake.
 */

const sent = vi.hoisted(() => [] as string[]);
const keys = vi.hoisted(() => [] as unknown[]);
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string }; deliveryKey?: string; keepUntilSent?: boolean }) => { sent.push(o.athlete.id); keys.push([o.deliveryKey, o.keepUntilSent]); return { athleteId: o.athlete.id, athleteName: '', status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
const who = vi.hoisted(() => ({ user: null as Record<string, unknown> | null }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: who.user }) }));
let db: ReturnType<typeof createMemoryDb>;
let broken: string | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { POST: push } = await import('@/app/api/garmin/push-workouts/route');
const { POST: packPush } = await import('@/app/api/coach/packs/overview/route');

const WEEK = '2099-01-04', G1 = uid(), YG = uid(), LIB = uid();
const RUNNER = uid(), TRAINEE = uid(), YOUTH = uid(), COACH = uid(), ME = uid();
const workout = { dayOfWeek: 2, name: 'run', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] };
const as = (athleteId: string, ...roles: string[]) => { who.user = { athleteId, role: roles[0], roles, isStaff: true, isSuperUser: false, canApprove: false, email: 'x' }; };
const plan = (athlete_id: string | null) => {
  const id = uid();
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, parsed_workouts: { workouts: [workout] }, status: 'draft', created_at: '2098-12-30T00:00:00Z' });
  return id;
};
const send = async (body: object) => {
  sent.length = 0;
  const r = await push(new NextRequest('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ weekStartDate: WEEK, ...body }) }));
  return { status: r.status, body: await r.json(), sent: [...sent].sort() };
};
const library = async (packId = G1, athleteIds?: unknown) => {
  sent.length = 0;
  const r = await packPush(new NextRequest('http://x/api/coach/packs/overview', { method: 'POST', body: JSON.stringify({ libraryItemId: LIB, packId, date: '2099-01-06', athleteIds }) }));
  return { status: r.status, body: await r.json(), sent: [...sent].sort() };
};
const both = [RUNNER, TRAINEE].sort();

beforeEach(() => {
  clearYouthCache();
  broken = null;
  const tables = (expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables;
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries(tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.groups.push({ id: G1, name: 'SUB 2:30', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' }, { id: YG, name: 'U21', coach_id: COACH_ID, created_at: '2026-01-02' });
  const a = (id: string, o: object) => ({ id, coach_id: COACH_ID, name: 'N', garmin_auth: { t: 1 }, is_academy: false, is_youth: false, status: 'active', approved: true, role: 'runner', group_id: null, ...o });
  db.tables.athletes.push(
    a(RUNNER, { group_id: G1 }), a(TRAINEE, { group_id: G1, is_academy: true, academy_coach_id: COACH }), a(YOUTH, { group_id: YG, is_youth: true, role: 'u21' }),
    a(COACH, { role: 'academy_coach' }), a(ME, { role: 'coach' }),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: TRAINEE, coach_id: COACH, since: '2026-10-01' });
  db.tables.workout_library.push({ id: LIB, workout });
  db.tables.feature_enablements.push({ feature: 'coach_packs_overview', scope_type: 'club', scope_id: '*', enabled: true });
});

describe('everything sent today still goes, academy trainees in a pack included', () => {
  it('the club planner and the week setup: the whole week, in batches; any staff', async () => {
    for (const role of ['coach', 'academy_coach', 'admin']) {
      as(ME, role);
      expect(await send({ planId: plan(null), batches: [{ workouts: [workout], athleteIds: both }], wholeWeek: true, notifyAthletes: true })).toMatchObject({ status: 200, sent: both });
    }
  });
  /** A week the runners have: one they don't is not sent to some of them (draftIsNotSent). */
  const up = () => { const id = plan(null); db.tables.weekly_plans[0].status = 'pushed'; return id; };
  it('the planner: one runner\'s own version of the club week, a trainee included', async () => {
    as(ME, 'coach');
    expect(await send({ planId: up(), workouts: [{ ...workout, name: 'changed for them' }], athleteIds: [TRAINEE] })).toMatchObject({ status: 200, sent: [TRAINEE] });
  });
  it('history: the week again, each with their own pack\'s copy', async () => {
    as(ME, 'coach');
    expect(await send({ planId: up(), workouts: [workout], athleteIds: both, byAthleteGroup: true })).toMatchObject({ status: 200, sent: both });
  });
  it('"update the watches": some days, again', async () => {
    as(ME, 'coach');
    const planId = plan(null);
    db.tables.weekly_plans[0].status = 'pushed';
    expect(await send({ planId, batches: [{ workouts: [workout], athleteIds: both }], wholeWeek: false, resend: true })).toMatchObject({ status: 200, sent: both });
  });
  it('the academy composer and the app\'s quiet send: a trainee\'s own week, by their coach or the manager', async () => {
    for (const [id, ...roles] of [[COACH, 'academy_coach'], [ME, 'runner', 'academy_manager']]) {
      as(id, ...roles);
      expect(await send({ planId: plan(TRAINEE), workouts: [workout], athleteIds: [TRAINEE], notifyAthletes: false })).toMatchObject({ status: 200, sent: [TRAINEE] });
    }
  });
  it('the pack library: a club coach, an admin, a coach with both roles, the academy manager, and the trainee\'s own coach', async () => {
    for (const [id, ...roles] of [[ME, 'coach'], [ME, 'admin'], [ME, 'academy_coach', 'coach'], [ME, 'runner', 'academy_manager'], [COACH, 'academy_coach']]) {
      as(id, ...roles);
      expect(await library(), roles.join('+')).toMatchObject({ status: 200, sent: both });
    }
    as(ME, 'coach');
    expect(await library(YG)).toMatchObject({ status: 200, sent: [YOUTH] });
  });
});

describe('pack_send_record: what the pack library\'s send is known by', () => {
  const on = (enabled: boolean) => { db.tables.feature_enablements.push({ feature: 'pack_send_record', scope_type: 'club', scope_id: '*', enabled }); };
  it('on: the library workout and the date, and the first copy goes only after the new one is there', async () => {
    as(ME, 'coach'); on(true); keys.length = 0;
    expect((await library()).status).toBe(200);
    expect(keys).toEqual([[`pack:${LIB}:2099-01-06`, true], [`pack:${LIB}:2099-01-06`, true]]);
  });
  it('off, or the switch not read: as before', async () => {
    as(ME, 'coach'); keys.length = 0;
    await library(); on(false); await library();
    expect(keys).toEqual(Array(4).fill([undefined, undefined]));
  });
  it('on: a send of a stored plan has no such key', async () => {
    as(ME, 'coach'); on(true); keys.length = 0;
    const planId = plan(null);
    db.tables.weekly_plans[0].status = 'pushed'; // a draft is not sent to some of the club (draftIsNotSent)
    expect(await send({ planId, workouts: [workout], athleteIds: both })).toMatchObject({ status: 200, sent: both });
    expect(keys).toEqual(Array(2).fill([undefined, undefined]));
  });
});

describe('the pack library, to some of the pack', () => {
  it('only who is named, only from this pack, and the answer says the server can', async () => {
    as(ME, 'coach');
    expect(await library(G1, [RUNNER, YOUTH])).toMatchObject({ status: 200, sent: [RUNNER], body: { acceptsAthleteIds: true } });
    expect(await library(G1, [YOUTH])).toMatchObject({ status: 200, sent: [], body: { results: [], acceptsAthleteIds: true } });
  });
  it('a list that can\'t be read is never the whole pack', async () => {
    as(ME, 'coach');
    for (const bad of [[], RUNNER, null, [1], {}]) expect(await library(G1, bad)).toMatchObject({ status: 400, sent: [] });
  });
  it('who may send is decided for the whole pack: naming only the club runner opens nothing', async () => {
    as(ME, 'academy_coach');
    expect(await library(G1, [RUNNER])).toMatchObject({ status: 403, sent: [], body: { code: 'club_plan_role', refused: 1 } });
    as(COACH, 'academy_coach');
    expect(await library(G1, [TRAINEE])).toMatchObject({ status: 200, sent: [TRAINEE] });
  });
});

describe('the door that closed', () => {
  it('no request can say it is the pack library: with no stored plan nothing goes, whoever asks and whomever it is for', async () => {
    for (const [id, role] of [[ME, 'admin'], [ME, 'coach'], [ME, 'academy_coach'], [COACH, 'academy_coach']]) for (const athleteIds of [[RUNNER], [TRAINEE]]) {
      as(id, role);
      for (const extra of [{}, { packWorkout: true }, { packSend: true, packWorkout: true, planId: uid() }]) {
        expect(await send({ workouts: [workout], athleteIds, ...extra })).toMatchObject({ status: 424, body: { code: 'plan_not_saved' }, sent: [] });
      }
    }
  });
  it('academy-only staff and a pack with somebody else\'s trainee: nobody gets it, and the answer is a number, not names', async () => {
    as(ME, 'academy_coach');
    const r = await library();
    expect(r).toMatchObject({ status: 403, sent: [], body: { code: 'club_plan_role', refused: 1 } });
    expect(JSON.stringify(r.body)).not.toContain(TRAINEE);
    db.tables.athletes.find((x) => x.id === TRAINEE)!.group_id = null;
    expect(await library()).toMatchObject({ status: 200, sent: [RUNNER] }); // club runners as before
  });
  it('under 21: academy-only staff only when they are the youth coach', async () => {
    as(COACH, 'academy_coach');
    expect(await library(YG)).toMatchObject({ status: 403, sent: [], body: { refused: 1 } });
    db.tables.pack_leaders.push({ pack_id: YG, athlete_id: COACH });
    expect(await library(YG)).toMatchObject({ status: 200, sent: [YOUTH] });
  });
  it('whose trainee it is could not be read: nobody gets it', async () => {
    as(ME, 'academy_coach');
    broken = 'academy_trainee_coaches';
    expect(await library()).toMatchObject({ status: 503, sent: [] });
  });
});
