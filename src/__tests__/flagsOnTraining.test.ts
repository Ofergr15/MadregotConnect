import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { CALLERS, flagsOnGroup, ME, OTHER, REACHES, type TestCaller } from './helpers/flags-on';
import { COACH_ID } from '@/lib/constants';
import { FEATURES, type EnablementRow, type FeatureKey } from '@/lib/features/flags';

/**
 * 23.12, group "training": finished work is on by default, a row in feature_enablements stays the off switch.
 * Pins which flags those are, who GET /api/features/me tells "on" with no rows, that a row still wins, and that
 * the routes behind these screens still refuse them for a plain runner, a viewer and a U21 account.
 */
const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'group_id', 'is_academy', 'is_youth', 'status', 'approved', 'role', 'extra_roles', 'academy_coach_id'],
  groups: ['id', 'name', 'coach_id'],
  app_settings: ['key', 'value', 'updated_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let mem = createMemoryDb({ schema: SCHEMA });
let user: TestCaller = CALLERS.runner;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));

const ON = flagsOnGroup('training');
const KEYS = Object.keys(ON) as FeatureKey[];

beforeEach(() => {
  mem = createMemoryDb({ schema: SCHEMA });
  mem.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'N', group_id: null, is_academy: false, is_youth: false, status: 'active', approved: true, role: 'runner', extra_roles: [], academy_coach_id: null });
});

const row = (feature: string, scope_type: EnablementRow['scope_type'], scope_id: string, enabled: boolean) => {
  mem.tables.feature_enablements.push({ feature, scope_type, scope_id, enabled, set_by: null, set_at: null });
};
async function onFor(who: string): Promise<string[]> {
  user = CALLERS[who];
  const { GET } = await import('@/app/api/features/me/route');
  const body = (await (await GET(new Request('https://x.test/api/features/me'))).json()) as { features: Record<string, boolean> };
  return KEYS.filter((k) => body.features[k]);
}

describe('flags on by default: training', () => {
  it('these 14 are on', () => {
    expect([...KEYS].sort()).toEqual([
      'club_numbers_activity_week',
      'club_stats_monthly',
      'native_attendance_day',
      'native_mgmt_attendance',
      'native_mgmt_coach_insights',
      'native_mgmt_day_session',
      'native_mgmt_plan_history',
      'native_mgmt_team_volume',
      'native_mgmt_training',
      'native_practice',
      'native_run_share',
      'native_share_v2',
      'native_week_rings_own_feed',
      'personal_race_workout',
    ]);
    for (const k of KEYS) expect(FEATURES[k].defaultEnabled, k).toBe(true);
  });

  it.each(Object.keys(CALLERS))('with no rows, %s hears "on" only for what is theirs', async (who) => {
    expect(await onFor(who)).toEqual(KEYS.filter((k) => REACHES[ON[k]].includes(who)));
  });

  it('an off row for the club, or for one person, still switches each one off', async () => {
    for (const k of KEYS) row(k, 'club', '*', false);
    expect(await onFor('owner')).toEqual([]);
    mem.tables.feature_enablements.length = 0;
    for (const k of KEYS) row(k, 'athlete', ME, false);
    expect(await onFor('owner')).toEqual([]);
  });
});

const REFUSED: Array<{ what: string; load: () => Promise<object>; method: string; query: string; body: unknown }> = [
  { what: "the day's workout form", load: () => import('@/app/api/day-session/route'), method: 'GET', query: '?date=2026-12-23', body: null },
  { what: 'real attendance', load: () => import('@/app/api/attendance/real/route'), method: 'GET', query: '', body: null },
  { what: 'attendance check-ins', load: () => import('@/app/api/attendance/checkins/route'), method: 'GET', query: '?date=2026-12-23', body: null },
  { what: 'marking attendance', load: () => import('@/app/api/attendance/presence/route'), method: 'PUT', query: '', body: {} },
  { what: 'km per runner', load: () => import('@/app/api/coach/volume/route'), method: 'GET', query: '?weeks=4', body: null },
  { what: 'past plans', load: () => import('@/app/api/plans/history/route'), method: 'GET', query: '', body: null },
  { what: 'club numbers', load: () => import('@/app/api/admin/club-numbers/route'), method: 'GET', query: '?window=3m', body: null },
  { what: 'a personal workout to a watch', load: () => import('@/app/api/staff/personal-workout/route'), method: 'POST', query: '', body: { athleteId: OTHER, date: '2026-12-23', workout: { name: 'x', steps: [{ durationType: 'open' }] } } },
];
describe('the server still refuses', () => {
  for (const r of REFUSED) {
    it.each(['runner', 'viewer', 'u21'])(`${r.what}: %s`, async (who) => {
      user = CALLERS[who];
      const mod = (await r.load()) as Record<string, (req: unknown, ctx: unknown) => Promise<Response>>;
      const { NextRequest } = await import('next/server');
      const req = new NextRequest(`https://x.test/api/x${r.query}`, {
        method: r.method, ...(r.body ? { body: JSON.stringify(r.body), headers: { 'content-type': 'application/json' } } : {}),
      });
      const res = await mod[r.method](req, { params: Promise.resolve({ id: 'x' }) });
      expect(res.status).toBe(403);
    });
  }
});
