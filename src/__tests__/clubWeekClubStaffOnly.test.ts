// Who may write the club's week (`club_week_club_staff_only`, club switch, off by default). The describe that begins with "off"
// asks only what the server answered before the switch, so it passes on the code from before it too. Real routes, in-memory DB,
// a watch that is not there. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ user: null as Record<string, unknown> | null, on: false, fails: false, asked: 0, pushed: [] as string[] }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/week-setup/server', async (orig) => ({ ...(await orig<object>()), logWeek: async () => {}, tellWeekAdmins: async () => {} }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (a: { athlete: { id: string } }) => { h.pushed.push(a.athlete.id); return { athleteId: a.athlete.id, athleteName: '', status: 'success' }; },
}));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: h.user }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied: null, caller: h.user }), resolveVerifiedCaller: async () => ({ denied: null, caller: h.user }),
}));
vi.mock('@/lib/features/server', async (orig) => {
  const real = await orig<typeof import('@/lib/features/server')>();
  return {
    ...real,
    isFeatureEnabled: async (key: string) => key === 'ai_week_suggest',
    readClubEnablementRows: async (keys: string[]) => {
      if (!keys.includes('club_week_club_staff_only')) return { rows: [], failed: false };
      h.asked += 1;
      if (h.fails) throw new Error('no answer');
      return { rows: h.on ? [{ feature: 'club_week_club_staff_only', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: false };
    },
  };
});

const plans = await import('@/app/api/plans/route');
const { POST: send } = await import('@/app/api/garmin/push-workouts/route');
const { POST: boards } = await import('@/app/api/plans/[planId]/clipboards/route');
const { gate } = await import('@/lib/plan-builder/route-helpers');
const { suggestGate } = await import('@/lib/coach/week-suggestion-server');

const [MINE, THEIRS, RUNNER, AC, OTHER, CLUB, MANAGER] = Array.from({ length: 7 }, () => uid());
const WEEK = '2026-10-11';
const user = (athleteId: string, roles: string[], isSuperUser = false) => ({ athleteId, role: roles[0], roles, isStaff: true, isSuperUser, email: athleteId });
const ACADEMY_ONLY: Array<[string, () => object]> = [['an academy coach', () => user(AC, ['academy_coach'])], ['an academy manager', () => user(MANAGER, ['academy_manager'])]];
const CLUB_STAFF: Array<[string, () => object]> = [
  ['a club coach', () => user(CLUB, ['coach'])], ['an admin', () => user(CLUB, ['admin'])], ['the super user', () => user(CLUB, ['academy_manager'], true)],
  ['somebody in both', () => user(AC, ['academy_coach', 'coach'])],
];
let ids: Record<'club' | 'mine' | 'theirs' | 'runner', string>;

beforeEach(() => {
  Object.assign(h, { on: false, fails: false, asked: 0, pushed: [] });
  for (const m of ['error', 'warn', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'coach_id', 'name', 'email', 'garmin_auth', 'is_academy', 'status', 'group_id', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'original_input', 'parsed_workouts', 'status', 'created_at'],
      groups: ['id', 'pace_profile', 'coach_id', 'created_at'],
    },
    defaults: { weekly_plans: () => ({ id: uid(), athlete_id: null }) },
  });
  const a = (o: Record<string, unknown>) => ({ coach_id: COACH_ID, email: null, garmin_auth: { t: 1 }, is_academy: false, status: 'active', group_id: null, academy_coach_id: null, academy_band_id: null, academy_pace_offset_sec: null, ...o });
  db.tables.athletes.push(
    a({ id: MINE, name: 'A', is_academy: true, academy_coach_id: AC }), a({ id: THEIRS, name: 'B', is_academy: true, academy_coach_id: OTHER }),
    a({ id: RUNNER, name: 'R', group_id: 'g1' }), ...[AC, OTHER, CLUB, MANAGER].map((id) => a({ id, name: 'S' })),
  );
  db.tables.academy_trainee_coaches.push({ athlete_id: MINE, coach_id: AC, since: '2026-10-01' }, { athlete_id: THEIRS, coach_id: OTHER, since: '2026-10-01' });
  db.tables.groups.push({ id: 'g1', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  ids = { club: uid(), mine: uid(), theirs: uid(), runner: uid() };
  for (const [k, athlete_id] of [['club', null], ['mine', MINE], ['theirs', THEIRS], ['runner', RUNNER]] as const) {
    db.tables.weekly_plans.push({ id: ids[k], coach_id: COACH_ID, athlete_id, week_start_date: WEEK, parsed_workouts: { workouts: [] }, status: 'pushed', created_at: '2026-10-01' });
  }
});

const req = (method: string, body?: object, url = 'http://x/api') => new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }) as never;
const answer = async (r: Response) => ({ status: r.status, ...((await r.json().catch(() => ({}))) as { code?: string; error?: string }) });
const save = async (o: object) => answer(await plans.POST(req('POST', { coach_id: COACH_ID, week_start_date: WEEK, parsed_workouts: { workouts: [] }, status: 'pushed', ...o })));
const put = async (plan_id: string, status = 'draft') => answer(await plans.PUT(req('PUT', { plan_id, status })));
const del = async (plan_id: string) => answer(await plans.DELETE(req('DELETE', { plan_id })));
const push = async (planId: string, who: string) => answer(await send(req('POST', { weekStartDate: WEEK, workouts: [{ dayOfWeek: 2, name: 'x', steps: [] }], planId, athleteIds: [who] })));
const board = async (planId: string) => answer(await boards(req('POST', { action: 'publish' }), { params: Promise.resolve({ planId }) }));
const builder = async (method: string, athleteId?: string) => { const { denied } = await gate(req(method, undefined, `http://x/api${athleteId ? `?athleteId=${athleteId}` : ''}`)); return denied ? answer(denied) : null; };
const suggest = async (write: boolean) => { const g = await suggestGate(req('GET'), { write }); return g.denied ? answer(g.denied) : null; };
const week = (id: string) => db.tables.weekly_plans.find((r) => r.id === id);

