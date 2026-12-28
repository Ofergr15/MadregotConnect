// F-02: a coach who leaves the club leaves their trainees first, on every way out, as the roles screen does it; and nobody
// who left can be picked as a coach. The real routes and writes on an in-memory database; synthetic people; nothing is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

type Query = { table: string; op: string; filters: string[] };
let db: ReturnType<typeof createMemoryDb>;
let failing: (q: Query) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const boss = vi.hoisted(() => ({ email: 'boss@example.test', isSuperUser: false, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: boss }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: boss }),
  requireStaffCaller: async () => ({ denied: null, caller: boss }),
}));
type Push = { kind: string; athleteId: string; actorAthleteId: string | null; copy: (l: 'he' | 'en') => { title: string; body: string } };
const push = vi.hoisted(() => vi.fn(async (_o: Push) => ({})));
vi.mock('@/lib/push', async (orig) => ({ ...(await orig<object>()), notifyAthlete: push }));
const managers = vi.hoisted(() => ({ ids: ['boss'] }));
vi.mock('@/lib/notifications/staff', async (orig) => ({ ...(await orig<object>()), academyManagerIds: async () => managers.ids }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => {} }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ on: false, allow: [] }), clearMaintenanceCache: () => {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => unknown) => { void f(); } }));

/** The logins, which cannot be brought back. */
const logins: string[] = [];
vi.mock('@/lib/admin/logins', async (orig) => ({
  ...(await orig<object>()),
  removeOwnLogins: async () => { logins.push('removed'); return null; },
  ownLogins: async () => { logins.push('removed'); return { emails: [] }; },
}));
vi.mock('@/lib/admin/delete-guard', async (orig) => ({ ...(await orig<object>()), athleteDeleteBlock: async () => ({}) }));

const { selfDeleteAccount } = await import('@/lib/account/self-delete');
const people = await import('@/app/api/admin/people/delete/route');
const queue = await import('@/app/api/admin/entry-queue/remove/route');
const users = await import('@/app/api/admin/users/route');
const athletes = await import('@/app/api/athletes/route');
const coaches = await import('@/app/api/academy/coaches/route');
const coachRoute = await import('@/app/api/academy/coach/route');
const { runBulk } = await import('@/lib/academy/manage-server');

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: id, email: `${id}@example.test`, role: 'runner', extra_roles: [], status: 'active', approved: true, is_academy: false, is_super_user: false, academy_coach_id: null, ...over,
});
const row = (id: string) => db.tables.athletes.find((a) => a.id === id);
const coachesOf = (id: string) => [...new Set([row(id)!.academy_coach_id, ...db.tables.academy_trainee_coaches.filter((l) => l.athlete_id === id).map((l) => l.coach_id)].filter(Boolean))];
const told = () => push.mock.calls.map(([o]) => o).filter((o) => o.kind === 'academy_coach_role_removed');

const json = (method: string, body: unknown) => new Request('http://x/api', { method, body: JSON.stringify(body) });
const del = (id: string) => new Request(`http://x/api?id=${id}`, { method: 'DELETE' });
type Way = [string, (id: string) => Promise<Response>];
const REMOVALS: Way[] = [
  ['the removal on the people screen', (id) => people.POST(json('POST', { athleteId: id, mode: 'soft' }))],
  ['the removal in the entry queue', (id) => queue.POST(json('POST', { athleteId: id, action: 'remove' }))],
  ['PUT /api/athletes with status removed', (id) => athletes.PUT(json('PUT', { id, status: 'removed' }))],
];
const DELETIONS: Way[] = [
  ['the full delete on the people screen', (id) => people.POST(json('POST', { athleteId: id, mode: 'full', confirmName: row(id)!.name }))],
  ['DELETE /api/admin/users', (id) => users.DELETE(del(id))],
  ['DELETE /api/athletes', (id) => athletes.DELETE(del(id))],
];

