import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createMemoryDb, uid } from './helpers/memory-db';
import { mayAssignPaceLeader, scopeCoversRunner, staffScope } from '@/lib/auth/role-scope';
import { STAFF_HOLDING_ROLES, holdsStaffRole, rolesToColumns } from '@/lib/auth/roles';
import { staffMaySeePain } from '@/lib/feedback/pain';
import { ROUTABLE_ROLES } from '@/lib/notifications/routing';

/**
 * Q-107a — the 10-role model, with no new exposure. Club manager: staff, never pain, never
 * routed, never primary role. U21 coach: opens no staff gate. Academy coach: academy runners
 * only. Pace-group leader: one per group, picked by coach / manager / admin; nothing else.
 */

const sup = (roles: string[]) => ({ isSuperUser: false, role: roles[0], roles });

describe('staffScope', () => {
  it('maps each role to its reach', () => {
    expect(staffScope({ isSuperUser: true })).toBe('full');
    expect(staffScope(sup(['runner', 'club_manager']))).toBe('full');
    expect(staffScope(sup(['coach']))).toBe('full');
    expect(staffScope(sup(['academy_coach']))).toBe('academy');
    expect(staffScope(sup(['academy_coach', 'coach']))).toBe('full');
    expect(staffScope(sup(['runner', 'u21_coach']))).toBe('youth');
    expect(staffScope(sup(['core_runner']))).toBe('none');
  });
  it('narrows the academy coach to academy runners and gives the U21 coach no staff reach', () => {
    expect(scopeCoversRunner('academy', { isAcademy: true, isYouth: false })).toBe(true);
    expect(scopeCoversRunner('academy', { isAcademy: false, isYouth: false })).toBe(false);
    expect(scopeCoversRunner('youth', { isAcademy: false, isYouth: true })).toBe(false);
    expect(scopeCoversRunner('none', { isAcademy: true, isYouth: true })).toBe(false);
  });
});

describe('club manager and U21 coach roles', () => {
  it('club_manager is staff; u21_coach is not', () => {
    expect(holdsStaffRole(['runner', 'club_manager'])).toBe(true);
    expect(holdsStaffRole(['runner', 'u21_coach'])).toBe(false);
    expect(STAFF_HOLDING_ROLES).not.toContain('u21_coach');
  });
  it('a manager never sees pain — club or academy runner', () => {
    const c = { athleteId: uid(), isSuperUser: false, roles: ['runner', 'club_manager'] };
    expect(staffMaySeePain(c, { isAcademy: false, academyCoachIds: [] })).toBe(false);
    expect(staffMaySeePain(c, { isAcademy: true, academyCoachIds: [] })).toBe(false);
    expect(staffMaySeePain({ ...c, roles: ['runner', 'u21_coach'] }, { isAcademy: false, academyCoachIds: [] })).toBe(false);
  });
  it('neither new role is ever routed a management alert', () => {
    expect(ROUTABLE_ROLES as readonly string[]).not.toContain('club_manager');
    expect(ROUTABLE_ROLES as readonly string[]).not.toContain('u21_coach');
  });
  it('both new roles ride extra_roles, never the primary role', () => {
    expect(rolesToColumns(['club_manager', 'u21_coach'], 'runner')).toEqual({ role: 'runner', extra_roles: ['club_manager', 'u21_coach'] });
  });
  it('the migration seeds both tab matrices for both roles and allows them in extra_roles', () => {
    const sql = readFileSync(join(__dirname, '..', '..', 'supabase', 'migrations', '451_roles_v2.sql'), 'utf8');
    for (const role of ['club_manager', 'u21_coach']) {
      expect(sql).toMatch(new RegExp(`INSERT INTO role_tab_permissions[\\s\\S]*?'${role}'`));
      expect(sql).toMatch(new RegExp(`INSERT INTO role_mobile_tab_permissions[\\s\\S]*?'${role}'`));
      expect(sql).toMatch(new RegExp(`extra_roles <@ ARRAY\\[[^\\]]*'${role}'`));
    }
  });
});

