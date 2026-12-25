import { describe, expect, it, vi } from 'vitest';
import { fetchWeekTargets } from '@/lib/plans/week-target-history';

let inAcademy = true;
vi.mock('@/lib/plans/scope-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/plans/scope-server')>()), ownPlanRowsCount: async () => inAcademy,
}));
const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

// The volume chart's green band is drawn PER WEEK, from the plan that week
// actually had. These pin the three things that makes possible: the pushed row
// winning over a draft, a week with no plan coming back absent rather than
// borrowing a neighbour's band, and the query touching one table once.

interface Row {
  athlete_id?: string | null;
  week_start_date: string;
  status: string;
  parsed_workouts: unknown;
}

/** Just enough of the Supabase builder for `fetchWeekTargets`, and a call log. */
function fakeSupabase(rows: Row[]) {
  const calls: Array<{ table: string; filter: string; weekStarts: string[] }> = [];
  return {
    calls,
    client: {
      from(table: string) {
        const builder = {
          select: () => builder,
          eq: () => builder,
          or: (filter: string) => { calls.push({ table, filter, weekStarts: [] }); return builder; },
          in: (_column: string, weekStarts: string[]) => { calls[calls.length - 1].weekStarts = weekStarts; return builder; },
          order: () => {
            const { filter, weekStarts } = calls[calls.length - 1];
            const readable = (r: Row) => (r.athlete_id ? filter.includes(`eq.${r.athlete_id}`) : true);
            return Promise.resolve({ data: rows.filter((r) => weekStarts.includes(r.week_start_date) && readable(r)) });
          },
        };
        return builder;
      },
    },
  };
}

const plan = (min: number, max: number) => ({
  group1: {
    workouts: [
      { dayOfWeek: 0, name: 'יום ראשון', distanceMinKm: min, distanceMaxKm: max, steps: [] },
    ],
  },
  group2: { workouts: [] },
  group3: { workouts: [] },
});

describe('fetchWeekTargets', () => {
  it('gives every week its own band', async () => {
    const { client } = fakeSupabase([
      { week_start_date: '2026-08-23', status: 'pushed', parsed_workouts: plan(70, 85) },
      { week_start_date: '2026-08-30', status: 'pushed', parsed_workouts: plan(101, 120) },
    ]);
    const targets = await fetchWeekTargets(client, 'coach', ['2026-08-23', '2026-08-30'], ME);
    expect(targets.get('2026-08-23')).toMatchObject({ min: 70, max: 85 });
    expect(targets.get('2026-08-30')).toMatchObject({ min: 101, max: 120 });
  });

  it('prefers the pushed row over a draft for the same week', async () => {
    // Both orders, because the winner must not depend on the row order Postgres
    // happened to return.
    for (const rows of [
      [
        { week_start_date: '2026-08-23', status: 'draft', parsed_workouts: plan(50, 55) },
        { week_start_date: '2026-08-23', status: 'pushed', parsed_workouts: plan(70, 85) },
      ],
      [
        { week_start_date: '2026-08-23', status: 'pushed', parsed_workouts: plan(70, 85) },
        { week_start_date: '2026-08-23', status: 'draft', parsed_workouts: plan(50, 55) },
      ],
    ]) {
      const { client } = fakeSupabase(rows);
      const targets = await fetchWeekTargets(client, 'coach', ['2026-08-23'], ME);
      expect(targets.get('2026-08-23')).toMatchObject({ min: 70, max: 85 });
    }
  });

  it('another trainee\'s week moves nothing; the runner\'s own week wins over the club\'s', async () => {
    const club = { week_start_date: '2026-08-23', status: 'pushed', parsed_workouts: plan(70, 85) };
    const others = { ...club, athlete_id: OTHER, parsed_workouts: plan(20, 25) };
    const own = { ...club, athlete_id: ME, parsed_workouts: plan(40, 45) };
    const band = async (rows: Row[]) => (await fetchWeekTargets(fakeSupabase(rows).client, 'coach', ['2026-08-23'], ME)).get('2026-08-23');
    expect(await band([others, club])).toMatchObject({ min: 70, max: 85 });
    expect(await band([others])).toBeUndefined();
    for (const rows of [[own, club], [club, own]]) expect(await band(rows)).toMatchObject({ min: 40, max: 45 });
  });

  it('a trainee who left the academy: their past weeks by their own plan, the weeks ahead by the club\'s', async () => {
    inAcademy = false;
    try {
      for (const [w, min] of [['2026-08-23', 40], ['2099-01-04', 70]] as const) {
        const club = { week_start_date: w, status: 'pushed', parsed_workouts: plan(70, 85) };
        const { client } = fakeSupabase([club, { ...club, athlete_id: ME, parsed_workouts: plan(40, 45) }]);
        expect((await fetchWeekTargets(client, 'coach', [w], ME)).get(w)).toMatchObject({ min });
      }
    } finally { inAcademy = true; }
  });

  it('leaves a week with no plan without a band', async () => {
    const { client } = fakeSupabase([
      { week_start_date: '2026-08-30', status: 'pushed', parsed_workouts: plan(101, 120) },
    ]);
    const targets = await fetchWeekTargets(client, 'coach', ['2026-08-23', '2026-08-30'], ME);
    expect(targets.has('2026-08-23')).toBe(false);
    expect(targets.size).toBe(1);
  });

  it('leaves a week whose plan has no distances in it without a band', async () => {
    const { client } = fakeSupabase([
      { week_start_date: '2026-08-23', status: 'pushed', parsed_workouts: null },
    ]);
    expect((await fetchWeekTargets(client, 'coach', ['2026-08-23'], ME)).size).toBe(0);
  });

  it('asks for all the weeks in one query, and none at all for an empty chart', async () => {
    const { client, calls } = fakeSupabase([]);
    await fetchWeekTargets(client, 'coach', ['2026-08-23', '2026-08-30'], ME);
    expect(calls).toEqual([{ table: 'weekly_plans', filter: `athlete_id.is.null,athlete_id.eq.${ME}`, weekStarts: ['2026-08-23', '2026-08-30'] }]);

    const empty = fakeSupabase([]);
    expect((await fetchWeekTargets(empty.client, 'coach', [], ME)).size).toBe(0);
    expect(empty.calls).toEqual([]);
  });
});
