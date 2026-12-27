// Row 104: one rule for "how many in the pack" (switch `pack_count_one_rule`). Synthetic people.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'a', isStaff: false } }) }));

const { countByPack, countedMembers } = await import('@/lib/packs/counted');
const { readPackMembers } = await import('@/lib/club/pack-week');
const { buildOverview } = await import('@/lib/coach/packs-overview');
const { GET: mine } = await import('@/app/api/packs/mine/route');

const person = (id: string, group_id: string | null, o: Record<string, unknown> = {}) => db.tables.athletes.push({
  id, name: id, avatar_url: null, last_seen_at: null, created_at: '2026-01-01', coach_id: COACH_ID, group_id, status: 'active', approved: true, role: 'athlete', is_test_account: false, ...o,
});
const on = () => db.tables.feature_enablements.push({ feature: 'pack_count_one_rule', scope_type: 'club', scope_id: '*', enabled: true });

beforeEach(() => {
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'avatar_url', 'last_seen_at', 'created_at', 'coach_id', 'group_id', 'status', 'approved', 'role', 'is_test_account'],
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'], pack_leaders: ['pack_id', 'athlete_id'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
  } });
  db.tables.groups.push({ id: 'g1', name: 'SUB 2:30', coach_id: COACH_ID, pace_profile: null, created_at: '2026-01-01' });
  person('a', 'g1'); person('boss', 'g1', { role: 'admin' }); person('left', 'g1', { status: 'removed' });
  person('waits', 'g1', { approved: false }); person('qa', 'g1', { is_test_account: true }); person('none', null);
  person('demo', 'g-demo', { is_test_account: true });
});

const myCount = async () => (await (await mine(new Request('http://x/api/packs/mine'))).json()).packs[0].memberCount;

describe('how many in the pack', () => {
  it('off: every screen counts as it did', async () => {
    expect(await countedMembers(db.client)).toBeNull();
    expect(await myCount()).toBe(4);
    expect((await readPackMembers(db.client as never, 'g1')).map((m) => m.id)).toEqual(['a', 'boss', 'qa']);
  });

  it('on: active and approved, an admin too; a test account only where there is nobody else', async () => {
    on();
    const counts = countByPack((await countedMembers(db.client))!);
    expect(Object.fromEntries(counts)).toEqual({ g1: 2, 'g-demo': 1 });
    expect(await myCount()).toBe(2);
    expect(await readPackMembers(db.client as never, 'g1')).toHaveLength(2);
  });

  it('not read is an error, never a smaller pack', async () => {
    on();
    delete (db.tables as Record<string, unknown>).athletes;
    await expect(countedMembers(db.client)).rejects.toBeTruthy();
  });

  it('a send still says how many it goes to', () => {
    const o = buildOverview({ weekStart: '2026-12-20', plan: null, groups: [{ id: 'g1', name: 'SUB 2:30' }], memberCounts: new Map([['g1', 2]]), sendCounts: new Map([['g1', 4]]) });
    expect(o.packs[0]).toMatchObject({ memberCount: 2, push: { athleteCount: 4 } });
  });
});
