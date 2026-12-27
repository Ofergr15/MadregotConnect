// R3-16 for the two other doors: the roles screen and PUT /api/athletes. A removal from the academy that failed halfway was
// answered as done. Now it is a failure, nobody is told, and the same request again finishes it. Real writes, synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

type Q = { table: string; op: string; payload: unknown };
let fail: (q: Q) => boolean = () => false;
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const boss = { email: 'boss@example.test', isSuperUser: true, canApprove: true, isStaff: true, athleteId: 'boss', role: 'admin', roles: ['admin'] };
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: boss }) }));
vi.mock('@/lib/auth-session', async (o) => ({ ...(await o<object>()), requireSession: async () => ({ ok: true, user: boss }) }));
const told: string[] = [];
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async (p: { athleteId: string; kind: string }) => { told.push(`${p.athleteId}:${p.kind}`); return {}; } }));
vi.mock('@/lib/notifications/staff', async (o) => ({ ...(await o<object>()), academyManagerIds: async () => ['boss'] }));
vi.mock('@/lib/follows/club-sync', () => ({ syncClubFollows: async () => {} }));
vi.mock('next/server', async (o) => ({ ...(await o<typeof import('next/server')>()), after: (fn: () => unknown) => { void fn(); } }));

const roles = await import('@/app/api/admin/roles/route');
const athletes = await import('@/app/api/athletes/route');
const send = async (put: (r: Request) => Promise<Response>, body: object) => {
  const res = await put(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }));
  await new Promise((r) => setTimeout(r, 5));
  return { status: res.status, body: await res.json() };
};
const viaRoles = (more: object = {}) => send(roles.PUT, { athleteId: 't1', roles: [], academy: false, ...more });
const viaAthletes = (more: object = {}) => send(athletes.PUT, { id: 't1', isAcademy: false, ...more });
const row = () => db.tables.athletes.find((a) => a.id === 't1')!;
const gone = () => {
  expect(row()).toMatchObject({ is_academy: false, academy_coach_id: null });
  expect(db.tables.academy_trainee_coaches.filter((r) => r.athlete_id === 't1')).toEqual([]);
  expect(db.tables.academy_slots[0].active_to).toBeTruthy();
  expect(db.tables.academy_coach_history.filter((r) => r.athlete_id === 't1').map((r) => !!r.ended_on)).toEqual([true]);
};
const STEPS: Array<[string, (q: Q) => boolean]> = [
  ['the history', (q) => q.table === 'academy_coach_history' && q.op === 'update'],
  ['the slots', (q) => q.table === 'academy_slots'],
  ['the first coach', (q) => q.table === 'athletes' && q.op === 'update' && 'academy_coach_id' in (q.payload as object)],
  ['the coach list', (q) => q.table === 'academy_trainee_coaches' && q.op === 'delete'],
];

beforeEach(() => {
  vi.stubEnv('STREAM_API_KEY', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fail = () => false; told.length = 0;
  db = createMemoryDb({ fail: (q) => (fail(q as Q) ? { code: '57014', message: 'timeout' } : null), schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'group_id', 'status', 'approved', 'removed_at', 'created_at', 'role', 'extra_roles', 'is_super_user', 'is_academy', 'is_core_runner', 'is_story_editor', 'academy_coach_id', 'academy_joined_on'],
    academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
    academy_coach_history: ['id', 'athlete_id', 'coach_id', 'started_on', 'ended_on', 'reason'],
    academy_slots: ['id', 'athlete_id', 'active_to'],
    academy_test_invitations: ['id', 'athlete_id', 'status', 'reminder_before_id', 'reminder_after_id', 'updated_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    feature_enablement_audit: ['feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
  } });
  const person = (o: object) => ({ coach_id: COACH_ID, status: 'active', approved: true, role: 'runner', extra_roles: [], is_academy: false, is_core_runner: false, is_story_editor: false, academy_coach_id: null, ...o });
  db.tables.athletes.push(person({ id: 't1', name: 'Yoav', is_academy: true, academy_coach_id: 'dana' }), person({ id: 't2', name: 'Omer', is_academy: true, academy_coach_id: 't1' }), person({ id: 'plain', name: 'Plain' }));
  db.tables.academy_trainee_coaches.push({ athlete_id: 't1', coach_id: 'dana' }, { athlete_id: 't1', coach_id: 'guy' });
  db.tables.academy_coach_history.push({ id: 'h1', athlete_id: 't1', coach_id: 'dana', started_on: '2026-08-12', ended_on: null });
  db.tables.academy_slots.push({ id: 's1', athlete_id: 't1', active_to: null });
});

