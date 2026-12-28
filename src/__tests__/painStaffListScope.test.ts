import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/pain-reports?staff=1 (T112). It read the newest 200 open reports and then
 * asked callerMaySeePain once per row — an athletes read per report (two for an academy
 * runner): 200+ round trips for one page. And because the scope filter ran AFTER the cap,
 * a club coach whose runners' reports sat below 200 newer academy ones saw nothing.
 *
 * Now the scope is resolved in one `.in()` read and applied inside the query, before
 * `.limit(200)`. The fake DB below really filters, orders and limits, and counts every
 * query. 250 reports: 220 newest from academy runners (out of a club coach's scope), 30
 * older from club runners. Synthetic data only.
 */

type Row = Record<string, unknown>;
type Q = { table: string; ops: Array<[string, ...unknown[]]> };
const queries: Q[] = [];
let athletes: Row[] = [];
let reports: Row[] = [];
let links: Row[] = [];

function run(q: Q): { data: Row[]; error: null } {
  let rows: Row[] = q.table === 'athletes' ? athletes : q.table === 'pain_reports' ? reports : q.table === 'academy_trainee_coaches' ? links : [];
  rows = rows.map((r) => ({ ...r }));
  let limit = Infinity;
  let range: [number, number] | null = null;
  const orders: Array<[string, boolean]> = [];
  for (const [op, ...a] of q.ops) {
    if (op === 'eq') rows = rows.filter((r) => r[a[0] as string] === a[1]);
    if (op === 'in') rows = rows.filter((r) => (a[1] as unknown[]).includes(r[a[0] as string]));
    if (op === 'not' && a[1] === 'in') {
      const out = String(a[2]).replace(/^\(|\)$/g, '').split(',');
      rows = rows.filter((r) => !out.includes(String(r[a[0] as string])));
    }
    if (op === 'order') orders.push([a[0] as string, (a[1] as { ascending?: boolean } | undefined)?.ascending !== false]);
    if (op === 'limit') limit = a[0] as number;
    if (op === 'range') range = [a[0] as number, a[1] as number];
  }
  rows.sort((x, y) => {
    for (const [col, asc] of orders) {
      const c = String(x[col]).localeCompare(String(y[col]));
      if (c) return asc ? c : -c;
    }
    return 0;
  });
  if (range) rows = rows.slice(range[0], range[1] + 1);
  rows = rows.slice(0, limit);
  if (q.table === 'pain_reports') {
    rows = rows.map((r) => ({ ...r, athletes: { name: athletes.find((a) => a.id === r.athlete_id)?.name ?? null, avatar_url: null } }));
  }
  return { data: rows, error: null };
}

function builder(table: string) {
  const q: Q = { table, ops: [] };
  queries.push(q);
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'not', 'is', 'order', 'limit', 'range', 'gte', 'contains']) {
    b[m] = (...a: unknown[]) => { q.ops.push([m, ...a]); return b; };
  }
  b.maybeSingle = async () => ({ data: run(q).data[0] ?? null, error: null });
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run(q)).then(res, rej);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));

let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => ({}) }));

const { GET } = await import('@/app/api/pain-reports/route');