/** What an academy-only account gets for the club's week and a club runner's, when nobody is refused. */
async function writesTheClub() {
  expect((await save({})).status).toBeLessThan(300);
  expect((await save({ athlete_id: RUNNER })).status).toBeLessThan(300);
  expect((await push(ids.club, RUNNER)).status).toBe(200);
  expect((await push(ids.runner, RUNNER)).status).toBe(200);
  expect(h.pushed).toEqual([RUNNER, RUNNER]);
  expect((await board(ids.club)).code).not.toBe('club_plan_role');
  for (const m of ['GET', 'PUT', 'POST', 'DELETE']) expect(await builder(m)).toBeNull();
  expect([await suggest(false), await suggest(true)]).toEqual([null, null]);
  expect([(await put(ids.club)).status, (await put(ids.runner)).status]).toEqual([200, 200]);
  expect([(await del(ids.club)).status, (await del(ids.runner)).status]).toEqual([200, 200]);
}
/** Trainees: the coach's own and nobody else's, whatever the switch says. */
async function traineesAsAlways() {
  h.user = user(AC, ['academy_coach']);
  expect((await save({ athlete_id: MINE })).status).toBeLessThan(300);
  expect((await save({ parsed_workouts: undefined, trainees: [{ athlete_id: MINE, parsed_workouts: { workouts: [] } }] })).status).toBeLessThan(300);
  expect((await push(ids.mine, MINE)).status).toBe(200);
  expect(await builder('PUT', MINE)).toBeNull();
  for (const r of [await save({ athlete_id: THEIRS }), await put(ids.theirs), await del(ids.theirs), await push(ids.theirs, THEIRS), await builder('PUT', THEIRS)]) {
    expect(r).toMatchObject({ status: 403, error: 'Not your trainee' });
    expect(r?.code).toBeUndefined();
  }
  expect([(await put(ids.mine)).status, (await del(ids.mine)).status]).toEqual([200, 200]);
  h.user = user(MANAGER, ['academy_manager']);
  expect((await save({ athlete_id: THEIRS })).status).toBeLessThan(300);
  expect([(await push(ids.theirs, THEIRS)).status, (await put(ids.theirs)).status, (await del(ids.theirs)).status]).toEqual([200, 200, 200]);
}

