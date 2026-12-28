// A failed read is an error, or it is marked as not read. It is never "none" (the leader's and the coach's screens).
// The real routes on an in-memory database; synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

const PACK = '11111111-1111-4111-8111-111111111111';
const M1 = '22222222-2222-4222-8222-222222222222';
const MOMENT = '33333333-3333-4333-8333-333333333333';
type Failure = { code?: string; message: string };
let fails: (q: QueryLog) => boolean = () => false;
let failure: Failure = { code: '57014', message: 'timeout' };
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let user: Record<string, unknown>;
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
vi.mock('@/lib/academy/ask-coach-unhandled-server', () => ({ loadUnhandled: async () => ({ rows: [], degraded: false }) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ callerVisibility: async () => ({ scope: null, hidden: new Set<string>(), sees: () => true }), isTestCaller: async () => false }));
const push = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/lib/push', () => ({ notifyAthlete: push })); // nothing is sent from a test
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: () => {} }));

const person = (role: string, isStaff: boolean) => ({ email: 'l1@x', athleteId: 'l1', role, roles: [role], isStaff, isSuperUser: false, canApprove: false, isCoreRunner: false });
const p = { params: Promise.resolve({ id: PACK }) };
const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' } });
const read = async (r: Response) => ({ status: r.status, json: await r.json() });
const WEEK = planWeekStartOf(israelToday());

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  push.mockClear();
  user = person('coach', true); fails = () => false; failure = { code: '57014', message: 'timeout' };
  db = createMemoryDb({ fail: (q) => (fails(q) ? failure : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'avatar_url', 'last_seen_at', 'status', 'group_id', 'is_academy', 'role', 'extra_roles', 'academy_coach_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], academy_candidates: ['id', 'athlete_id'],
    academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date', 'weekly_km', 'years_running', 'available_days', 'limitations', 'watch', 'pr_distance_m', 'pr_time_sec', 'fit', 'recorded_by', 'updated_at'],
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'], pack_leaders: ['pack_id', 'athlete_id'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
    day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
    pack_moments: ['id', 'pack_id', 'kind', 'body', 'send_at', 'sent_at', 'ready_by'],
    athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'moving_duration'],
    academy_week_moments: ['id', 'author_id', 'sent_at'], academy_week_moment_receipts: ['moment_id', 'athlete_id', 'read_at'],
    read_nudges: ['athlete_id', 'nudged_on', 'nudged_by', 'context', 'context_id'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'comment', 'difficulty', 'pain', 'pain_detail', 'wants_feedback', 'created_at'],
  } });
  db.tables.groups.push({ id: PACK, name: 'Group 2', coach_id: COACH_ID });
  db.tables.athletes.push({ id: 'l1', coach_id: COACH_ID, name: 'Noa', status: 'active', group_id: PACK, is_academy: false, role: 'runner', last_seen_at: null });
  db.tables.pack_leaders.push({ pack_id: PACK, athlete_id: 'l1' });
  const workouts = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, name: 'Easy', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] }));
  db.tables.weekly_plans.push({ id: 'w', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, parsed_workouts: { workouts }, status: 'pushed', created_at: `${WEEK}T05:00:00Z` });
});

describe('my packs (packs/mine)', () => {
  const mine = async () => read(await (await import('@/app/api/packs/mine/route')).GET(req('/api/packs/mine')));
  it('a leader does not become a member because a read failed', async () => {
    user = person('runner', false);
    expect((await mine()).json.packs).toMatchObject([{ id: PACK, role: 'leader' }]);
    fails = (q) => q.table === 'pack_leaders';
    expect((await mine()).status).toBe(500);
    // The table is not there yet: nobody leads, and that is an answer.
    failure = { code: 'PGRST205', message: 'no table' };
    expect((await mine()).json.packs).toMatchObject([{ id: PACK, role: 'member' }]);
    failure = { code: '57014', message: 'timeout' };
    fails = (q) => q.table === 'athletes' && q.columns === 'group_id';
    expect((await mine()).status).toBe(500);
  });
});

describe('the pack itself (loadPack)', () => {
  it('the text of a database error stays on the server', async () => {
    fails = (q) => q.table === 'groups';
    expect((await (await (await import('@/app/api/packs/[id]/leader-status/route')).GET(req('/leader-status'), p)).json())).toEqual({ error: 'failed', code: 'internal' });
  });
  const status = async () => (await (await import('@/app/api/packs/[id]/leader-status/route')).GET(req('/leader-status'), p)).status;
  it('a failed read is an error; no such pack is still 404', async () => {
    fails = (q) => q.table === 'groups';
    expect(await status()).toBe(500);
    failure = { code: '22P02', message: 'invalid input syntax for type uuid' }; // an address that is no pack's
    expect(await status()).toBe(404);
    fails = () => false; db.tables.groups.length = 0;
    expect(await status()).toBe(404);
  });
});

