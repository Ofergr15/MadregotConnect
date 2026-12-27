import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The public landing page's podium: times only, and only for runners who may stand on it.
 * Youth, test accounts, pace-hiders, board opt-outs and results with no account are left out;
 * a failed read shows no podium at all.
 */
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failTable: null as string | null }));

function fakeDb() {
  return {
    from(table: string) {
      let rows = [...(h.tables[table] || [])];
      const has = (r: Row, k: string) => Object.prototype.hasOwnProperty.call(r, k);
      const b: Record<string, unknown> = {};
      const fail = () => h.failTable === table;
      b.select = () => b;
      b.order = () => b;
      b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => !has(r, k) || r[k] === v); return b; };
      b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
      b.gte = () => b;
      b.range = (a: number, z: number) => { rows = rows.slice(a, z + 1); return b; };
      b.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(fail() ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: rows, error: null }).then(res);
      return b;
    },
  };
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => fakeDb() }));

const COACH = '30f056a7-c651-490e-8356-615ea9eff097';
const A = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const athlete = (id: string, extra: Row = {}): Row => ({ id, coach_id: COACH, approved: true, is_youth: false, is_test_account: false, default_hidden_fields: [], leaderboard_opt_out: false, ...extra });
const result = (id: string | null, sec: number, name = `Runner ${sec}`): Row => ({ athlete_id: id, athlete_name: name, time_seconds: sec, test_name: '2000m', status: 'approved', recorded_on: '2026-11-01', coach_id: COACH });

async function stats() {
  vi.resetModules();
  const { GET } = await import('@/app/api/public/stats/route');
  return (await GET()).json() as Promise<{ topResults: Array<{ name: string; timeSeconds: number }> }>;
}

beforeEach(() => {
  h.failTable = null;
  h.tables = {
    athletes: [
      athlete(A(1)), athlete(A(2)), athlete(A(3)), athlete(A(4)),
      athlete(A(5), { is_youth: true }), athlete(A(6), { is_test_account: true }),
      athlete(A(7), { default_hidden_fields: ['pace'] }), athlete(A(8), { leaderboard_opt_out: true }),
    ],
    athlete_activities: [],
    benchmark_results: [
      result(A(5), 380), result(A(6), 381), result(A(7), 382), result(A(8), 383), result(null, 384, 'Guest Name'),
      result(A(1), 400), result(A(2), 401), result(A(3), 402), result(A(4), 403),
    ],
  };
});

describe('GET /api/public/stats podium', () => {
  it('shows times only, and none of youth, test accounts, pace-hiders, opt-outs or results with no account', async () => {
    const body = await stats();
    expect(body.topResults.map((r) => r.timeSeconds)).toEqual([400, 401, 402]);
    expect(body.topResults.every((r) => r.name === '')).toBe(true);
    const json = JSON.stringify(body);
    expect(json).not.toContain('Runner');
    expect(json).not.toContain('Guest Name');
  });
  it('a failed read of who may stand on it shows no podium', async () => {
    h.failTable = 'athletes';
    expect((await stats()).topResults).toEqual([]);
  });
});
