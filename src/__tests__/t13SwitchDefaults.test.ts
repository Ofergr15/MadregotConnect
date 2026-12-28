import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { DEFAULT_AUDIENCE, FEATURES, defaultReaches, type EnablementRow, type FeatureKey } from '@/lib/features/flags';

/**
 * T-13: the switches for the approved management and academy screens are ON by default. This pins WHO that reaches:
 *  - GET /api/features/me with no rows: a runner, a pack leader and staff outside the screen's audience hear "off",
 *    exactly as before the defaults moved; a row still wins either way;
 *  - the four coach routes, on their default, with the real session gate and the real scope: a runner and a pack leader
 *    are refused, an academy coach gets their own trainees and never another coach's, a club coach no health data.
 */

const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'extra_roles', 'availability', 'availability_set_by', 'availability_since', 'approved_at', 'garmin_auth', 'academy_coach_id'],
  groups: ['id', 'name'],
  pack_leaders: ['pack_id', 'athlete_id'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source', 'laps'],
  activity_plan_matches: ['athlete_id', 'weekly_plan_id', 'workout_key', 'activity_id'],
  workout_deliveries: ['id', 'athlete_id', 'workout_date', 'status'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr'],
  feed_items: ['activity_id', 'payload'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/feed/plan-verdicts', () => ({ loadFeedPlanVerdicts: async () => new Map() }));

interface User {
  email: string; isSuperUser: boolean; canApprove: boolean; isStaff: boolean; athleteId: string; role: string; roles: string[]; isCoreRunner: boolean;
}
let user: User;
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));

const id = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
const RUNNER = id(1);
const LEADER = id(2);
const COACH = id(3);
const AC1 = id(4);
const AC2 = id(5);
const ADMIN = id(6);
const TRAINEE1 = id(7);
const TRAINEE2 = id(8);

const as = (athleteId: string, role: string, over: Partial<User> = {}): User => ({
  email: `${role}@example.test`, isSuperUser: false, canApprove: false, isStaff: ['admin', 'coach', 'academy_coach'].includes(role),
  athleteId, role, roles: [role], isCoreRunner: false, ...over,
});
const runner = () => as(RUNNER, 'runner');
const leader = () => as(LEADER, 'runner');
const clubCoach = () => as(COACH, 'coach');
const academyCoach = () => as(AC1, 'academy_coach');
const admin = () => as(ADMIN, 'admin');

const athlete = (aid: string, role: string, over: Record<string, unknown> = {}) => ({
  id: aid, coach_id: COACH_ID, name: `N${aid.slice(-1)}`, avatar_url: null, group_id: 'g1', is_academy: false, created_at: '2026-01-01T00:00:00Z',
  status: 'active', approved: true, role, extra_roles: [], availability: 'active', availability_set_by: null, garmin_auth: null, academy_coach_id: null, ...over,
});

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' });
  mem.tables.pack_leaders.push({ pack_id: 'g1', athlete_id: LEADER });
  mem.tables.athletes.push(
    athlete(RUNNER, 'runner'), athlete(LEADER, 'runner'), athlete(COACH, 'coach'), athlete(AC1, 'academy_coach'), athlete(AC2, 'academy_coach'),
    athlete(ADMIN, 'admin'),
    athlete(TRAINEE1, 'runner', { is_academy: true, academy_coach_id: AC1 }),
    athlete(TRAINEE2, 'runner', { is_academy: true, academy_coach_id: AC2 }),
  );
});

const ON: FeatureKey[] = [
  'coach_compliance_grid', 'coach_workouts_table', 'coach_alerts', 'coach_week_km', 'native_mgmt_v4_parity', 'academy_monitoring_v1',
  'native_mgmt_registrations', 'native_mgmt_onboarding_funnel', 'native_mgmt_numbers', 'native_mgmt_control_room',
];
const STAFF = ON.slice(0, 5);
/** Reported effort and pain: academy staff and admins (per role on its routes: academyMonitoringRoles.test.ts). */
const ACADEMY = ON.slice(0, 6);
const row = (feature: FeatureKey, scope_type: EnablementRow['scope_type'], scope_id: string, enabled: boolean) => {
  mem.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled, set_by: null, set_at: null });
};
async function onFor(u: User): Promise<FeatureKey[]> {
  user = u;
  const { GET } = await import('@/app/api/features/me/route');
  const body = (await (await GET(new Request('https://x.test/api/features/me'))).json()) as { features: Record<string, boolean> };
  return ON.filter((k) => body.features[k]);
}

describe('T-13 defaults', () => {
  it('the ten approved switches are on, and each has an audience', () => {
    for (const k of ON) expect(FEATURES[k].defaultEnabled, k).toBe(true);
    // And the one of item 168 (its own right: packManageRight.test.ts): a runner's app is not told that it is on.
    expect(Object.keys(DEFAULT_AUDIENCE).sort()).toEqual([...ON, 'academy_manages_club_packs'].sort());
    expect(defaultReaches('academy_manages_club_packs', { isStaff: false, isSuperUser: false, role: 'runner' })).toBe(false);
  });

  it('money, the pain pages and the people page stay off', () => {
    const off: FeatureKey[] = ['native_mgmt_finance', 'mgmt_money_admin_without_flag', 'native_mgmt_pain', 'native_mgmt_pain_list', 'native_mgmt_people'];
    for (const k of off) expect(FEATURES[k].defaultEnabled, k).toBe(false);
  });

  it('a key with no audience is untouched', () => {
    expect(defaultReaches('garmin_reauth_banner', { isStaff: false, isSuperUser: false, role: 'runner' })).toBe(true);
  });
});

