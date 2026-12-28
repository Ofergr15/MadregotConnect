// Who the coach's trainees are could not be read. That is an error, never "you have no trainees": an empty list, a zero, or
// a save that quietly drops what belongs to them. The real routes; synthetic people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111'; // the coach
const T1 = '22222222-2222-4222-8222-222222222222'; // their trainee
const NOT_READ = Object.assign(new Error('trainees not read'), { name: 'TraineesNotRead' });
/** As trainee-coaches.ts answers when its read failed: `orThrow` throws, otherwise nobody. `held` = it was read. */
let held: string[] | null = null;
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({
  ...(await orig<object>()),
  traineeIdsOfCoach: async (_db: unknown, _id: string, opts?: { orThrow?: boolean }) => {
    if (held) return held;
    if (opts?.orThrow) throw NOT_READ;
    return [];
  },
}));
let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let user: Record<string, unknown>;
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async () => true }));
vi.mock('@/lib/academy/ask-coach-unhandled-server', async (orig) => ({ ...(await orig<object>()), unhandledEnabled: async () => true }));
const push = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: push }));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: () => {} }));

const as = (role: string) => { user = { email: 'k@x', athleteId: K, role, roles: [role], isStaff: true, isSuperUser: false, canApprove: false, isCoreRunner: false }; };
const req = (path: string, method = 'GET', body?: object) => new Request(`http://x${path}`, { method, headers: { authorization: 'Bearer t' }, ...(body ? { body: JSON.stringify(body) } : {}) });
/** The answer was an error because of THIS read, not of something the test database lacks. */
const saidWhy = () => vi.mocked(console.error).mock.calls.some((c) => c.includes(NOT_READ) || c.includes(NOT_READ.name)); // a line may hold only the error's name

beforeEach(() => {
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {});
  push.mockClear(); held = null; fails = () => false; as('academy_coach');
  db = createMemoryDb({ fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'status', 'approved', 'approved_at', 'role', 'extra_roles', 'is_academy', 'is_core_runner', 'is_story_editor', 'group_id',
      'onboarding_status', 'garmin_auth', 'strava_auth', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'academy_joined_on', 'gender', 'phone'],
    groups: ['id', 'name'], academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_week_moments: ['id', 'week_start', 'kind', 'author_id', 'body', 'goals', 'notes', 'updated_at', 'sent_at', 'scheduled_at'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'created_at'],
  } });
  db.tables.athletes.push(
    { id: K, coach_id: COACH_ID, name: 'Coach', status: 'active', approved: true, role: 'academy_coach', extra_roles: [], is_academy: false },
    { id: T1, coach_id: COACH_ID, name: 'Dana', status: 'active', approved: true, role: 'runner', extra_roles: [], is_academy: true, academy_coach_id: K },
  );
});

// Loaded here once: on a busy machine it takes seconds, and they are not to come out of the first test's five.
await import('@/app/api/academy/readiness/route');
const LISTS: Array<[string, () => Promise<{ GET: (r: Request) => Promise<Response> }>, string?]> = [
  ['/api/academy/readiness', () => import('@/app/api/academy/readiness/route')],
  ['/api/academy/coach-today', () => import('@/app/api/academy/coach-today/route')],
  ['/api/academy/queue', () => import('@/app/api/academy/queue/route')],
  ['/api/academy/home', () => import('@/app/api/academy/home/route')],
  ['/api/academy/coach-tools', () => import('@/app/api/academy/coach-tools/route')],
  ['/api/academy/coach-dashboard', () => import('@/app/api/academy/coach-dashboard/route')],
  ['/api/academy/adherence', () => import('@/app/api/academy/adherence/route')],
  ['/api/academy/trends', () => import('@/app/api/academy/trends/route')],
  ['/api/academy/stats', () => import('@/app/api/academy/stats/route')],
  ['/api/academy/hub?view=coach', () => import('@/app/api/academy/hub/route')],
  ['/api/academy/completion', () => import('@/app/api/academy/completion/route')],
  ['/api/academy/copy-week?athleteId=22222222-2222-4222-8222-222222222222&weekStart=2026-12-20', () => import('@/app/api/academy/copy-week/route')],
  ['/api/academy/threads/unhandled', () => import('@/app/api/academy/threads/unhandled/route')],
  ['/api/academy/weekly-report/preview', () => import('@/app/api/academy/weekly-report/preview/route')],
  ['/api/academy/week-moments', () => import('@/app/api/academy/week-moments/route')],
  ['/api/academy/week-moments/board', () => import('@/app/api/academy/week-moments/board/route'), 'academy_manager'],
  ['/api/coach/alerts', () => import('@/app/api/coach/alerts/route')],
  ['/api/coach/compliance-grid', () => import('@/app/api/coach/compliance-grid/route')],
  ['/api/coach/week-km', () => import('@/app/api/coach/week-km/route')],
  ['/api/coach/workouts', () => import('@/app/api/coach/workouts/route')],
  ['/api/academy/benchmarks?status=pending', () => import('@/app/api/academy/benchmarks/route')],
  ['/api/workout-feedback?athleteId=22222222-2222-4222-8222-222222222222&activityId=1', () => import('@/app/api/workout-feedback/route')],
  // more lists
];
describe("a list of the coach's trainees", () => {
  it.each(LISTS)('%s', async (path, route, role) => {
    if (role) as(role);
    const res = await (await route()).GET(req(path));
    expect([res.status, saidWhy()]).toEqual([500, true]);
  });
});
it('asking everybody for a test: an error, and nobody is asked', async () => {
  const res = await (await import('@/app/api/academy/completion/request/route')).POST(req('/api/academy/completion/request', 'POST', {}));
  expect([res.status, saidWhy(), push.mock.calls.length]).toEqual([500, true, 0]);
});

