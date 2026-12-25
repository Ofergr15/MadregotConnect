import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { planWeekTarget } from '@/lib/feed/plan-week-target';

// EFFICIENCY Q7 item 5 (no behaviour change): /api/feed/highlight asks for the member's pace
// lane together with the plan reads, not after them, and uses it only when there is no own plan.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  log: [] as string[],
  lane: (async () => 2) as () => Promise<number>,
}));
let plans: Row[] = [];
let runs: Row[] = [];

vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => ({ ok: true, user: { athleteId: 'a1' } }),
  authError: () => new Response('{}', { status: 401 }),
}));
vi.mock('@/lib/plans/scope-server', () => ({ youthPlanReader: async () => false }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({
  groupNumberForAthlete: () => { h.log.push('lane asked'); return h.lane(); },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      const tables: Record<string, Row[]> = { weekly_plans: plans, athlete_activities: runs, athletes: [{ id: 'a1', is_academy: false, group_id: 'g1' }] };
      let rows = tables[table] ?? [];
      const keep = (f: (r: Row) => boolean) => { rows = rows.filter(f); return chain; };
      const chain = {
        select: () => chain, order: () => chain,
        eq: (k: string, v: unknown) => keep((r) => r[k] === v),
        is: (k: string, v: unknown) => keep((r) => (r[k] ?? null) === v),
        gte: () => chain, lte: () => chain, lt: () => chain,
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => new Promise((r) => setTimeout(r, 5)).then(() => {
          if (table === 'weekly_plans') h.log.push('plan read back');
          return { data: rows, error: null };
        }).then(ok),
      };
      return chain;
    },
  }),
}));

const { GET } = await import('@/app/api/feed/highlight/route');
const week = async () => (await (await GET(new Request('https://example.test/api/feed/highlight'))).json()).highlight?.week;

const WEEK = '2026-09-20';
// Lane 1 and lane 2 run different distances, so the lane used shows in the target.
const parsed = {
  group1: { workouts: [{ dayOfWeek: 2, name: 'Run', steps: [], distanceMinKm: 10, distanceMaxKm: 12 }] },
  group2: { workouts: [{ dayOfWeek: 2, name: 'Run', steps: [], distanceMinKm: 7, distanceMaxKm: 8 }] },
};
const club: Row = { week_start_date: WEEK, coach_id: COACH_ID, athlete_id: null, status: 'pushed', parsed_workouts: parsed };
const own: Row = { week_start_date: WEEK, coach_id: COACH_ID, athlete_id: 'a1', status: 'pushed',
  parsed_workouts: { workouts: [{ dayOfWeek: 3, name: 'Own', steps: [], distanceMinKm: 21, distanceMaxKm: 21 }] } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-23T09:00:00Z'));
  h.log = [];
  h.lane = async () => 2;
  plans = [club];
  runs = [];
});
afterEach(() => vi.useRealTimers());

describe('highlight week target: the lane read goes out with the plan reads', () => {
  it('asked before any plan read is back, and the club week is read in that lane', async () => {
    const w = await week();
    expect(h.log.indexOf('lane asked')).toBeLessThan(h.log.indexOf('plan read back'));
    expect({ targetMin: w.targetMin, targetMax: w.targetMax }).toEqual(planWeekTarget(parsed, 2));
    expect(planWeekTarget(parsed, 2)).not.toEqual(planWeekTarget(parsed, 1));
  });

  it('a failed lane read is no target, never another pack\'s (it was lane 1\'s)', async () => {
    // With a run the card is there whatever the target is.
    runs = [{ athlete_id: 'a1', activity_type: 'running', start_time: '2026-09-22T06:00:00Z', distance: 8000, duration: 2700 }];
    expect(await week()).toMatchObject({ km: 8, ...planWeekTarget(parsed, 2) });
    h.lane = async () => { throw new Error('down'); };
    expect(await week()).toMatchObject({ km: 8, targetMin: 0, targetMax: 0 });
  });

  it('an own plan wins and is read whole: the lane answer is not used', async () => {
    plans = [club, own];
    const w = await week();
    expect({ targetMin: w.targetMin, targetMax: w.targetMax }).toEqual(planWeekTarget(own.parsed_workouts, null));
    expect(w.targetMin).toBe(21);
  });

  it('no plan at all: no target, and the lane read never rejects the card', async () => {
    plans = [];
    h.lane = async () => { throw new Error('down'); };
    const res = await GET(new Request('https://example.test/api/feed/highlight'));
    expect(res.status).toBe(200);
    const w = (await res.json()).highlight?.week;
    // The card has no target (or no week half at all), never an error.
    expect(w?.targetMin ?? 0).toBe(0);
    expect(w?.targetMax ?? 0).toBe(0);
  });
});