describe('GET /api/features/me: who a default reaches', () => {
  it('a runner and a pack leader hear "off" on all ten', async () => {
    expect(await onFor(runner())).toEqual([]);
    expect(await onFor(leader())).toEqual([]);
  });
  it('a club coach: the staff ones; an academy coach and the academy manager: also the reported effort and pain', async () => {
    expect(await onFor(clubCoach())).toEqual(STAFF);
    expect(await onFor(academyCoach())).toEqual(ACADEMY);
    expect(await onFor(as(AC1, 'runner', { isStaff: true, roles: ['runner', 'academy_manager'] }))).toEqual(ACADEMY);
  });
  it('an approver also gets הרשמות and הדרך פנימה; an admin also מספרים and מערכת; the owner all', async () => {
    expect(await onFor(as(COACH, 'coach', { canApprove: true }))).toEqual([...STAFF, 'native_mgmt_registrations', 'native_mgmt_onboarding_funnel']);
    expect(await onFor(admin())).toEqual([...ACADEMY, 'native_mgmt_numbers', 'native_mgmt_control_room']);
    expect(await onFor(as(COACH, 'coach', { roles: ['coach', 'admin'], canApprove: true }))).toEqual(ON);
    expect(await onFor(as(ADMIN, 'admin', { isSuperUser: true }))).toEqual(ON);
  });
  it('a row beats the default: a club OFF row keeps it off for staff, a personal ON row stays on as today', async () => {
    row('native_mgmt_numbers', 'club', '*', false);
    row('coach_alerts', 'role', 'admin', false);
    row('native_mgmt_registrations', 'athlete', RUNNER, true);
    expect(await onFor(as(ADMIN, 'admin', { isSuperUser: true }))).toEqual(ON.filter((k) => k !== 'native_mgmt_numbers' && k !== 'coach_alerts'));
    expect(await onFor(runner())).toEqual(['native_mgmt_registrations']);
  });
});

describe('the four coach routes on their default', () => {
  const routes = {
    'compliance-grid': () => import('@/app/api/coach/compliance-grid/route'),
    workouts: () => import('@/app/api/coach/workouts/route'),
    alerts: () => import('@/app/api/coach/alerts/route'),
    'week-km': () => import('@/app/api/coach/week-km/route'),
  };
  const names = Object.keys(routes) as Array<keyof typeof routes>;
  const get = async (name: keyof typeof routes, u: User) => {
    user = u;
    const { GET } = await routes[name]();
    return GET(new Request(`https://x.test/api/coach/${name}`));
  };
  const seedRuns = () => {
    const at = new Date().toISOString();
    for (const [i, a] of [RUNNER, TRAINEE1, TRAINEE2].entries()) {
      mem.tables.athlete_activities.push({ id: `run${i}`, athlete_id: a, start_time: at, distance: 10000, duration: 3000, moving_duration: 2900, average_pace: 290, average_hr: 150, activity_type: 'running', source: 'garmin', laps: null });
    }
  };

  it.each(names)('%s: a runner and a pack leader get 403', async (name) => {
    expect((await get(name, runner())).status).toBe(403);
    expect((await get(name, leader())).status).toBe(403);
  });

  it.each(names)('%s: an academy coach gets their own trainee, never another coach\'s or a club runner', async (name) => {
    if (name !== 'alerts') seedRuns(); // alerts: nobody ran, so everyone in scope is listed
    const r = await get(name, academyCoach());
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain(TRAINEE1);
    for (const other of [TRAINEE2, RUNNER, LEADER, COACH]) expect(text).not.toContain(other);
  });

  it('alerts: no role is sent sleep or resting HR, not even a count, and none is read; the other alerts stay', async () => {
    // A bad night after 20 ordinary ones, for a club runner and both trainees: it would alert if it were read.
    const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    for (const a of [RUNNER, TRAINEE1, TRAINEE2]) {
      for (let i = 0; i <= 21; i++) mem.tables.athlete_wellness.push({ athlete_id: a, date: day(i), sleep_seconds: i < 2 ? 3 * 3600 : 7 * 3600, resting_hr: i < 2 ? 75 : 50 });
    }
    const manager = as(AC1, 'runner', { isStaff: true, roles: ['runner', 'academy_manager'] });
    for (const u of [admin(), as(ADMIN, 'admin', { isSuperUser: true }), manager, academyCoach(), clubCoach()]) {
      const r = await get('alerts', u);
      expect(r.status).toBe(200);
      const text = await r.text();
      for (const word of ['sleep', 'rhr', 'bpm']) expect(text.toLowerCase(), u.roles.join()).not.toContain(word);
      const body = JSON.parse(text) as { health: string; counts: Record<string, number> };
      expect(body.health).toBe('none');
      expect(Object.keys(body.counts).sort()).toEqual(['noRun', 'notOnWatch']);
      expect(body.counts.noRun).toBeGreaterThan(0);
    }
    expect(mem.log.some((q) => q.table === 'athlete_wellness')).toBe(false);
  });

  it.each(names)('%s: a club OFF row closes it again (404)', async (name) => {
    const key = ({ 'compliance-grid': 'coach_compliance_grid', workouts: 'coach_workouts_table', alerts: 'coach_alerts', 'week-km': 'coach_week_km' } as const)[name];
    row(key, 'club', '*', false);
    expect((await get(name, clubCoach())).status).toBe(404);
  });

  it('nothing is written, and nobody is notified, by any of the four', async () => {
    seedRuns();
    for (const n of names) await get(n, admin());
    expect(mem.log.filter((q) => q.op !== 'select')).toEqual([]);
  });
});
