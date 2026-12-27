// A trainee's shared coaches could not be read. The first coach alone is never shown, or saved, as if it were all of them:
// saving a trainee's coaches replaces the whole set, so the others would be taken off. Real routes; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const A = '11111111-1111-4111-8111-111111111111'; // the first coach
const B = '22222222-2222-4222-8222-222222222222'; // the second one
const T1 = '33333333-3333-4333-8333-333333333333'; // their trainee, moving in
const CARD = '44444444-4444-4444-8444-444444444444';
let db: ReturnType<typeof createMemoryDb>;
let failing = '';
const boss = { email: 'boss@x', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: boss }), requireStaffCaller: async () => ({ denied: null, caller: boss }),
}));
const sent = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: sent }));
vi.mock('@/lib/email', async (orig) => ({ ...(await orig<object>()), notifyAcademyAccepted: sent, notifyAcademyMoveIn: sent }));

beforeEach(() => {
  vi.stubEnv('STREAM_API_KEY', '');
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {});
  sent.mockClear(); failing = 'academy_trainee_coaches';
  db = createMemoryDb({ fail: (q) => (q.table === failing && q.op === 'select' ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'status', 'approved', 'role', 'extra_roles', 'gender', 'group_id', 'garmin_auth', 'strava_auth', 'is_academy', 'created_at', 'last_seen_at', 'invite_token',
      'academy_intake', 'academy_coach_id', 'academy_joined_on', 'academy_band_id', 'academy_pace_offset_sec', 'groups'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'], academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
    academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'avg_hr', 'activity_id', 'excluded_reason', 'status'],
    academy_candidates: ['id', 'name', 'email', 'phone', 'phone_e164', 'source', 'goal', 'notes', 'athlete_id', 'archived_at', 'archived_reason', 'created_at', 'updated_at', 'invite_token', 'invited_at', 'invited_by', 'accepted_at', 'accepted_by', 'intake'],
    academy_candidate_events: ['id', 'candidate_id', 'stage', 'occurred_at', 'recorded_by', 'note'],
    athlete_activities: ['id', 'athlete_id', 'distance', 'duration', 'start_time', 'activity_type'], benchmark_results: ['id', 'coach_id', 'status'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
  } });
  db.tables.athletes.push(
    { id: A, coach_id: COACH_ID, name: 'Yael', status: 'active', approved: true, role: 'academy_coach', extra_roles: [], is_academy: false },
    { id: B, coach_id: COACH_ID, name: 'Ron', status: 'active', approved: true, role: 'academy_coach', extra_roles: [], is_academy: false },
    { id: T1, coach_id: COACH_ID, name: 'Dana', status: 'active', approved: true, role: 'runner', extra_roles: [], is_academy: true, academy_coach_id: A },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: T1, coach_id: A }, { athlete_id: T1, coach_id: B });
  db.tables.academy_candidates.push({ id: CARD, name: 'Dana', email: 'dana@x', source: 'existing', athlete_id: T1, archived_at: null, accepted_at: null, created_at: '2026-12-01T08:00:00Z' });
});
const said = () => JSON.stringify(vi.mocked(console.error).mock.calls);

describe('accepting an applicant without naming coaches', () => {
  const accept = async () => (await import('@/lib/academy/admit-server')).acceptAction(CARD, boss as never, {});
  it.each(['academy_trainee_coaches', 'athletes'])('%s not read: an error, and nothing is written or sent', async (table) => {
    failing = table;
    const before = JSON.stringify([db.tables.athletes, db.tables.academy_trainee_coaches, db.tables.academy_candidates]);
    expect((await accept()).status).toBe(500);
    expect(JSON.stringify([db.tables.athletes, db.tables.academy_trainee_coaches, db.tables.academy_candidates])).toBe(before);
    expect(sent).not.toHaveBeenCalled();
  });
});

it('an accept that failed and whose mark could not be taken back is said', async () => {
  failing = '';
  const base = db.client.from.bind(db.client);
  let marks = 0;
  db.client.from = ((t: string) => {
    const q = base(t) as unknown as { update: (p: Record<string, unknown>) => unknown };
    const update = q.update.bind(q);
    const no: unknown = new Proxy({}, { get: (_x, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) : () => no) });
    q.update = (p) => (t === 'athletes' || (t === 'academy_candidates' && 'accepted_at' in p && ++marks > 1) ? no : update(p));
    return q;
  }) as never;
  expect((await (await import('@/lib/academy/admit-server')).acceptAction(CARD, boss as never, { coachIds: [A] } as never)).status).toBe(500);
  expect(said()).toContain('the card still says it was');
});

/** The list as the screen gets it; `coaches` = what it says about the trainee, or the status of a failure. */
const listed = async (load: () => Promise<{ GET: (r: Request) => Promise<Response> }>, path: string, coaches: (b: never) => unknown) => {
  const res = await (await load()).GET(new Request(`http://x${path}`));
  return res.ok ? coaches((await res.json()) as never) : res.status;
};
describe('a list that a whole set of coaches is saved from', () => {
  const both = async (load: () => Promise<unknown>) => {
    const failed = await load();
    failing = '';
    return [failed, await load()];
  };
  it('missing details', async () => {
    expect(await both(() => listed(() => import('@/app/api/academy/completion/route'), '/api/academy/completion', (b: { rows: Array<{ coachIds: string[] }> }) => b.rows[0].coachIds))).toEqual([500, [A, B]]);
  });
  it('members', async () => {
    const load = () => listed(() => import('@/app/api/academy/members/route'), '/api/academy/members', (b: { members: Array<{ athleteId: string; academyCoachIds: string[] }> }) => b.members.find((m) => m.athleteId === T1)?.academyCoachIds);
    expect(await load()).toBe(500);
    expect(said()).toContain('Academy members error');
    failing = '';
    expect(await load()).toEqual([A, B]);
  });
  it('applicants', async () => {
    expect(await both(() => listed(() => import('@/app/api/academy/candidates/route'), '/api/academy/candidates', (b: { candidates: Array<{ coachIds: string[] }> }) => b.candidates[0].coachIds))).toEqual([500, [A, B]]);
  });
  // more lists
});
// more below
