import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';
import { daysBetween, quietList } from '@/lib/coach/quiet';
import { COACH_ID } from '@/lib/constants';

/**
 * GET /api/coach/quiet?days=3 — "שקטים 3+ ימים" from the server (01.12; native packs screen).
 * The real handler and the real computeQuiet run against a fake Supabase client that applies
 * the eq / in / gte / lte / order / limit filters to per-table rows, so the windowed read and
 * the per-runner "last activity" lookup both answer from the same data. Faked: the staff gate,
 * the DB, the 2-minute cache. "Today" is the real Israel date; rows are placed relative to it.
 * Synthetic names and ids only.
 */

type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};
let athletesError: unknown = null;

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let order: { col: string; asc: boolean } | null = null;
  let limit: number | null = null;
  let range: [number, number] | null = null;
  const b: any = {};
  const col = (c: string) => (r: Row) => r[c] as string;
  b.select = () => b;
  b.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; };
  b.in = (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; };
  b.gte = (c: string, v: string) => { filters.push((r) => col(c)(r) >= v); return b; };
  b.lte = (c: string, v: string) => { filters.push((r) => col(c)(r) <= v); return b; };
  // PostgREST `or`: comma-separated `col.is.null` / `col.neq.v` / `col.eq.v` terms (all RUNS_ONLY_OR uses).
  b.or = (expr: string) => {
    const terms = expr.split(/,(?![^(]*\))/).map((t) => {
      const [c, op, ...rest] = t.split('.');
      const v = rest.join('.');
      if (op === 'is' && v === 'null') return (r: Row) => r[c] == null;
      if (op === 'neq') return (r: Row) => r[c] != null && r[c] !== v;
      if (op === 'eq') return (r: Row) => r[c] === v;
      if (op === 'in') { const set = v.slice(1, -1).split(','); return (r: Row) => set.includes(r[c] as string); }
      if (op === 'like') { const re = new RegExp('^' + v.replace(/\*/g, '.*') + '$'); return (r: Row) => typeof r[c] === 'string' && re.test(r[c] as string); }
      throw new Error(`fake or: unsupported term ${t}`);
    });
    filters.push((r) => terms.some((f) => f(r)));
    return b;
  };
  b.order = (c: string, o?: { ascending?: boolean }) => { order = { col: c, asc: o?.ascending !== false }; return b; };
  b.limit = (n: number) => { limit = n; return b; };
  b.range = (a: number, z: number) => { range = [a, z]; return b; };
  const result = () => {
    if (table === 'athletes' && athletesError) return { data: null, error: athletesError };
    let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    if (order) {
      const { col: c, asc } = order;
      rows = [...rows].sort((x, y) => (String(x[c]) < String(y[c]) ? -1 : String(x[c]) > String(y[c]) ? 1 : 0) * (asc ? 1 : -1));
    }
    if (range) rows = rows.slice(range[0], range[1] + 1);
    if (limit != null) rows = rows.slice(0, limit);
    return { data: rows, error: null };
  };
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
  return b;
}
const db = { from: (t: string) => builder(t) };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
let denied: Response | null = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireStaffCaller: async () => ({ denied, caller: { athleteId: 'staff', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] } }),
}));
vi.mock('next/cache', async (orig) => ({
  ...(await orig<typeof import('next/cache')>()),
  unstable_cache: (fn: (...a: unknown[]) => unknown) => fn,
}));

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const ago = (n: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const athlete = (id: string, name: string, extra: Row = {}): Row => ({
  id, name, coach_id: COACH_ID, avatar_url: null, group_id: 'g1', is_academy: false, created_at: '2026-01-01T00:00:00Z', status: 'active',
  approved: true, role: 'athlete', groups: { name: 'Group 1 - SUB 2:30' }, availability: 'active', availability_set_by: null, ...extra,
});
const run = (athlete_id: string, daysAgo: number, id = `${athlete_id}-${daysAgo}`): Row =>
  ({ id, athlete_id, start_time: `${ago(daysAgo)}T06:00:00`, activity_type: 'running' });

beforeEach(() => {
  denied = null;
  athletesError = null;
  tables = {
    athletes: [
      athlete('ran-today', 'אורי'),
      athlete('ran-2', 'בתיה'),
      athlete('quiet-3', 'גלעד'),
      athlete('quiet-40', 'דפנה', { group_id: 'g3', groups: { name: 'Group 3 - SUB 2:45' } }),
      athlete('never', 'הדס', { group_id: null, groups: null }),
      athlete('injured', 'ורד', { availability: 'injured' }),
      athlete('paused', 'זיו', { availability: 'paused' }),
      athlete('refused', 'חן', { approved: false }),
    ],
    groups: [{ id: 'g1', name: 'Group 1 - SUB 2:30' }, { id: 'g3', name: 'Group 3 - SUB 2:45' }],
    athlete_activities: [
      run('ran-today', 0), run('ran-today', 5),
      run('ran-2', 2),
      run('quiet-3', 3), run('quiet-3', 9),
      run('quiet-40', 40),
      run('injured', 30), run('paused', 30), run('refused', 30),
    ],
  };
});

const get = async (qs = '') => {
  const { GET } = await import('@/app/api/coach/quiet/route');
  return GET(new Request(`http://x/api/coach/quiet${qs}`, { headers: { authorization: 'Bearer t' } }));
};

describe('GET /api/coach/quiet', () => {
  it('days=3: active runners quiet 3+ days or never; injured/paused/refused never; ordered; fits the iOS contract', async () => {
    const res = await get('?days=3');
    expect(res.status).toBe(200);
    const body = await res.json();
    expectIosContract('coach.quiet', body);
    expect(body).toMatchObject({ today, days: 3, availabilityAvailable: true });
    expect(body.quiet).toEqual([
      { id: 'never', name: 'הדס', squad: null, lastRun: null, daysSince: null },
      { id: 'quiet-40', name: 'דפנה', squad: 3, lastRun: ago(40), daysSince: 40 },
      { id: 'quiet-3', name: 'גלעד', squad: 1, lastRun: ago(3), daysSince: 3 },
    ]);
  });

  it('defaults to 3 days', async () => {
    const body = await (await get()).json();
    expect(body.days).toBe(3);
    expect(body.quiet.map((r: { id: string }) => r.id)).toEqual(['never', 'quiet-40', 'quiet-3']);
  });

  it('days=2 also counts the runner who last ran two days ago', async () => {
    const body = await (await get('?days=2')).json();
    expect(body.quiet.map((r: { id: string }) => r.id)).toEqual(['never', 'quiet-40', 'quiet-3', 'ran-2']);
  });

  it('a future-dated row does not make a runner "not quiet"', async () => {
    tables.athlete_activities.push({ id: 'f', athlete_id: 'quiet-3', start_time: `${ago(-2)}T06:00:00`, activity_type: 'running' });
    const body = await (await get('?days=3')).json();
    expect(body.quiet.find((r: { id: string }) => r.id === 'quiet-3')).toMatchObject({ daysSince: 3 });
  });

  it('a strength session after a 4-day gap keeps the runner quiet (runs only reset "quiet")', async () => {
    tables.athletes.push(athlete('lifter', 'טל'));
    tables.athlete_activities.push(
      run('lifter', 4),
      { id: 'lifter-gym', athlete_id: 'lifter', start_time: `${ago(0)}T07:00:00`, activity_type: 'strength_training' },
    );
    const body = await (await get('?days=3')).json();
    expect(body.quiet.find((r: { id: string }) => r.id === 'lifter')).toEqual({ id: 'lifter', name: 'טל', squad: 1, lastRun: ago(4), daysSince: 4 });
  });

  it('only strength ever logged reads as "never ran"', async () => {
    tables.athletes.push(athlete('gym-only', 'טל'));
    tables.athlete_activities.push({ id: 'g1', athlete_id: 'gym-only', start_time: `${ago(1)}T07:00:00`, activity_type: 'strength_training' });
    const body = await (await get('?days=3')).json();
    expect(body.quiet.find((r: { id: string }) => r.id === 'gym-only')).toMatchObject({ lastRun: null, daysSince: null });
  });

  it('a run after a 4-day gap resets "quiet" (legacy NULL-typed rows are runs too)', async () => {
    tables.athletes.push(athlete('back', 'טל'), athlete('legacy', 'יעל'));
    tables.athlete_activities.push(
      run('back', 4), run('back', 0),
      run('legacy', 6), { id: 'legacy-0', athlete_id: 'legacy', start_time: `${ago(0)}T06:00:00`, activity_type: null },
    );
    const ids = (await (await get('?days=3')).json()).quiet.map((r: { id: string }) => r.id);
    expect(ids).not.toContain('back');
    expect(ids).not.toContain('legacy');
  });

  it('back from an injury or a break: quiet only days after the return, by the last run\'s own date', async () => {
    const since = (n: number) => `${ago(n)}T09:00:00Z`;
    tables.athletes.push(
      athlete('back-1', 'טל', { availability_since: since(1) }), athlete('back-5', 'יעל', { availability_since: since(5) }),
      athlete('back-never', 'נגה', { availability_since: since(1) }), athlete('out', 'רון', { availability: 'injured', availability_since: since(20) }),
    );
    tables.athlete_activities.push(run('back-1', 30), run('back-5', 30), run('out', 30));
    const { quiet } = await (await get('?days=3')).json();
    expect(quiet.map((r: { id: string }) => r.id)).toEqual(['never', 'quiet-40', 'back-5', 'quiet-3']);
    expect(quiet[2]).toMatchObject({ lastRun: ago(30), daysSince: 30 });
    // One day of silence is enough for days=1.
    expect((await (await get('?days=1')).json()).quiet.map((r: { id: string }) => r.id)).toContain('back-1');
  });

  it('an empty club still fits the contract', async () => {
    tables.athletes = [];
    const body = await (await get()).json();
    expectIosContract('coach.quiet', body);
    expect(body.quiet).toEqual([]);
  });

  it.each(['0', '61', 'abc', '2.5', '-1'])('days=%s → 400', async (d) => {
    expect((await get(`?days=${d}`)).status).toBe(400);
  });

  it('the staff gate answers first: a refused caller gets its status, no payload', async () => {
    denied = new Response(JSON.stringify({ error: 'Staff access required' }), { status: 403 });
    const res = await get();
    expect(res.status).toBe(403);
    expect((await res.json()).quiet).toBeUndefined();
  });

  it('a failed athletes read is a 500, never an empty "nobody is quiet"', async () => {
    athletesError = { message: 'boom' };
    expect((await get()).status).toBe(500);
  });
});

describe('quietList (pure)', () => {
  it('orders never first, then most days, then Hebrew name; drops inactive and recent', () => {
    const list = quietList([
      { id: 'a', name: 'בתיה', squad: 1, active: true, lastRun: '2026-11-20' },
      { id: 'b', name: 'אורי', squad: 1, active: true, lastRun: '2026-11-20' },
      { id: 'c', name: 'גלעד', squad: 2, active: true, lastRun: null },
      { id: 'd', name: 'דפנה', squad: 2, active: false, lastRun: null },
      { id: 'e', name: 'הדס', squad: 3, active: true, lastRun: '2026-11-30' },
    ], '2026-12-01', 3);
    expect(list.map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(list[1].daysSince).toBe(11);
  });
  it('daysBetween crosses months and DST', () => {
    expect(daysBetween('2026-10-24', '2026-10-27')).toBe(3);
    expect(daysBetween('2026-11-30', '2026-12-01')).toBe(1);
  });
});
