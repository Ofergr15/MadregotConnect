// Staff bug 33: "מתאמנים" on the members screen, the stats and the summary card were three different counts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isAcademyTrainee } from '@/lib/academy/trainee-rule';

const A = (id: string, o: object = {}) => ({
  id, name: id, email: `${id}@example.test`, role: 'academy_user', group_id: null, is_academy: true, approved: true, status: 'active',
  created_at: '2026-01-01T00:00:00Z', academy_coach_id: null, extra_roles: null, ...o,
});
const roster = [A('in'), A('old-row', { approved: null }), A('waiting', { approved: false, status: 'invited' }), A('gone', { status: 'removed' }), A('runner', { is_academy: false })];
const runs = roster.map((a, i) => ({ id: `r${i}`, athlete_id: a.id, distance: 10_000, duration: 3000, start_time: '2025-01-01T06:00:00+00:00', activity_type: 'running' }));

function q(table: string) {
  let ids: string[] | null = null;
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'or', 'gte', 'lte', 'order', 'range', 'is', 'not', 'limit']) b[k] = () => b;
  b.in = (c: string, v: string[]) => { if (c === 'athlete_id') ids = v; return b; };
  b.maybeSingle = async () => ({ data: null, error: null });
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve(
    table === 'athletes' ? { data: roster, error: null }
      : table === 'athlete_activities' ? { data: runs.filter((r) => !ids || ids.includes(r.athlete_id)), error: null }
        : { data: [], count: 0, error: null }).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: q }) }));
const caller = { athleteId: 'boss', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true };
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/academy/report', async (orig) => ({ ...(await orig<object>()), computeAcademyWeekAdherence: async () => ({ athletes: [] }) }));

const get = async (p: string) => {
  const { GET } = await import(`@/app/api/academy/${p}/route`);
  return (await GET(new Request(`http://x/api/academy/${p}`))).json();
};
beforeEach(() => vi.clearAllMocks());

describe('one rule for who is an academy trainee', () => {
  it('in the academy, not waiting for approval, not removed from the club', () => {
    expect(roster.filter(isAcademyTrainee).map((a) => a.id)).toEqual(['in', 'old-row']);
  });
  it('members, stats and summary count the same people and the same kilometres', async () => {
    const [members, stats, summary] = [await get('members'), await get('stats'), await get('summary')];
    expect(summary.trainees).toBe(2);
    expect(stats.team).toMatchObject({ athletes: 2, totalKm: 20, totalRuns: 2 });
    expect(stats.athletes.map((a: { athleteId: string }) => a.athleteId).sort()).toEqual(['in', 'old-row']);
    expect(members.team).toMatchObject({ members: 2, approved: 2, totalKm: 20, totalRuns: 2 });
    expect(members.groups.reduce((n: number, g: { members: number }) => n + g.members, 0)).toBe(2);
  });
  it('the application waiting for approval stays in the list, marked, and is counted only as pending', async () => {
    const m = await get('members');
    expect(m.members.map((a: { athleteId: string; approved: boolean }) => [a.athleteId, a.approved]).sort()).toEqual([['in', true], ['old-row', true], ['waiting', false]]);
    expect(m.pending.registrations).toBe(1);
  });
});