beforeEach(() => {
  vi.stubEnv('STREAM_API_KEY', '');
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {});
  vi.spyOn(console, 'log').mockReset().mockImplementation(() => {});
  failing = () => false;
  managers.ids = ['boss'];
  logins.length = 0;
  push.mockClear();
  db = createMemoryDb({
    fail: (q) => (failing(q as Query) ? { code: '57014', message: 'timeout' } : null),
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'role', 'extra_roles', 'status', 'approved', 'is_academy', 'is_super_user', 'academy_coach_id', 'academy_joined_on', 'academy_band_id',
        'academy_pace_offset_sec', 'academy_capacity', 'availability', 'group_id', 'created_at', 'removed_at', 'garmin_auth', 'strava_auth', 'strava_athlete_id', 'onboarding_status'],
      push_subscriptions: ['id', 'athlete_id'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
      coaches: ['id', 'email'],
    },
  });
  db.tables.athletes.push(
    person('boss', { role: 'admin' }),
    person('dan', { role: 'academy_coach', name: 'Dan Ron' }),
    person('noa', { role: 'coach', extra_roles: ['academy_coach'], name: 'Noa Bar' }),
    person('t1', { is_academy: true, academy_coach_id: 'dan' }),
    person('t2', { is_academy: true, academy_coach_id: 'dan' }),
    person('t3', { is_academy: true, academy_coach_id: 'noa' }),
  );
  db.tables.academy_trainee_coaches.push(
    { athlete_id: 't1', coach_id: 'dan' }, { athlete_id: 't2', coach_id: 'dan' }, { athlete_id: 't2', coach_id: 'noa' }, { athlete_id: 't3', coach_id: 'noa' },
  );
});

describe('a coach leaves the club', () => {
  it.each([...REMOVALS, ...DELETIONS])('%s: the trainees are released, a second coach stays, and the managers hear it once', async (_n, leave) => {
    expect((await leave('dan')).status).toBe(200);
    expect(row('dan')?.status ?? 'deleted').toMatch(/^(removed|deleted)$/);
    expect([coachesOf('t1'), coachesOf('t2'), coachesOf('t3')]).toEqual([[], ['noa'], ['noa']]);
    expect(told().map((o) => [o.athleteId, o.actorAthleteId, o.copy('en')])).toEqual([
      ['boss', 'boss', { title: '🎓 Dan Ron is no longer an academy coach', body: '2 trainees were unassigned. One has no coach now.' }],
    ]);
  });

  it.each(REMOVALS)('%s: a second time, or for a runner, tells nobody', async (_n, leave) => {
    await leave('dan');
    push.mockClear();
    expect((await leave('dan')).status).toBe(200);
    expect((await leave('t3')).status).toBe(200);
    expect(told()).toEqual([]);
    expect(coachesOf('t3')).toEqual(['noa']);
  });

  it('a manager who leaves is not told about themselves', async () => {
    managers.ids = ['boss', 'dan'];
    await REMOVALS[0][1]('dan');
    expect(told().map((o) => o.athleteId)).toEqual(['boss']);
  });

  it('coming back does not bring the trainees back; a pause ends nothing', async () => {
    await athletes.PUT(json('PUT', { id: 'noa', status: 'paused' }));
    expect(coachesOf('t3')).toEqual(['noa']);
    await REMOVALS[1][1]('dan');
    expect((await queue.POST(json('POST', { athleteId: 'dan', action: 'restore' }))).status).toBe(200);
    expect([row('dan')!.status, coachesOf('t1'), coachesOf('t2')]).toEqual(['active', [], ['noa']]);
  });

  it("another club's person: PUT releases nobody", async () => {
    row('dan')!.coach_id = 'another-club';
    expect((await athletes.PUT(json('PUT', { id: 'dan', status: 'removed' }))).status).toBe(403);
    expect(coachesOf('t1')).toEqual(['dan']);
  });
});

