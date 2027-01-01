// The users list (PUT /api/admin/users) shows one role a person. Making a staff account a member there takes all its staff roles,
// also the ones beside the main one, and lets its academy trainees go. The real route and the real writes on an in-memory
// database; synthetic people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111';
const T = '22222222-2222-4222-8222-222222222222';
let db: ReturnType<typeof createMemoryDb>;
type Query = { table: string; op: string };
let onQuery: (q: Query) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), canGrantAdmin: () => true }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'boss@x', isSuperUser: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] } }),
}));
const push = vi.hoisted(() => vi.fn(async (_o: { kind: string }) => ({})));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: push }));
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), academyManagerIds: async () => ['boss'] }));
const log = vi.hoisted(() => vi.fn(async (_db: unknown, _e: { what: string }) => {}));
vi.mock('@/lib/access/grants', async (orig) => ({ ...(await orig<object>()), appendLog: log }));

const row = () => db.tables.athletes.find((a) => a.id === K)!;
const coachesOf = () => db.tables.academy_trainee_coaches.filter((r) => r.athlete_id === T).map((r) => r.coach_id);
const holds = (role: string, extra_roles: string[]) => Object.assign(row(), { role, extra_roles });
const put = async (role: string) => {
  const { PUT } = await import('@/app/api/admin/users/route');
  const res = await PUT(new Request('http://x/api/admin/users', { method: 'PUT', body: JSON.stringify({ email: 'k@x', role }) }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.stubEnv('STREAM_API_KEY', '');
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {});
  push.mockClear(); log.mockClear(); onQuery = () => false;
  db = createMemoryDb({ fail: (q) => (onQuery(q as Query) ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'email', 'name', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'academy_coach_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
  } });
  db.tables.athletes.push(
    { id: K, coach_id: COACH_ID, email: 'k@x', name: 'Coach', status: 'active', approved: true, role: 'coach', extra_roles: ['academy_coach'], is_academy: false, academy_coach_id: null },
    { id: T, coach_id: COACH_ID, email: 't@x', name: 'Dana', status: 'active', approved: true, role: 'runner', extra_roles: [], is_academy: true, academy_coach_id: K },
    { id: 'boss', coach_id: COACH_ID, email: 'boss@x', name: 'Boss', status: 'active', approved: true, role: 'admin', extra_roles: [], is_academy: false, academy_coach_id: null },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: T, coach_id: K });
});

describe('a staff account made a member in the users list', () => {
  it.each([
    ['coach', ['academy_coach']], ['admin', ['coach']], ['admin', ['coach', 'academy_coach', 'academy_manager']], ['academy_coach', ['academy_manager']],
  ])('%s with %j: a runner, and nothing beside it', async (role, extra) => {
    holds(role, extra);
    expect((await put('runner')).status).toBe(200);
    expect(row()).toMatchObject({ role: 'runner', extra_roles: [] });
    expect(coachesOf()).toEqual([]);
  });

  it('the log names every role that went', async () => {
    await put('runner');
    expect(log.mock.calls[0][1].what).toBe('מאמן ← חבר מועדון · − מאמן אקדמיה');
  });

  it('a trainee who could not be released: said, and the roles stay as they were', async () => {
    onQuery = (q) => q.table === 'academy_trainee_coaches' && q.op === 'delete';
    const { status, body } = await put('runner');
    expect([status, body.code]).toEqual([500, 'trainees_not_released']);
    expect(row()).toMatchObject({ role: 'coach', extra_roles: ['academy_coach'] });
    expect(log).not.toHaveBeenCalled();
  });

  it('who they coach can not be read: nothing changes', async () => {
    onQuery = (q) => q.table === 'academy_trainee_coaches' && q.op === 'select';
    expect((await put('runner')).status).toBe(500);
    expect(row()).toMatchObject({ role: 'coach', extra_roles: ['academy_coach'] });
  });
});

describe('what stays', () => {
  it('a runner who manages the academy keeps it, and the trainees, when made גרעין', async () => {
    holds('runner', ['academy_manager']);
    expect((await put('core_runner')).status).toBe(200);
    expect(row()).toMatchObject({ role: 'core_runner', extra_roles: ['academy_manager'] });
    expect(coachesOf()).toEqual([K]);
  });

  it('from admin to coach: admin goes, the academy role and the trainees stay', async () => {
    holds('admin', ['academy_coach']);
    expect((await put('coach')).status).toBe(200);
    expect(row()).toMatchObject({ role: 'coach', extra_roles: ['academy_coach'] });
    expect(coachesOf()).toEqual([K]);
  });

  it('an academy coach made a club coach stops coaching in the academy: the trainees go', async () => {
    holds('academy_coach', []);
    expect((await put('coach')).status).toBe(200);
    expect(coachesOf()).toEqual([]);
  });
});
