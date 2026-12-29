import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The pack's evening map with its switches off: no table is asked for, nothing is made, and the route has no such page. */
let asked: string[] = [];
let on: string[] = [];
const client = { from: (table: string) => { asked.push(table); throw new Error(`asked for ${table}`); } } as never;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner' } }) }));
vi.mock('@/lib/features/server', () => ({
  readClubEnablementRows: async (keys: string[]) => ({ rows: keys.filter((k) => on.includes(k)).map((feature) => ({ feature, scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled: true })), failed: false }),
}));
const { CLUB_SCOPE_ID, FEATURES } = await import('@/lib/features/flags');
const { GET } = await import('@/app/api/packs/[id]/evening-map/route');
const { makeEveningMaps } = await import('@/lib/evening-map/server');
const { clearHiddenAreas } = await import('@/lib/privacy/hidden-areas');

const PACK = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { asked = []; on = []; clearHiddenAreas(); vi.stubEnv('ROUTE_AREA_KEY', 'k'.repeat(40)); });

describe('the evening map is off', () => {
  it('by default, both switches', () => {
    expect([FEATURES.native_pack_evening_map.defaultEnabled, FEATURES.route_area_cut.defaultEnabled]).toEqual([false, false]);
  });
  for (const only of [[], ['native_pack_evening_map'], ['route_area_cut']]) {
    it(`with ${only.length ? `only ${only[0]} on` : 'neither on'}: the tick and the route ask for no table`, async () => {
      on = only;
      expect(await makeEveningMaps(client, new Date('2026-12-29T19:40:00Z'))).toEqual({ made: 0, failed: 0 });
      const res = await GET(new Request(`https://x.app/api/packs/${PACK}/evening-map`), { params: Promise.resolve({ id: PACK }) });
      expect([res.status, (await res.json()).code]).toEqual([404, 'feature_off']);
      expect(asked).toEqual([]);
    });
  }
});
