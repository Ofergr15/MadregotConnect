import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { CALLERS, flagsOnGroup, ME, OTHER, REACHES, type TestCaller } from './helpers/flags-on';
import { COACH_ID } from '@/lib/constants';
import { FEATURES, type EnablementRow, type FeatureKey } from '@/lib/features/flags';

/**
 * 23.12, group "staff-people": finished work is on by default, a row in feature_enablements stays the off switch.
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

const ON = flagsOnGroup('staff-people');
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

describe('flags on by default: staff-people', () => {
  it('these 11 are on', () => {
    expect([...KEYS].sort()).toEqual([
      'joiners_in_progress',
      'native_entry_queue_search',
      'native_joiners_in_progress',
      'native_mgmt_access',
      'native_mgmt_birthdays',
      'native_mgmt_entry_queue',
      'native_mgmt_groups',
      'native_mgmt_pack_moves',
      'native_mgmt_roles',
      'native_mgmt_scheduled',
      'native_roles_resend_push',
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
  { what: 'the entry queue', load: () => import('@/app/api/admin/entry-queue/route'), method: 'GET', query: '', body: null },
  { what: 'joiners in progress', load: () => import('@/app/api/admin/joiners/in-progress/route'), method: 'GET', query: '', body: null },
  { what: 'reminding a joiner', load: () => import('@/app/api/admin/joiners/remind/route'), method: 'POST', query: '', body: { key: 'x' } },
  { what: 'editing a group', load: () => import('@/app/api/groups/route'), method: 'PUT', query: '', body: { id: OTHER, name: 'x' } },
  { what: 'roles', load: () => import('@/app/api/admin/roles/route'), method: 'GET', query: '', body: null },
  { what: 'access', load: () => import('@/app/api/admin/access/route'), method: 'GET', query: '', body: null },
  { what: 'scheduled notifications', load: () => import('@/app/api/notifications/route'), method: 'GET', query: '', body: null },
  { what: 'birthdays', load: () => import('@/app/api/admin/birthdays/route'), method: 'GET', query: '', body: null },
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
