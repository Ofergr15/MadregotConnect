import { describe, expect, it, vi } from 'vitest';

const reads: Array<{ table: string; features?: string[]; id?: string }> = [];
let fail: string | null = null;
const rows = [
  { feature: 'strength_training', scope_type: 'club', scope_id: '00000000-0000-0000-0000-000000000000', enabled: true, set_by: null, set_at: '2026-12-31' },
  { feature: 'native_mgmt_finance', scope_type: 'athlete', scope_id: 'a1', enabled: true, set_by: null, set_at: '2026-12-31' },
];

function client() {
  return {
    from(table: string) {
      const read: { table: string; features?: string[]; id?: string } = { table };
      const answer = () => {
        reads.push(read);
        if (fail === table) return { data: null, error: { code: '500', message: 'down' } };
        if (table === 'feature_enablements') return { data: rows.filter((r) => read.features?.includes(r.feature)), error: null };
        return { data: { id: read.id, group_id: 'g1', role: 'runner', extra_roles: [], is_academy: false }, error: null };
      };
      const q = {
        select: () => q,
        eq: (col: string, v: string) => { if (col === 'feature') read.features = [v]; else read.id = v; return q; },
        in: (_: string, v: string[]) => { read.features = v; return q; },
        maybeSingle: async () => answer(),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok),
      };
      return q;
    },
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => client() }));

import { CLUB_SCOPE_ID } from '@/lib/features/flags';
import { athleteFacts, enablementRows, isFeatureEnabled } from '@/lib/features/server';

rows[0].scope_id = CLUB_SCOPE_ID;
const start = () => { reads.length = 0; fail = null; };
const of = (table: string) => reads.filter((r) => r.table === table);

describe('switches asked side by side', () => {
  it('are one read of the switches and one of the person, each with its own answer', async () => {
    start();
    const [a, b, c] = await Promise.all([
      isFeatureEnabled('strength_training', 'a1'), isFeatureEnabled('native_mgmt_finance', 'a1'), isFeatureEnabled('youth_u21', 'a1'),
    ]);
    expect([a, b, c]).toEqual([true, true, false]);
    expect(of('feature_enablements')).toHaveLength(1);
    expect(of('athletes')).toHaveLength(1);
  });

  it('two people are two reads, and never each other’s answer', async () => {
    start();
    const [a, b] = await Promise.all([isFeatureEnabled('native_mgmt_finance', 'a1'), isFeatureEnabled('native_mgmt_finance', 'a2')]);
    expect([a, b]).toEqual([true, false]);
    expect(of('athletes').map((r) => r.id).sort()).toEqual(['a1', 'a2']);
  });

  it('nothing is kept: asked again, it is read again', async () => {
    start();
    await isFeatureEnabled('strength_training', 'a1');
    await isFeatureEnabled('strength_training', 'a1');
    expect(of('feature_enablements')).toHaveLength(2);
    expect(of('athletes')).toHaveLength(2);
  });

  it('a read that failed is off for all of them', async () => {
    start();
    fail = 'feature_enablements';
    expect(await Promise.all([isFeatureEnabled('strength_training', 'a1'), isFeatureEnabled('native_mgmt_finance', 'a1')])).toEqual([false, false]);
    expect(await Promise.all([enablementRows('strength_training'), enablementRows('native_mgmt_finance')])).toEqual([[], []]);
  });

  it('everybody who asked about a person hears that the read failed', async () => {
    start();
    fail = 'athletes';
    const told = [vi.fn(), vi.fn()];
    expect(await Promise.all(told.map((t) => athleteFacts('a1', undefined, t)))).toEqual([null, null]);
    for (const t of told) expect(t).toHaveBeenCalledTimes(1);
  });
});
