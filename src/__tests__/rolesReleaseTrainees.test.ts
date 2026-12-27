// Taking the coach role lets the coach's trainees go: right after the role is saved, that coach only, and never in silence.
// The real route and the real writes on an in-memory database; synthetic people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

const K = '11111111-1111-4111-8111-111111111111'; // the coach
const T1 = '22222222-2222-4222-8222-222222222222'; // their trainee, first
const T2 = '33333333-3333-4333-8333-333333333333'; // their trainee, shared
const NEW = '44444444-4444-4444-8444-444444444444'; // another coach
let db: ReturnType<typeof createMemoryDb>;
type Query = { table: string; op: string; filters: string[]; payload: unknown };
let onQuery: (q: Query) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'boss@x', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] } }),
}));
type Push = { kind: string; athleteId: string; copy: (l: 'he' | 'en') => { title: string; body: string } };
const push = vi.hoisted(() => vi.fn(async (_o: Push) => ({})));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: push }));
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), academyManagerIds: async () => ['boss'] }));
const membership = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/academy/membership-server', async (orig) => ({ ...(await orig<object>()), applyAcademyMembership: membership }));

const coachesOf = (id: string) => db.tables.academy_trainee_coaches.filter((r) => r.athlete_id === id).map((r) => r.coach_id);
const person = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const pushed = () => push.mock.calls.map(([o]) => o.kind);
const take = async (more: object = {}) => {
  const { PUT } = await import('@/app/api/admin/roles/route');
  const res = await PUT(new Request('http://x/api/admin/roles', { method: 'PUT', body: JSON.stringify({ athleteId: K, roles: ['coach'], ...more }) }));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.stubEnv('STREAM_API_KEY', '');
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {});
  push.mockClear(); membership.mockReset(); onQuery = () => false;
  db = createMemoryDb({ fail: (q) => (onQuery(q as Query) ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'status', 'approved', 'role', 'extra_roles', 'is_academy', 'is_core_runner', 'is_story_editor', 'academy_coach_id'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
  } });
  db.tables.athletes.push(
    { id: K, coach_id: COACH_ID, name: 'Coach', status: 'active', role: 'coach', extra_roles: ['academy_coach'], is_academy: false, is_core_runner: false, is_story_editor: false, academy_coach_id: null },
    { id: T1, coach_id: COACH_ID, name: 'Dana', status: 'active', role: 'runner', extra_roles: [], is_academy: true, academy_coach_id: K },
    { id: T2, coach_id: COACH_ID, name: 'Omer', status: 'active', role: 'runner', extra_roles: [], is_academy: true, academy_coach_id: NEW },
    // The admin who saves: the last admin is never taken off.
    { id: 'boss', coach_id: COACH_ID, name: 'Boss', status: 'active', role: 'admin', extra_roles: [], is_academy: false, academy_coach_id: null },
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: T1, coach_id: K }, { athlete_id: T2, coach_id: NEW }, { athlete_id: T2, coach_id: K });
});

describe('the trainees go right after the role', () => {
  it('a coach given to a trainee while the role was being saved stays', async () => {
    onQuery = (q) => {
      if (q.table === 'athletes' && q.op === 'update' && 'role' in (q.payload as object)) {
        db.tables.academy_trainee_coaches.push({ athlete_id: T1, coach_id: NEW });
        onQuery = () => false;
      }
      return false;
    };
    const { status, body } = await take();
    expect([status, body.traineesReleased, body.traineesOrphaned]).toEqual([200, 2, 0]);
    expect([coachesOf(T1), person(T1).academy_coach_id, coachesOf(T2)]).toEqual([[NEW], NEW, [NEW]]);
  });

  it('a later step that fails does not leave them with this coach', async () => {
    membership.mockRejectedValue(new Error('later step'));
    expect((await take({ academy: true })).status).toBe(500);
    expect([coachesOf(T1), person(T1).academy_coach_id, coachesOf(T2)]).toEqual([[], null, [NEW]]);
    expect(pushed()).toContain('academy_coach_role_removed');
  });
});

vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}) }));
describe('a trainee who could not be released', () => {
  const stuck = (q: Query) => q.table === 'academy_trainee_coaches' && q.op === 'delete' && JSON.stringify(q.filters).includes(T1);
  it('is not a success: the answer names them, the role stays, and a second try releases them', async () => {
    onQuery = stuck;
    const first = await take({ storyEditor: true });
    expect([first.status, first.body]).toEqual([500, { error: 'trainees_not_released', notReleased: ['Dana'] }]);
    expect(person(K)).toMatchObject({ role: 'coach', extra_roles: ['academy_coach'], is_story_editor: false });
    expect([coachesOf(T1), coachesOf(T2)]).toEqual([[K], [NEW]]);
    onQuery = () => false;
    const second = await take();
    expect([second.status, second.body.traineesReleased, person(K).extra_roles, coachesOf(T1)]).toEqual([200, 1, [], []]);
  });

  it('the managers hear about those who were released, not that the coach left; the second save counts its own', async () => {
    const told = () => push.mock.calls.map(([o]) => ({ kind: o.kind, to: o.athleteId, ...o.copy('en') }));
    onQuery = stuck; await take();
    const to = { kind: 'academy_coach_role_removed', to: 'boss' };
    const first = { ...to, title: "🎓 A change in Coach's trainees", body: 'One trainee was unassigned. All of them still have another coach.' };
    expect(told()).toEqual([first]);
    onQuery = () => false; await take();
    expect(told()).toEqual([first, { ...to, title: '🎓 Coach is no longer an academy coach', body: 'One trainee was unassigned. One has no coach now.' }]);
  });

  it('nobody was released: nothing to tell', async () => {
    onQuery = (q) => q.table === 'academy_trainee_coaches' && q.op === 'delete';
    const res = await take();
    expect([res.status, res.body.notReleased.sort(), pushed()]).toEqual([500, ['Dana', 'Omer'], []]);
  });

  it('the role is put back on a second try; when that fails too, the answer says it is gone', async () => {
    const backs = async (failures: number) => {
      let seen = 0;
      onQuery = (q) => stuck(q) || (q.table === 'athletes' && q.op === 'update'
        && ((q.payload as { extra_roles?: string[] }).extra_roles ?? []).includes('academy_coach') && ++seen <= failures);
      return take();
    };
    const once = await backs(1);
    expect([once.status, once.body.roleRemoved, person(K).extra_roles]).toEqual([500, undefined, ['academy_coach']]);
    const twice = await backs(2);
    expect([twice.status, twice.body]).toEqual([500, { error: 'trainees_not_released', notReleased: ['Dana'], notPutBack: true, roleRemoved: true }]);
    expect([person(K).extra_roles, coachesOf(T1)]).toEqual([[], [K]]);
  });

  // Another admin's save lands after this one was written and before it is put back.
  const meanwhile = (theirs: object) => { onQuery = (q) => { if (!stuck(q)) return false; Object.assign(person(K), theirs); return true; }; };
  it.each([
    ['took more away', { role: 'admin', extra_roles: ['academy_coach'] }, { role: 'runner', extra_roles: [] }],
    ['gave admin', { role: 'coach', extra_roles: ['academy_coach'] }, { role: 'admin', extra_roles: ['coach'] }],
  ])('another admin %s meanwhile: theirs stays, and it is a failure', async (_n, at, theirs) => {
    Object.assign(person(K), at);
    meanwhile(theirs);
    const res = await take();
    expect([res.status, res.body.error, res.body.notPutBack]).toEqual([500, 'trainees_not_released', true]);
    expect(person(K)).toMatchObject(theirs);
    // Gone for good only when they can't coach now.
    expect(res.body.roleRemoved).toBe(theirs.role === 'admin' ? undefined : true);
  });

  it('only what this save changed goes back: a switch somebody else moved meanwhile stays', async () => {
    onQuery = (q) => { if (!stuck(q)) return false; person(K).is_core_runner = true; return true; };
    expect((await take({ coreRunner: false })).status).toBe(500);
    expect(person(K)).toMatchObject({ extra_roles: ['academy_coach'], is_core_runner: true });
  });

  it('the put-back was written and its answer was lost: it is back', async () => {
    onQuery = (q) => {
      if (q.table !== 'athletes' || q.op !== 'update' || !((q.payload as { extra_roles?: string[] }).extra_roles ?? []).includes('academy_coach')) return stuck(q);
      const lost = !person(K).extra_roles.includes('academy_coach');
      Object.assign(person(K), q.payload);
      return lost;
    };
    const res = await take();
    expect([res.status, res.body]).toEqual([500, { error: 'trainees_not_released', notReleased: ['Dana'] }]);
  });

  it('the web says who, in words', async () => {
    const { saveFlags } = await import('@/components/access/PeopleTab');
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'trainees_not_released', notReleased: ['Dana', 'Omer'] }), { status: 500 }));
    const t = ((key: string, v?: object) => `${key} ${JSON.stringify(v)}`) as never;
    const said = await saveFlags(K, { roles: [], academy: false, storyEditor: false, coreRunner: false, clubManager: false }, t, { roles: ['academy_coach'], academy: false, storyEditor: false, coreRunner: false, clubManager: false });
    expect(said).toBe('errNotReleased {"names":"Dana, Omer"}');
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'trainees_not_released', notReleased: ['Dana'], roleRemoved: true }), { status: 500 }));
    const gone = await saveFlags(K, { roles: [], academy: false, storyEditor: false, coreRunner: false, clubManager: false }, t, { roles: ['academy_coach'], academy: false, storyEditor: false, coreRunner: false, clubManager: false });
    vi.unstubAllGlobals();
    expect(gone).toBe('errRoleRemoved {"names":"Dana"}');
  });
});
// more below