const id = (prefix: string, n: number) => `${prefix}${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;
const COACH = id('c', 1);
const ACADEMY_COACH = id('d', 1);
const ADMIN = id('e', 1);
const staff = (athleteId: string, roles: string[]) => ({ athleteId, isStaff: true, isSuperUser: false, role: roles[0], roles });
const iso = (minutesAgo: number) => new Date(Date.UTC(2026, 11, 12, 12, 0) - minutesAgo * 60_000).toISOString();

beforeEach(() => {
  queries.length = 0;
  // 25 club runners, 22 academy runners (the academy coach holds the first 2 by link).
  athletes = [
    ...Array.from({ length: 25 }, (_, i) => ({ id: id('a', i), name: `Club ${i}`, is_academy: false })),
    ...Array.from({ length: 22 }, (_, i) => ({ id: id('b', i), name: `Academy ${i}`, is_academy: true, coach_id: null })),
    { id: COACH, name: 'Coach', is_academy: false },
  ];
  links = [{ athlete_id: id('b', 0), coach_id: ACADEMY_COACH }, { athlete_id: id('b', 1), coach_id: ACADEMY_COACH }];
  reports = [];
  // 220 newest: academy runners, 10 each. 30 older: club runners. Plus resolved ones that never list.
  for (let i = 0; i < 220; i++) reports.push({ id: id('f', i), athlete_id: id('b', i % 22), status: 'open', created_at: iso(i), area: 'knee', severity: 3, effect: 'none' });
  for (let i = 0; i < 30; i++) reports.push({ id: id('g', i), athlete_id: id('a', i % 25), status: i % 3 ? 'open' : 'withdrawn', created_at: iso(300 + i), area: 'shin', severity: 2, effect: 'none' });
  for (let i = 0; i < 5; i++) reports.push({ id: id('h', i), athlete_id: id('a', i), status: 'resolved', created_at: iso(1 + i), area: 'hip', severity: 2, effect: 'none' });
  // The coach's own report: never in the staff list (it is theirs, not a runner's).
  reports.push({ id: id('h', 9), athlete_id: COACH, status: 'open', created_at: iso(-1), area: 'calf', severity: 2, effect: 'none' });
});

const list = async () => {
  const res = await GET(new Request('http://x/api/pain-reports?staff=1', { headers: { authorization: 'Bearer t' } }));
  expect(res.status).toBe(200);
  return (await res.json()).items as Array<{ id: string; athleteId: string; athleteName: string | null; status: string }>;
};

describe('GET /api/pain-reports?staff=1 — scope before the cap, no N+1 (T112)', () => {
  it("a club coach sees all 30 of their runners' reports though 220 newer academy ones exist", async () => {
    caller = staff(COACH, ['coach']);
    const items = await list();
    expect(items).toHaveLength(30);
    expect(items.every((r) => r.athleteId.startsWith('a'))).toBe(true);
    expect(items.map((r) => r.status).sort()).toEqual([...Array(20).fill('open'), ...Array(10).fill('withdrawn')]);
    // Newest first, names from the embed, never their own report.
    expect(items[0].id).toBe(id('g', 0));
    expect(items[0].athleteName).toBe('Club 0');
    expect(items.some((r) => r.athleteId === COACH)).toBe(false);
  });

  it('more than 200 are open: the newest 200, and it says that there are more', async () => {
    caller = staff(ADMIN, ['admin']);
    const read = async () => (await GET(new Request('http://x/api/pain-reports?staff=1', { headers: { authorization: 'Bearer t' } }))).json();
    expect(await read()).toMatchObject({ truncated: true, items: { length: 200 } });
    caller = staff(COACH, ['coach']);
    expect(await read()).not.toHaveProperty('truncated');
  });

  it('runs a constant number of queries, not one per report', async () => {
    caller = staff(COACH, ['coach']);
    await list();
    // ids of open reports (1 page) + runners in ONE .in() + academy coaches (legacy + links) + the page.
    expect(queries.length).toBeLessThanOrEqual(5);
    const athleteReads = queries.filter((q) => q.table === 'athletes');
    expect(athleteReads.some((q) => q.ops.some(([op, col]) => op === 'in' && col === 'id'))).toBe(true);
    // At most the runners read and the academy legacy-coach read: never one per report.
    expect(athleteReads.length).toBeLessThanOrEqual(2);
    // The scope filter is IN the paged query, before its limit.
    const page = queries.find((q) => q.table === 'pain_reports' && q.ops.some(([op]) => op === 'limit'))!;
    expect(page.ops.findIndex(([op]) => op === 'in' || op === 'not')).toBeLessThan(page.ops.findIndex(([op]) => op === 'limit'));
    expect(page.ops.find(([op]) => op === 'limit')![1]).toBe(200);
  });

  it('an academy coach sees only the trainees they hold (20 reports), same constant query count', async () => {
    caller = staff(ACADEMY_COACH, ['academy_coach']);
    const items = await list();
    expect(items).toHaveLength(20);
    expect(new Set(items.map((r) => r.athleteId))).toEqual(new Set([id('b', 0), id('b', 1)]));
    // One more for an academy coach only: is somebody covering at all (coach_cover, 757f194d1)? Off, as here, nothing else is read.
    expect(queries.filter((q) => q.table === 'feature_enablements')).toHaveLength(1);
    expect(queries.filter((q) => q.table !== 'feature_enablements').length).toBeLessThanOrEqual(5);
  });

  it('an admin gets the newest 200 of all 251 listable reports, the limit counting listed rows', async () => {
    caller = staff(ADMIN, ['admin']);
    const items = await list();
    expect(items).toHaveLength(200);
    expect(items.every((r) => r.status !== 'resolved')).toBe(true);
    // The coach's own report is a runner's report to an admin, and it is the newest.
    expect(items[0].athleteId).toBe(COACH);
    expect(queries.length).toBeLessThanOrEqual(5);
  });

  it('a member gets 403 and nothing is read', async () => {
    caller = { athleteId: id('a', 0), isStaff: false, isSuperUser: false, role: 'runner', roles: ['runner'] };
    const res = await GET(new Request('http://x/api/pain-reports?staff=1', { headers: { authorization: 'Bearer t' } }));
    expect(res.status).toBe(403);
    expect(queries).toHaveLength(0);
  });
});