describe("the leader's home", () => {
  const home = async () => read(await (await import('@/app/api/packs/[id]/home/route')).GET(req('/home'), p));
  it('messages that were not read are an error, not "nothing to send"', async () => {
    expect(await home()).toMatchObject({ status: 200, json: { today: { title: 'Easy' }, moments: [] } });
    fails = (q) => q.table === 'pack_moments';
    expect((await home()).status).toBe(500);
    failure = { code: 'PGRST205', message: 'no table' }; // not there yet: there are none
    expect(await home()).toMatchObject({ status: 200, json: { moments: [] } });
  });
});

describe('the reminder to read (read-nudge)', () => {
  const nudge = async (context: object) => read(await (await import('@/app/api/academy/read-nudge/route')).POST(
    new Request('http://x/n', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ athleteIds: [M1], ...context }) })));
  beforeEach(() => {
    db.tables.athletes.push({ id: M1, coach_id: COACH_ID, name: 'Dana', status: 'active', group_id: PACK, last_seen_at: null });
    db.tables.academy_week_moments.push({ id: MOMENT, author_id: 'l1', sent_at: '2026-12-20T08:00:00Z' });
    db.tables.academy_week_moment_receipts.push({ moment_id: MOMENT, athlete_id: M1, read_at: null });
  });
  it.each([
    ['weekly_plans', { packId: PACK }],
    ['academy_week_moments', { momentId: MOMENT }],
    ['academy_week_moment_receipts', { momentId: MOMENT }],
  ])('%s, not read: an error, not "nobody to remind", and nobody is reminded', async (table, context) => {
    fails = (q) => q.table === table;
    expect((await nudge(context)).status).toBe(500);
    expect(push).not.toHaveBeenCalled();
    expect(db.tables.read_nudges).toHaveLength(0);
    fails = () => false;
    expect((await nudge(context)).json).toMatchObject({ sent: [M1], skipped: [] });
    // 27.12: the runner's own week, not the staff's builder; a week message keeps its own link.
    const url = 'momentId' in context ? `/dashboard/academy?moment=${MOMENT}` : '/dashboard';
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ athleteId: M1, kind: 'academy_read_nudge', url }));
  });
});

describe("the coach's pulse", () => {
  const pulse = async () => read(await (await import('@/app/api/coach/pulse/route')).GET(req('/api/coach/pulse')));
  it('runners or answers that were not read are an error, not "nobody needs you"', async () => {
    db.tables.workout_feedback.push({ id: 'f', athlete_id: 'l1', difficulty: 9, pain: false, pain_detail: null, wants_feedback: true, created_at: new Date().toISOString() });
    expect((await pulse()).json.attention).toMatchObject([{ athleteId: 'l1' }]);
    for (const table of ['workout_feedback', 'athletes']) {
      fails = (q) => q.table === table;
      expect((await pulse()).status, table).toBe(500);
    }
  });
});

describe('what a trainee said before the plan (plan-inputs)', () => {
  const inputs = async () => read(await (await import('@/app/api/academy/plan-inputs/route')).GET(req(`/api/academy/plan-inputs?athleteIds=${M1}`)));
  beforeEach(() => {
    user = person('academy_coach', true);
    db.tables.athletes.push({ id: M1, coach_id: COACH_ID, name: 'Dana', status: 'active', is_academy: true, academy_coach_id: 'l1' });
    db.tables.academy_candidates.push({ id: 'c1', athlete_id: M1 });
    db.tables.academy_characterizations.push({ candidate_id: 'c1', limitations: 'knee' });
  });
  it.each(['athletes', 'academy_trainee_coaches'])("the coach's own trainees were not read (%s): an error, not \"nothing on record\"", async (table) => {
    expect((await inputs()).json.inputs[M1]).toMatchObject({ limitation: 'knee' });
    fails = (q) => q.table === table && (table !== 'athletes' || q.columns === 'id');
    const { status, json } = await inputs();
    expect([status, 'inputs' in json]).toEqual([500, false]);
  });
  it('no table of shared coaches yet: the first coach still reads it', async () => {
    failure = { code: 'PGRST205', message: 'no table' };
    fails = (q) => q.table === 'academy_trainee_coaches';
    expect((await inputs()).json.inputs[M1]).toMatchObject({ limitation: 'knee' });
  });
  it("another coach's trainee is still left out", async () => {
    db.tables.athletes.find((a) => a.id === M1)!.academy_coach_id = 'other';
    expect(await inputs()).toEqual({ status: 200, json: { inputs: {} } });
  });
});

// more below