it('saving a week message: an error, and the personal notes stay', async () => {
  db.tables.academy_week_moments.push({ id: 'm', week_start: '2026-12-20', kind: 'plan', author_id: K, body: 'old', goals: [], notes: { [T1]: 'easy on the knee' }, sent_at: null, scheduled_at: null });
  const save = async () => (await import('@/app/api/academy/week-moments/route')).PUT(req('/api/academy/week-moments', 'PUT', { weekStart: '2026-12-20', kind: 'plan', body: 'new', notes: { [T1]: 'easy on the knee' } }));
  expect([(await save()).status, saidWhy()]).toEqual([500, true]);
  expect(db.tables.academy_week_moments).toEqual([expect.objectContaining({ body: 'old', notes: { [T1]: 'easy on the knee' } })]);
  held = [T1];
  expect((await save()).status).toBe(200);
  expect(db.tables.academy_week_moments).toEqual([expect.objectContaining({ body: 'new', notes: { [T1]: 'easy on the knee' } })]);
});

describe('the manager stops a coach', () => {
  const stop = async () => (await import('@/app/api/academy/coaches/route')).PUT(req('/api/academy/coaches', 'PUT', { athleteId: K, coach: false }));
  beforeEach(() => { as('academy_manager'); db.tables.athletes[1].status = 'removed'; });
  it('trainees not read: an error, and the role stays', async () => {
    expect([(await stop()).status, saidWhy()]).toEqual([500, true]);
    expect(db.tables.athletes[0].role).toBe('academy_coach');
  });
  it("a trainee's other coaches not read: an error, and nobody loses a coach", async () => {
    held = [T1];
    db.tables.academy_trainee_coaches.push({ athlete_id: T1, coach_id: K }, { athlete_id: T1, coach_id: 'other' });
    fails = (q) => q.table === 'academy_trainee_coaches';
    expect((await stop()).status).toBe(500);
    expect([db.tables.athletes[0].role, db.tables.athletes[1].academy_coach_id, db.tables.academy_trainee_coaches.length]).toEqual(['academy_coach', K, 2]);
  });
});

describe('the admin takes the coach role', () => {
  const take = async () => (await import('@/app/api/admin/roles/route')).PUT(req('/api/admin/roles', 'PUT', { athleteId: K, roles: [] }));
  beforeEach(() => { as('admin'); });
  it('trainees not read: an error, and the role stays', async () => {
    expect([(await take()).status, saidWhy()]).toEqual([500, true]);
    expect(db.tables.athletes[0].role).toBe('academy_coach');
  });
  it("a trainee's other coaches not read: an error, and nobody loses a coach", async () => {
    held = [T1];
    db.tables.academy_trainee_coaches.push({ athlete_id: T1, coach_id: K }, { athlete_id: T1, coach_id: 'other' });
    fails = (q) => q.table === 'academy_trainee_coaches';
    expect((await take()).status).toBe(500);
    expect([db.tables.athletes[0].role, db.tables.athletes[1].academy_coach_id, db.tables.academy_trainee_coaches.length]).toEqual(['academy_coach', K, 2]);
  });
});

it('deleting an application: trainees not read is a refusal, and the account stays', async () => {
  const { deleteApplication } = await import('@/lib/academy/manage-server');
  const res = await deleteApplication({ athleteId: K, candidateId: null });
  expect([res.status, (await res.json()).error, saidWhy()]).toEqual([409, 'Cannot verify this account, so it was not deleted', true]);
  expect(db.tables.athletes.some((a) => a.id === K)).toBe(true);
});

describe("the staff's screens, for an academy coach", () => {
  it('the scope throws when asked to, and is still their own trainees when it was read', async () => {
    const { staffAthleteScope } = await import('@/lib/academy/staff-scope');
    const caller = { isSuperUser: false, athleteId: K, role: 'academy_coach', roles: ['academy_coach'] };
    await expect(staffAthleteScope(db.client as never, caller, { orThrow: true })).rejects.toBe(NOT_READ);
    held = [T1];
    expect(await staffAthleteScope(db.client as never, caller, { orThrow: true })).toEqual(new Set([T1]));
  });
  it('answering, and marking as handled: an error, and nothing is written or sent', async () => {
    db.tables.workout_feedback.push({ id: 'f', athlete_id: T1, pain: true, coach_reply: null, coach_reply_at: null, created_at: new Date().toISOString() });
    const handled = await (await import('@/app/api/workout-feedback/handled/route')).POST(req('/api/workout-feedback/handled', 'POST', { ids: ['f'] }));
    const reply = await (await import('@/app/api/workout-feedback/reply/route')).POST(req('/api/workout-feedback/reply', 'POST', { feedbackId: 'f', reply: 'well done' }));
    expect([handled.status, reply.status, saidWhy(), push.mock.calls.length]).toEqual([500, 500, true, 0]);
    expect(db.tables.workout_feedback[0]).toMatchObject({ coach_reply: null, coach_reply_at: null });
  });
});

// more below