describe('the trainees cannot all be released', () => {
  const unread = (q: Query) => q.table === 'academy_trainee_coaches' && q.op === 'select';
  it.each([...REMOVALS, ...DELETIONS])('%s: not read = an error with nothing changed, and trying again does all of it', async (_n, leave) => {
    const before = structuredClone(db.tables);
    failing = unread;
    const res = await leave('dan');
    expect([res.status, (await res.json()).code]).toEqual([500, 'trainees_not_released']);
    expect(db.tables).toEqual(before);
    expect([logins, told()]).toEqual([[], []]);

    failing = () => false;
    expect((await leave('dan')).status).toBe(200);
    expect([coachesOf('t1'), coachesOf('t2')]).toEqual([[], ['noa']]);
    expect(told()).toHaveLength(1);
  });

  it.each([...REMOVALS, ...DELETIONS])('%s: one is stuck = the coach stays in the club, and the push does not say they left', async (_n, leave) => {
    failing = (q) => q.table === 'academy_trainee_coaches' && q.op === 'delete' && q.filters.includes('athlete_id=eq.t2');
    expect((await leave('dan')).status).toBe(500);
    expect([row('dan')!.status, logins, coachesOf('t1'), coachesOf('t2')]).toEqual(['active', [], [], ['dan', 'noa']]);
    expect(told().map((o) => o.copy('en').title)).toEqual(["🎓 A change in Dan Ron's trainees"]);

    failing = () => false;
    expect((await leave('dan')).status).toBe(200);
    expect(coachesOf('t2')).toEqual(['noa']);
    expect(told()[1].copy('en')).toEqual({ title: '🎓 Dan Ron is no longer an academy coach', body: 'One trainee was unassigned. All of them still have another coach.' });
  });

  it('their own deletion in the app stops before anything, so they can try again', async () => {
    const before = structuredClone(db.tables);
    failing = unread;
    const r = await selfDeleteAccount(db.client, { ...row('dan'), role: 'runner', strava_auth: null } as never, null);
    expect([r.ok, r.error]).toEqual([false, 'trainees_not_released']);
    expect(db.tables).toEqual(before);
    expect(logins).toEqual([]);
  });
});

describe('the full deletion stops at the faces of somebody who used to coach', () => {
  const ID = '44444444-4444-4444-8444-444444444444';
  it.each(['athlete_merge_log', 'athlete_faces'])('%s was not read: their trainees stay, and nobody hears that they left', async (table) => {
    db.tables.athletes.push(person(ID, { name: 'Gil Bar' }));
    row('t1')!.academy_coach_id = ID;
    db.tables.academy_trainee_coaches.push({ athlete_id: 't1', coach_id: ID });
    const before = structuredClone(db.tables);
    failing = (q) => q.table === table;
    const r = await selfDeleteAccount(db.client, { ...row(ID), strava_auth: null } as never, null, { everything: true });
    expect(r.failed).toEqual([expect.stringMatching(/^faces unread: /)]);
    expect(db.tables).toEqual(before);
    expect([logins, told()]).toEqual([[], []]);
  });
});

describe('who can be picked as a coach', () => {
  it.each([['removed', { status: 'removed' }], ['disconnected', { status: 'disconnected' }], ['not approved', { approved: false }]])(
    '%s: not in the list, and refused by every way to assign', async (_n, state) => {
      db.tables.athletes.push(person('old', { role: 'academy_coach', ...state }));
      const list = await (await coaches.GET(new Request('http://x/api/academy/coaches'))).json();
      expect(list.coaches.map((c: { id: string }) => c.id).sort()).toEqual(['dan', 'noa']);

      expect((await coachRoute.PUT(json('PUT', { athleteId: 't3', coachIds: ['old'] }))).status).toBe(400);
      expect((await runBulk({ action: 'addCoach', athleteIds: ['t3'], coachIds: ['old'], notify: false } as never, boss as never)).status).toBe(400);
      expect(coachesOf('t3')).toEqual(['noa']);
    });

  it('a coach in the club still can be', async () => {
    expect((await coachRoute.PUT(json('PUT', { athleteId: 't3', coachIds: ['noa', 'dan'] }))).status).toBe(200);
    expect(coachesOf('t3').sort()).toEqual(['dan', 'noa']);
  });
});
