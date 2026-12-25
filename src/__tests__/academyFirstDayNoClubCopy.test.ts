import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * R2-06: the first workout a coach sends to a trainee with no week of their own starts that week as the
 * club's (launch BL7: they were following it). An academy-only trainee and a youth follow no club week, so
 * theirs starts empty: before, one workout saved the club's whole week as theirs, published. Lightening or
 * repeating next week after a missed one did the same.
 */

const ONLY = uid();
const BOTH = uid();
const YOUTH = uid();
const COACH = uid();
const GROUP = uid();

vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/pairing-server')>()),
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: COACH, isStaff: true, isSuperUser: false }, pair: null }),
}));
vi.mock('@/lib/academy/loop-notify', () => ({ notifyPlanSaved: async () => {}, notifyMissedWeek: async () => {} }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
/** The one read that fails: whose the club's week is, or who is a youth. */
let down: 'who' | 'youth' | null = null;
const READS = { who: 'id, is_academy, group_id', youth: 'id, is_youth' } as const;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    ...db.client,
    from: (t: string) => {
      const q = db.client.from(t);
      if (!down || t !== 'athletes') return q;
      const failing = READS[down];
      const select = q.select.bind(q);
      q.select = ((cols: string) => (cols === failing
        ? { in: async () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }) }
        : select(cols))) as never;
      return q;
    },
  }),
}));

const WEEK = planWeekStartOf();
const NEXT = addDaysToDateStr(WEEK, 7);
const week = (name: string, days: number[]) => ({
  workouts: days.map((d) => ({
    dayOfWeek: d, name: `${name} ${d}`, description: '', workoutKey: `k${d}`, distanceMinKm: 10, distanceMaxKm: 10,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'no_target' }],
  })),
});
const plan = (athleteId: string | null, weekStart: string, body: ReturnType<typeof week>) => db.tables.weekly_plans.push({
  id: uid(), coach_id: COACH_ID, athlete_id: athleteId, week_start_date: weekStart, status: 'pushed', created_at: '2026-01-01T10:00:00Z', parsed_workouts: body,
});

beforeAll(async () => { await Promise.all([import('@/app/api/academy/day-plan/route'), import('@/app/api/academy/missed-week/route')]); }, 120_000);
beforeEach(async () => {
  down = null;
  (await import('@/lib/youth/world')).clearYouthCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }), weekly_plan_versions: () => ({ id: uid() }), academy_coach_decisions: () => ({ id: uid() }) } });
  const person = { coach_id: COACH_ID, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z', is_academy: true };
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID });
  db.tables.athletes.push(
    { ...person, id: ONLY, name: 'Only', group_id: null },
    { ...person, id: BOTH, name: 'Both', group_id: GROUP },
    { ...person, id: YOUTH, name: 'Young', group_id: GROUP, is_youth: true },
  );
  for (const id of [ONLY, BOTH, YOUTH]) {
    db.tables.academy_tests.push({ id: uid(), athlete_id: id, test_date: '2026-01-01', protocol: '30min', duration_sec: 1800, distance_m: 7143, status: 'approved', excluded_reason: null });
  }
  for (const w of [WEEK, NEXT]) plan(null, w, week('Clubweek', [0, 1, 2, 3, 4]));
});

