// Y2: a youth's week is only the week written for them — never the adult club week.
// lib/plans/scope-server.ts youthPlanReader feeds academyOnlyReader / ownPlanRowsCount (the home,
// plan history), plans/week, feed/highlight and the watch paths (lib/watch/own-week.ts, resend-day.ts).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const YOUTH = '11111111-1111-4111-8111-111111111111';
const ADULT = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

let auth: any = { ok: true, user: { athleteId: YOUTH } };
vi.mock('@/lib/auth-session', () => ({
  requireAthlete: async () => auth,
  authError: () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
}));

type Row = Record<string, any>;
let athletes: Row[] = [];
let plans: Row[] = [];
let youthReadFails = false;

// A small PostgREST double: eq / is / or / order / limit / maybeSingle over two tables.
function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let cols = '';
  let lim = Infinity;
  const rows = () => (table === 'athletes' ? athletes : plans).filter((r) => filters.every((f) => f(r)));
  const result = () => {
    if (table === 'athletes' && cols.includes('is_youth') && youthReadFails) return { data: null, error: { message: 'boom', code: '500' } };
    return { data: rows().slice(0, lim), error: null };
  };
  const q: any = {
    select: (c: string) => { cols = c; return q; },
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
    is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return q; },
    or: (f: string) => { filters.push((r) => r.athlete_id === null || f.includes(String(r.athlete_id))); return q; },
    order: () => q,
    limit: (n: number) => { lim = n; return q; },
    maybeSingle: () => Promise.resolve({ data: result().data?.[0] ?? null, error: result().error }),
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad),
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => query(t) }) }));

const { clearYouthCache } = await import('@/lib/youth/world');
const { youthPlanReader, academyOnlyReader, ownPlanRowsCount, YouthNotRead } = await import('@/lib/plans/scope-server');
const { loadOwnWeek } = await import('@/lib/watch/own-week');
const { GET } = await import('@/app/api/me/plan-history/route');
const history = async () => (await (await GET(new Request('http://x/api/me/plan-history'))).json()).weeks.map((w: any) => w.planId);

const wk = (name: string) => ({ workouts: [{ dayOfWeek: 2, name, steps: [], totalDistance: 10000 }] });
const WEEK = '2026-12-13';

beforeEach(() => {
  clearYouthCache();
  youthReadFails = false;
  auth = { ok: true, user: { athleteId: YOUTH } };
  // The youth is NOT in the academy and has a club group: before Y2 they read the club week,
  // and their own rows did not even count (is_academy false).
  athletes = [
    { id: YOUTH, is_youth: true, is_academy: false, group_id: 'g-youth', name: 'Y', garmin_auth: null },
    { id: ADULT, is_youth: false, is_academy: false, group_id: 'g-adult', name: 'A', garmin_auth: null },
  ];
  plans = [
    { id: 'club1', week_start_date: '2026-12-06', athlete_id: null, status: 'pushed', created_at: '1', parsed_workouts: wk('club') },
    { id: 'club2', week_start_date: WEEK, athlete_id: null, status: 'pushed', created_at: '2', parsed_workouts: wk('club') },
    { id: 'y2', week_start_date: WEEK, athlete_id: YOUTH, status: 'pushed', created_at: '3', parsed_workouts: wk('youth own') },
    { id: 'o2', week_start_date: WEEK, athlete_id: OTHER, status: 'pushed', created_at: '4', parsed_workouts: wk('other') },
  ];
  // coach_id is matched by the routes; give every row the club coach.
  return import('@/lib/constants').then(({ COACH_ID }) => { plans.forEach((p) => { p.coach_id = COACH_ID; }); });
});

describe('Y2 — youthPlanReader and the scope helpers', () => {
  it('a youth reads own-only and their own rows count; an adult is unchanged', async () => {
    expect(await youthPlanReader(YOUTH)).toBe(true);
    expect(await academyOnlyReader(YOUTH)).toBe(true);
    expect(await ownPlanRowsCount(YOUTH)).toBe(true);
    expect(await youthPlanReader(ADULT)).toBe(false);
    expect(await academyOnlyReader(ADULT)).toBe(false);
    expect(await ownPlanRowsCount(ADULT)).toBe(false);
    expect(await youthPlanReader(null)).toBe(false);
  });
  // It answered "a club member", and a youth got the club's week. youthListUnread.test.ts has the screens.
  it('a failed youth read is "not known", never a club member', async () => {
    youthReadFails = true;
    for (const id of [YOUTH, ADULT]) {
      expect(await youthPlanReader(id)).toBeNull();
      await expect(academyOnlyReader(id)).rejects.toBeInstanceOf(YouthNotRead);
      expect(await ownPlanRowsCount(id)).toBe(true);
    }
  });
});

describe('Y2 — GET /api/me/plan-history', () => {
  it('a youth gets only their own weeks, never the club week', async () => {
    expect(await history()).toEqual(['y2']);
  });
  it('a youth with no week of their own gets nothing (no club fallback)', async () => {
    plans = plans.filter((p) => p.athlete_id !== YOUTH);
    expect(await history()).toEqual([]);
  });
  it('an adult still reads the club weeks', async () => {
    auth = { ok: true, user: { athleteId: ADULT } };
    expect(await history()).toEqual(['club2', 'club1']);
  });
});

describe('Y2 — the watch week (lib/watch/own-week.ts)', () => {
  it('a youth is never sent the club week', async () => {
    expect((await loadOwnWeek(YOUTH, WEEK)).plan?.id).toBe('y2'); // their own week, written by their coach
    plans = plans.filter((p) => p.athlete_id !== YOUTH);
    const r = await loadOwnWeek(YOUTH, WEEK);
    expect(r.plan).toBeNull();
    expect(r.ownOnly).toBe(true);
  });
  it('an adult still gets the club week', async () => {
    const r = await loadOwnWeek(ADULT, WEEK);
    expect((r.plan as any)?.id).toBe('club2');
    expect(r.ownOnly).toBe(false);
  });
});
