// RR-23: an academy manager moves academy people between packs, and nobody else. The real route on an
// in-memory club; move_athlete_group (migration 326) is played by a function that writes what it writes.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [G1, G2] = [uuid(901), uuid(902)];
const [TRAINEE, MEMBER, APPLICANT, REMOVED] = [1, 2, 3, 4].map(uuid);

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, notes: [] as Array<Record<string, unknown>>, later: [] as Array<() => unknown>, moves: [] as Array<Record<string, unknown>>, onPreview: null as null | (() => void) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (n: Record<string, unknown>) => { h.notes.push(n); } }));
vi.mock('@/lib/group-chat/server', () => ({ syncGroupChats: async () => {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => unknown) => { h.later.push(fn); } }));
vi.mock('@/lib/groups/pack-move', async (orig) => {
  const real = await orig<typeof import('@/lib/groups/pack-move')>();
  // The watch itself is adminPackMove.test.ts; here only what happens to the person while it is checked.
  return { ...real, previewWatchEffect: async () => { h.onPreview?.(); return null; } };
});

const { POST } = await import('@/app/api/admin/pack-move/route');
const manager = { athleteId: uuid(50), email: 'm@x', role: 'runner', roles: ['runner', 'academy_manager'], isStaff: true, isSuperUser: false };
const academyCoach = { ...manager, role: 'academy_coach', roles: ['academy_coach'] };
const clubCoach = { ...manager, role: 'coach', roles: ['coach'] };
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const packs = () => Object.fromEntries(db.tables.athletes.map((a) => [a.id, a.group_id]));
async function post(body: object) {
  const res = await POST(new Request('http://x/api/admin/pack-move', { method: 'POST', body: JSON.stringify(body) }));
  for (const f of h.later.splice(0)) await f();
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  Object.assign(h, { caller: manager, notes: [], later: [], moves: [], onPreview: null });
  db = createMemoryDb({ schema: {
    athletes: ['id', 'coach_id', 'name', 'status', 'approved', 'is_academy', 'group_id', 'pending_group_id', 'pending_group_from', 'garmin_auth'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status'],
    workout_deliveries: ['athlete_id', 'workout_date', 'status', 'workout_key'],
  } });
  db.tables.groups.push({ id: G1, coach_id: COACH_ID, name: 'SUB 2:30' }, { id: G2, coach_id: COACH_ID, name: 'SUB 2:35' });
  const person = (id: string, o: object = {}) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: `p${id.slice(-1)}`, status: 'active', approved: true, is_academy: true, group_id: G1, pending_group_id: null, pending_group_from: null, garmin_auth: null, ...o });
  person(TRAINEE); person(MEMBER, { is_academy: false }); person(APPLICANT, { approved: false }); person(REMOVED, { status: 'removed' });
  db.client.rpc = async (_fn: string, a: Record<string, string | null>) => {
    h.moves.push(a);
    const p = row(a.p_athlete_id!); const from = p.group_id;
    if (from === a.p_to_group_id) return { data: { status: 'unchanged', from_group_id: from }, error: null };
    Object.assign(p, { group_id: a.p_to_group_id, pending_group_id: null, pending_group_from: null });
    return { data: { status: 'moved', from_group_id: from, to_group_id: a.p_to_group_id, move_id: `mv-${h.moves.length}` }, error: null };
  };
});

describe('one person', () => {
  it('an academy trainee: asked, moved, told once, and nothing else about them changes', async () => {
    const before = { ...row(TRAINEE) };
    expect((await post({ athleteId: TRAINEE, toGroupId: G2, dryRun: true })).body).toMatchObject({ dryRun: true, moved: false, from: { id: G1 }, to: { id: G2 } });
    expect(packs()[TRAINEE]).toBe(G1);
    const r = await post({ athleteId: TRAINEE, toGroupId: G2, status: 'removed', isAcademy: false, name: 'other', groupId: uuid(999) });
    expect(r).toMatchObject({ status: 200, body: { moved: true, moveId: 'mv-1' } });
    expect(row(TRAINEE)).toEqual({ ...before, group_id: G2 });
    expect(h.moves[0]).toMatchObject({ p_by_athlete_id: manager.athleteId, p_by_email: 'm@x' });
    expect(h.notes).toHaveLength(1);
    expect(h.notes[0]).toMatchObject({ athleteId: TRAINEE, kind: 'pack_moved', actorAthleteId: manager.athleteId });
  });

  it('taking it back is the same as a coach\'s: a move to where they came from', async () => {
    const { body } = await post({ athleteId: TRAINEE, toGroupId: G2 });
    expect((await post({ athleteId: TRAINEE, toGroupId: body.from.id })).body.moved).toBe(true);
    expect(packs()[TRAINEE]).toBe(G1);
    row(TRAINEE).group_id = null;
    const placed = await post({ athleteId: TRAINEE, toGroupId: G2 });
    expect((await post({ athleteId: TRAINEE, toGroupId: placed.body.from.id })).body.moved).toBe(true);
    expect(packs()[TRAINEE]).toBeNull();
  });

  it.each([['a member outside the academy', MEMBER], ['somebody not let in yet', APPLICANT], ['somebody who was removed', REMOVED]])('%s: refused, also the question', async (_n, id) => {
    for (const dryRun of [true, false]) {
      const r = await post({ athleteId: id, toGroupId: G2, dryRun });
      expect(r).toMatchObject({ status: 403, body: { code: 'not_in_academy' } });
      expect(r.body.from).toBeUndefined();
    }
    expect(h.moves).toEqual([]); expect(h.notes).toEqual([]);
  });

  it('left the academy between the question and the move: refused', async () => {
    h.onPreview = () => { row(TRAINEE).is_academy = false; };
    expect(await post({ athleteId: TRAINEE, toGroupId: G2 })).toMatchObject({ status: 403, body: { code: 'not_in_academy' } });
    expect(h.moves).toEqual([]);
  });

  it('an academy coach: refused, also for a trainee; a manager who is a club coach too moves anyone', async () => {
    h.caller = academyCoach;
    expect((await post({ athleteId: TRAINEE, toGroupId: G2 })).status).toBe(403);
    expect(h.moves).toEqual([]);
    h.caller = { ...manager, roles: ['runner', 'coach', 'academy_manager'] };
    expect((await post({ athleteId: MEMBER, toGroupId: G2 })).status).toBe(200);
  });

  it('while viewing as a manager: refused', async () => {
    h.caller = { ...manager, viewingAsBy: 'boss' };
    expect(await post({ athleteId: TRAINEE, toGroupId: G2 })).toMatchObject({ status: 403, body: { code: 'view_as_read_only' } });
  });
});

it('the right is asked by the move, by approving a request to move, by the watch after a move and by the capabilities answer only: no other route opens with it', () => {
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === '__tests__' ? [] : files(p)) : /\.tsx?$/.test(f) ? [p] : []; });
  const users = files('src').filter((f) => /packMoveRight|inAcademyNow/.test(readFileSync(f, 'utf8')));
  expect(users.sort()).toEqual(['src/app/api/admin/group-change-requests/route.ts', 'src/app/api/admin/pack-move/route.ts', 'src/app/api/admin/packs-both/watch/route.ts', 'src/app/api/me/capabilities/route.ts', 'src/lib/groups/pack-move-right.ts']);
});
