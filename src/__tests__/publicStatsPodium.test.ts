import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The public landing page's podium: times only, and only for runners who may stand on it.
 * Youth, test accounts, pace-hiders, board opt-outs and results with no account are left out;
 * a failed read shows no podium at all.
 */
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, failTable: null as string | null, missingCol: null as string | null }));

function fakeDb() {
  return {
    from(table: string) {
      let rows = [...(h.tables[table] || [])];
      const has = (r: Row, k: string) => Object.prototype.hasOwnProperty.call(r, k);
      const b: Record<string, unknown> = {};
      const fail = () => h.failTable === table;
      let cols = '';
      b.select = (c: string) => { cols = c || ''; return b; };
      b.order = () => b;
      b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => !has(r, k) || r[k] === v); return b; };
      b.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return b; };
      b.gte = () => b;
      b.range = (a: number, z: number) => { rows = rows.slice(a, z + 1); return b; };
      b.then = (res: (v: unknown) => unknown) =>
        Promise.resolve(fail() ? { data: null, error: { code: '57014', message: 'timeout' } }
          : h.missingCol && table === 'athletes' && cols.includes(h.missingCol)
            ? { data: null, error: { code: '42703', message: `column athletes.${h.missingCol} does not exist` } }
            : { data: rows, error: null }).then(res);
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
  h.missingCol = null;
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
  it('a failed read is neither memoised nor CDN-cached: the next call shows the podium', async () => {
    vi.resetModules();
    const { GET } = await import('@/app/api/public/stats/route');
    h.failTable = 'athletes';
    const first = await GET();
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    expect(((await first.json()) as { topResults: unknown[] }).topResults).toEqual([]);
    h.failTable = null;
    const second = await GET();
    expect(second.headers.get('Cache-Control')).not.toBe('no-store');
    expect(((await second.json()) as { topResults: Array<{ timeSeconds: number }> }).topResults.map((r) => r.timeSeconds)).toEqual([400, 401, 402]);
  });
  it('a failed read of the results is not cached either', async () => {
    vi.resetModules();
    const { GET } = await import('@/app/api/public/stats/route');
    h.failTable = 'benchmark_results';
    expect((await GET()).headers.get('Cache-Control')).toBe('no-store');
    h.failTable = null;
    expect(((await (await GET()).json()) as { topResults: unknown[] }).topResults).toHaveLength(3);
  });
  it('the opt-out column not pasted yet: pace-hiders still stay off', async () => {
    h.missingCol = 'leaderboard_opt_out';
    for (const a of h.tables.athletes) delete a.leaderboard_opt_out;
    expect((await stats()).topResults.map((r) => r.timeSeconds)).toEqual([383, 400, 401]);
  });
  it('the hidden-fields column not pasted yet: opt-outs still stay off', async () => {
    h.missingCol = 'default_hidden_fields';
    for (const a of h.tables.athletes) delete a.default_hidden_fields;
    expect((await stats()).topResults.map((r) => r.timeSeconds)).toEqual([382, 400, 401]);
  });
  it('a runner still waiting for approval, or with no club row, is not on it', async () => {
    (h.tables.athletes.find((a) => a.id === A(1)) as Row).approved = false;
    h.tables.benchmark_results.push(result(A(9), 390));
    expect((await stats()).topResults.map((r) => r.timeSeconds)).toEqual([401, 402, 403]);
  });
});