describe('the roles screen', () => {
  it.each(STEPS)('%s was not written: a failure, the row as before, and the same save finishes it', async (_n, step) => {
    fail = step;
    expect(await viaRoles({ storyEditor: true, roles: ['coach'] })).toEqual({ status: 500, body: { error: 'academy_not_removed' } });
    expect(row()).toMatchObject({ is_academy: true, is_story_editor: false, role: 'runner' });
    expect(told).toEqual([]);
    fail = () => false;
    expect((await viaRoles({ storyEditor: true, roles: ['coach'] })).status).toBe(200);
    gone();
    expect(row()).toMatchObject({ is_story_editor: true, role: 'coach' });
  });
  it('the row could not be put back either: still a failure, and the same save again finishes it', async () => {
    fail = (q) => STEPS[3][1](q) || (q.table === 'athletes' && q.op === 'update' && (q.payload as { is_academy?: boolean }).is_academy === true);
    expect((await viaRoles()).status).toBe(500);
    expect(row().is_academy).toBe(false);
    fail = () => false;
    expect((await viaRoles()).status).toBe(200);
    gone();
  });
  it('their own trainees are not released by a save that failed', async () => {
    Object.assign(row(), { role: 'academy_coach' });
    fail = STEPS[0][1];
    expect((await viaRoles()).status).toBe(500);
    expect(db.tables.athletes.find((a) => a.id === 't2')!.academy_coach_id).toBe('t1');
    fail = () => false;
    expect((await viaRoles()).body).toMatchObject({ success: true, traineesReleased: 1 });
    gone();
  });
  it('the coach role and the academy in one save, and a trainee could not be released: the removal stays, the role goes back', async () => {
    Object.assign(row(), { role: 'academy_coach' });
    fail = (q) => q.table === 'academy_coach_history' && q.op === 'insert' ? false : q.table === 'athletes' && q.op === 'update' && 'academy_coach_id' in (q.payload as object) && gone1();
    const gone1 = () => db.tables.academy_trainee_coaches.every((r) => r.athlete_id !== 't1');
    db.tables.academy_trainee_coaches.push({ athlete_id: 't2', coach_id: 't1' });
    const first = await viaRoles();
    expect(first).toEqual({ status: 500, body: { error: 'trainees_not_released', notReleased: ['Omer'] } });
    gone();
    expect(row().role).toBe('academy_coach');
    fail = () => false;
    expect((await viaRoles()).body).toMatchObject({ success: true, traineesReleased: 1 });
    gone();
    expect(row().role).toBe('runner');
  });
  it("another admin's save landed before the row was put back: theirs stays, and the answer says that the coach role is gone", async () => {
    Object.assign(row(), { role: 'academy_coach' });
    fail = (q) => { if (!STEPS[0][1](q)) return false; Object.assign(row(), { role: 'runner', extra_roles: [], is_story_editor: true }); return true; };
    expect((await viaRoles({ roles: ['coach'] })).body).toEqual({ error: 'academy_not_removed', notPutBack: true, roleRemoved: true, notReleased: ['Omer'] });
    expect(row()).toMatchObject({ role: 'runner', extra_roles: [], is_story_editor: true });
  });
  it('already out, the removal fails again, and somebody gave a role meanwhile: nothing was changed here, so nothing is put back', async () => {
    row().is_academy = false;
    fail = (q) => { if (!STEPS[0][1](q)) return false; row().role = 'coach'; return true; };
    expect((await viaRoles()).body).toEqual({ error: 'academy_not_removed' });
    expect(row()).toMatchObject({ role: 'coach', is_academy: false });
  });
  it('somebody who is not in the academy and has no coach: nothing of it is written', async () => {
    expect((await viaRoles({ athleteId: 'plain' })).status).toBe(200);
    expect(db.log.filter((q) => q.op !== 'select' && q.table.startsWith('academy_'))).toEqual([]);
  });
});

describe('PUT /api/athletes', () => {
  it.each(STEPS)('%s was not written: a failure, nothing else changed, nobody told, and the same request finishes it', async (_n, step) => {
    fail = step;
    expect(await viaAthletes({ status: 'paused' })).toEqual({ status: 500, body: { error: 'Failed to update athlete', code: 'academy_not_removed' } });
    expect(row()).toMatchObject({ is_academy: true, status: 'active' });
    expect(told).toEqual([]);
    fail = () => false;
    expect((await viaAthletes({ status: 'paused' })).status).toBe(200);
    gone();
    expect(row().status).toBe('paused');
    expect([...told].sort()).toEqual(['dana:academy_trainee_removed', 'guy:academy_trainee_removed', 't1:academy_removed']);
  });
  it("another club's athlete, or one who was not read: nothing is ended", async () => {
    row().coach_id = 'another-coach';
    expect((await viaAthletes()).status).toBe(403);
    row().coach_id = COACH_ID;
    fail = (q) => q.table === 'athletes' && q.op === 'select';
    expect((await viaAthletes()).status).toBe(500);
    expect(db.tables.academy_trainee_coaches).toHaveLength(2);
    expect(row()).toMatchObject({ is_academy: true, academy_coach_id: 'dana' });
  });
});

describe('the mark "their plan is written outside" goes when they leave the academy', () => {
  const mark = () => db.tables.feature_enablements.push({ feature: 'plan_kept_outside_person', scope_type: 'athlete', scope_id: 't1', enabled: true, set_by: 'dana', set_at: '2026-12-01T00:00:00Z' });
  it.each([['the roles screen', () => viaRoles()], ['PUT /api/athletes', () => viaAthletes()]])('%s, and a mark that could not be taken off fails nothing', async (_n, leave) => {
    mark();
    fail = (q) => q.table === 'feature_enablements';
    expect((await leave()).status).toBe(200);
    gone();
    expect(db.tables.feature_enablements[0].enabled).toBe(true);
  });
  it.each([['the roles screen', () => viaRoles()], ['PUT /api/athletes', () => viaAthletes()]])('%s: taken off, and only when they leave', async (_n, leave) => {
    mark();
    await viaAthletes({ isAcademy: undefined, status: 'paused' });
    expect(db.tables.feature_enablements[0].enabled).toBe(true);
    expect((await leave()).status).toBe(200);
    expect(db.tables.feature_enablements[0].enabled).toBe(false);
  });
});
