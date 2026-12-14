// /api/groups/standings read thirteen days of the WHOLE club's RSVPs (no athlete filter)
// with a plain select — PostgREST stops at 1000 rows without a word, so once other
// coaches' and the academy's rows passed that, a squad's attendance dropped arbitrarily.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CAP = 1000;
const tables: Record<string, Array<Record<string, unknown>>> = {};
function q(table: string) {
  let range: [number, number] | null = null;
  let inIds: string[] | null = null;
  const b: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'gte', 'order']) b[k] = () => b;
  b.in = (_k: string, v: string[]) => { inIds = v; return b; };
  b.range = (f: number, t: number) => { range = [f, t]; return b; };
  b.then = (res: (v: unknown) => void) => {
    const rows = (tables[table] || []).filter((r) => !inIds || inIds.includes(String(r.athlete_id)))
      .sort((x, y) => String(x.id).localeCompare(String(y.id)));
    const [f, t] = range ?? [0, Infinity];
    return res({ data: rows.slice(f, Math.min(t + 1, f + CAP)), error: null });
  };
  return b;
}
// These fixtures' athlete rows ignore the `approved = false` filter; nobody here is pending.
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/pending-athletes')>()),
  pendingAthleteIds: async () => new Set<string>(),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => q(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireMember: async () => null }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testAccountIds: async () => new Set() }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-26T10:00:00Z')); // Thursday; activity week from Mon 11-23
  tables.athletes = [{ id: 'm1', group_id: 'g1', groups: { name: 'A' } }, { id: 'm2', group_id: 'g1', groups: { name: 'A' } }];
  tables.athlete_activities = [];
  // 1,500 RSVPs of people outside the squads, sorted first; the squad's two last.
  tables.workout_attendance = Array.from({ length: 1500 }, (_, i) => ({
    id: `a${String(i).padStart(5, '0')}`, athlete_id: `outsider-${i}`, attending: true, week_start_date: '2026-11-22', day_of_week: 2,
  }));
  tables.workout_attendance.push(
    { id: 'z1', athlete_id: 'm1', attending: true, week_start_date: '2026-11-22', day_of_week: 2 }, // Tue 11-24
    { id: 'z2', athlete_id: 'm2', attending: true, week_start_date: '2026-11-22', day_of_week: 2 },
  );
});
afterEach(() => { vi.useRealTimers(); });

describe('squad standings attendance', () => {
  it("counts the squad's RSVPs however many other rows the club has", async () => {
    const { GET } = await import('@/app/api/groups/standings/route');
    const body = await (await GET(new Request('http://x/api/groups/standings'))).json();
    expect(body.squads).toHaveLength(1);
    expect(body.squads[0].attendancePerMember).toBe(1);
  });
});