const post = async (path: 'day-plan' | 'missed-week', body: unknown) => {
  const { POST } = await import(`@/app/api/academy/${path}/route`) as { POST: (r: Request) => Promise<Response> };
  const res = await POST(new Request(`http://x/api/academy/${path}`, { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const stored = (id: string, weekStart: string) => (db.tables.weekly_plans.filter((p) => p.athlete_id === id && p.week_start_date === weekStart)
  .flatMap((p) => (p.parsed_workouts as ReturnType<typeof week>).workouts.map((w) => w.name)));
const storedDays = (id: string, weekStart: string) => (db.tables.weekly_plans.filter((p) => p.athlete_id === id && p.week_start_date === weekStart)
  .flatMap((p) => (p.parsed_workouts as ReturnType<typeof week>).workouts.map((w) => w.dayOfWeek)));
const oneDay = (recipients: string[]) => post('day-plan', {
  date: addDaysToDateStr(NEXT, 2), recipients,
  workout: { name: 'Coach day', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] },
});

describe('the first workout sent to a trainee with no week of their own', () => {
  it('academy-only and youth: their week is that workout alone, sent whole', async () => {
    const { body } = await oneDay([ONLY, YOUTH]);
    expect(body.results.map((r: { status: string }) => r.status)).toEqual(['saved', 'saved']);
    for (const id of [ONLY, YOUTH]) {
      expect(stored(id, NEXT)).toEqual(['Coach day']);
      expect(db.tables.weekly_plans.find((p) => p.athlete_id === id)).toMatchObject({ status: 'pushed' });
    }
  });

  it('in the academy and in a pack: the club week they follow, with that day changed (BL7), as before', async () => {
    await oneDay([BOTH]);
    expect(stored(BOTH, NEXT)).toEqual(['Clubweek 0', 'Clubweek 1', 'Coach day', 'Clubweek 3', 'Clubweek 4']);
  });

  it('one send to several people decides for each one: their own week, the club\'s, or an empty one', async () => {
    const OWN = uid();
    db.tables.athletes.push({ ...db.tables.athletes.find((a) => a.id === ONLY)!, id: OWN, name: 'Has a week' });
    db.tables.academy_tests.push({ ...db.tables.academy_tests[0]!, id: uid(), athlete_id: OWN });
    // Free on the day itself: somebody who already has a workout then is skipped.
    plan(OWN, NEXT, week('Own', [0, 3]));
    const { body } = await oneDay([ONLY, BOTH, OWN, YOUTH]);
    expect(body.results.map((r: { status: string }) => r.status)).toEqual(['saved', 'saved', 'saved', 'saved']);
    expect(stored(ONLY, NEXT)).toEqual(['Coach day']);
    expect(stored(BOTH, NEXT)).toEqual(['Clubweek 0', 'Clubweek 1', 'Coach day', 'Clubweek 3', 'Clubweek 4']);
    expect(stored(OWN, NEXT)).toEqual(['Own 0', 'Coach day', 'Own 3']);
    expect(stored(YOUTH, NEXT)).toEqual(['Coach day']);
  });

  it('a week of their own keeps its other days', async () => {
    plan(ONLY, NEXT, week('Own', [0, 2]));
    await oneDay([ONLY]);
    expect(stored(ONLY, NEXT)).toEqual(['Own 0', 'Coach day']);
  });

  it.each(['who', 'youth'] as const)('the %s read fails: an error, nothing saved, nothing sent to anybody', async (read) => {
    // A youth list read a moment ago must not stand in for the read that failed.
    const { youthAthleteIds } = await import('@/lib/youth/world');
    await youthAthleteIds(db.client as never);
    down = read;
    expect(await oneDay([BOTH, ONLY, YOUTH])).toMatchObject({ status: 500, body: { error: 'Failed to send' } });
    expect(db.tables.weekly_plans.filter((p) => p.athlete_id)).toHaveLength(0);
  });
});

describe('next week after a missed one', () => {
  const missed = (id: string, option: string) => post('missed-week', { athleteId: id, weekStart: WEEK, option });

  it('academy-only: built from the week they missed, never from the club\'s', async () => {
    plan(ONLY, WEEK, week('Own', [1, 3]));
    for (const option of ['light', 'repeat']) {
      db.tables.weekly_plans = db.tables.weekly_plans.filter((p) => !(p.athlete_id === ONLY && p.week_start_date === NEXT));
      expect((await missed(ONLY, option)).status, option).toBe(200);
      expect(storedDays(ONLY, NEXT), option).toEqual([1, 3]);
      expect(stored(ONLY, NEXT).join(), option).not.toContain('Clubweek');
    }
  });

  it('academy-only with neither week: nothing to build, and nothing is saved', async () => {
    expect(await missed(ONLY, 'light')).toMatchObject({ status: 409, body: { error: 'nothing-to-build' } });
    expect(stored(ONLY, NEXT)).toEqual([]);
  });

  it.each(['who', 'youth'] as const)('the %s read fails: an error, and nothing is saved', async (read) => {
    plan(ONLY, WEEK, week('Own', [1, 3]));
    down = read;
    expect((await missed(ONLY, 'light')).status).toBe(500);
    expect(stored(ONLY, NEXT)).toEqual([]);
  });

  it('a youth: built from the week they missed', async () => {
    plan(YOUTH, WEEK, week('Own', [1, 3]));
    expect((await missed(YOUTH, 'light')).status).toBe(200);
    expect(storedDays(YOUTH, NEXT)).toEqual([1, 3]);
  });

  it('in the academy and in a pack: the club week, lighter, as before', async () => {
    expect((await missed(BOTH, 'light')).status).toBe(200);
    expect(stored(BOTH, NEXT)).toHaveLength(5);
  });
});