describe('off: as before the switch', () => {
  it.each([...ACADEMY_ONLY, ...CLUB_STAFF])('%s writes the club\'s week and a club runner\'s', async (_n, who) => { h.user = who() as never; await writesTheClub(); });
  it('trainees\' weeks', traineesAsAlways);
});

describe('the switch is not read', () => {
  it.each(ACADEMY_ONLY)('%s: as when it is off', async (_n, who) => { h.on = true; h.fails = true; h.user = who() as never; await writesTheClub(); expect(h.asked).toBeGreaterThan(0); });
});

describe('on', () => {
  beforeEach(() => { h.on = true; });

  it.each(ACADEMY_ONLY)('%s: refused in every way to write either, in Hebrew, and nothing changes', async (_n, who) => {
    h.user = who() as never;
    const before = JSON.stringify(db.tables);
    const both = [await save({}), await save({ athlete_id: RUNNER }), await put(ids.club), await put(ids.club, 'pushed'), await put(ids.runner), await del(ids.club), await del(ids.runner),
      await push(ids.club, RUNNER), await push(ids.runner, RUNNER), await board(ids.club), await board(ids.runner), await suggest(true), await builder('PUT'), await builder('POST'), await builder('DELETE'),
      await save({ parsed_workouts: undefined, trainees: [{ athlete_id: RUNNER, parsed_workouts: { workouts: [] } }] })];
    for (const r of both) {
      expect(r).toMatchObject({ status: 403, code: 'club_plan_role' });
      expect(r!.error).toMatch(/^[\u0590-\u05FF ,.]+$/);
    }
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(h.pushed).toEqual([]);
  });
  it.each(ACADEMY_ONLY)('%s still reads it', async (_n, who) => { h.user = who() as never; expect([await builder('GET'), await suggest(false)]).toEqual([null, null]); });
  it('a trainee beside a club runner in one save: nobody\'s week is written', async () => {
    h.user = user(AC, ['academy_coach']);
    const before = JSON.stringify(db.tables);
    const w = { parsed_workouts: { workouts: [] } };
    expect(await save({ parsed_workouts: undefined, trainees: [{ athlete_id: MINE, ...w }, { athlete_id: RUNNER, ...w }] })).toMatchObject({ status: 403, code: 'club_plan_role' });
    expect(JSON.stringify(db.tables)).toBe(before);
  });
  it.each(CLUB_STAFF)('%s: as before, and the switch is not even read', async (_n, who) => { h.user = who() as never; await writesTheClub(); expect(h.asked).toBe(0); });
  it('trainees\' weeks: as before', traineesAsAlways);
  it.each([
    ['', ['PUT']], ['begin', ['POST']], ['copy-last', ['POST']], ['draft', ['DELETE']], ['lock', ['POST', 'DELETE']], ['publish', ['POST']], ['push', ['POST']], ['release-request', ['POST']], ['unpublish', ['POST']],
  ] as Array<[string, string[]]>)('plan-builder/weeks/:week/%s asks it', async (door, methods) => {
    h.user = user(AC, ['academy_coach']);
    const route = (door ? await import(`../app/api/plan-builder/weeks/[week]/${door}/route.ts`) : await import('@/app/api/plan-builder/weeks/[week]/route')) as Record<string, (r: never, c: object) => Promise<Response>>;
    for (const m of methods) expect(await answer(await route[m](req(m, {}), { params: Promise.resolve({ week: WEEK }) }))).toMatchObject({ status: 403, code: 'club_plan_role' });
  });
});