describe('who assigns a pace-group leader', () => {
  it('coach, club manager, admin, super user — not an academy or U21 coach, not a runner', () => {
    expect(mayAssignPaceLeader(sup(['coach']))).toBe(true);
    expect(mayAssignPaceLeader(sup(['runner', 'club_manager']))).toBe(true);
    expect(mayAssignPaceLeader(sup(['admin']))).toBe(true);
    expect(mayAssignPaceLeader({ isSuperUser: true })).toBe(true);
    expect(mayAssignPaceLeader(sup(['academy_coach']))).toBe(false);
    expect(mayAssignPaceLeader(sup(['runner', 'u21_coach']))).toBe(false);
    expect(mayAssignPaceLeader(sup(['runner']))).toBe(false);
  });
});

// ── PUT /api/groups/{id}/leader ──────────────────────────────────────────────
const G1 = uid(), G2 = uid(), A = uid(), B = uid(), PENDING = uid();
type Caller = { isStaff: boolean; isSuperUser: boolean; roles: string[]; viewingAsBy?: string };
const caller: { current: Caller } = { current: { isStaff: true, isSuperUser: false, roles: ['coach'] } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaffCaller: async () => {
    const c = { email: 'x', athleteId: uid(), role: caller.current.roles[0], ...caller.current };
    return c.isStaff || c.isSuperUser ? { denied: null, caller: c } : { denied: new Response('{}', { status: 403 }), caller: c };
  },
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { PUT } = await import('@/app/api/groups/[id]/leader/route');
const put = async (groupId: string, body: unknown) => {
  const r = await PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id: groupId }) });
  return { status: r.status, body: await r.json() };
};

describe('PUT /api/groups/{id}/leader', () => {
  beforeEach(() => {
    caller.current = { isStaff: true, isSuperUser: false, roles: ['coach'] };
    db = createMemoryDb({ schema: { groups: ['id', 'leader_athlete_id'], athletes: ['id', 'group_id', 'status'] } });
    db.tables.groups.push({ id: G1, leader_athlete_id: null }, { id: G2, leader_athlete_id: A });
    db.tables.athletes.push(
      { id: A, group_id: G1, status: 'active' },
      { id: B, group_id: G2, status: 'active' },
      { id: PENDING, group_id: G1, status: 'invited' },
    );
  });

  it('a coach sets a member of the group as its leader; they leave any other group they led', async () => {
    const r = await put(G1, { athleteId: A });
    expect(r).toEqual({ status: 200, body: { groupId: G1, leaderAthleteId: A } });
    expect(db.tables.groups.find((g) => g.id === G1)?.leader_athlete_id).toBe(A);
    expect(db.tables.groups.find((g) => g.id === G2)?.leader_athlete_id).toBeNull();
  });
  it('the club manager may; an academy coach may not', async () => {
    caller.current = { isStaff: true, isSuperUser: false, roles: ['runner', 'club_manager'] };
    expect((await put(G1, { athleteId: A })).status).toBe(200);
    caller.current = { isStaff: true, isSuperUser: false, roles: ['academy_coach'] };
    expect((await put(G1, { athleteId: A })).status).toBe(403);
  });
  it('a runner (a U21 coach included) is refused by the staff gate', async () => {
    caller.current = { isStaff: false, isSuperUser: false, roles: ['runner', 'u21_coach'] };
    expect((await put(G1, { athleteId: A })).status).toBe(403);
  });
  it('refuses someone outside the group or not active, and clears with null', async () => {
    expect((await put(G1, { athleteId: B })).body.code).toBe('not_in_group');
    expect((await put(G1, { athleteId: PENDING })).body.code).toBe('not_in_group');
    expect((await put(G2, { athleteId: null })).status).toBe(200);
    expect(db.tables.groups.find((g) => g.id === G2)?.leader_athlete_id).toBeNull();
  });
  it('refused in view-as; 404 for an unknown group; 400 for a bad body', async () => {
    expect((await put(uid(), { athleteId: A })).status).toBe(404);
    expect((await put(G1, { athleteId: 5 })).status).toBe(400);
    caller.current = { ...caller.current, viewingAsBy: 'admin' };
    expect((await put(G1, { athleteId: A })).status).toBe(403);
  });
});
