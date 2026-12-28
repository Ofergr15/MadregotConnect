import { beforeEach, describe, expect, it, vi } from 'vitest';

/** loadEvidence: which days of a trainee's weeks the "missed week" decision may count. */

let athlete: Record<string, unknown> | null = null;
let athletesError: { code: string; message: string } | null = null;
const WEEK = '2026-10-11';
/** More of the trainees' rows, beside the week their coach planned. */
let beside: object[] = [];
const from = (t: string) => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'in', 'gte', 'lte', 'eq', 'order', 'range']) q[m] = () => q;
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve(t === 'weekly_plans'
    ? { data: [{ id: 'p', athlete_id: 't1', week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: [] } }, ...beside], error: null }
    : { data: athlete && !athletesError ? [athlete] : null, error: athletesError }).then(ok);
  return q;
};
const db = { from } as never;

let optional: string[] = [];
const row = (date: string) => ({
  date, name: 'קל', completed: false, actual: null,
  distance: { plannedMin: 8000, plannedMax: 8000, actual: null }, duration: { planned: 2640, actual: null, estimated: true },
  detail: { workout: { steps: [], ...(optional.includes(date) ? { optional: true } : {}) } },
});
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: async ({ weekStart }: { weekStart: string }) => ({
    athletes: weekStart === WEEK ? [{ athleteId: 't1', name: 'א', week: { workouts: ['2026-10-11', '2026-10-12', '2026-10-14'].map(row) } }] : [],
  }),
}));

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-16T09:00:00Z'));
const { loadEvidence } = await import('@/lib/academy/coach-tools-server');
const { detectMissed } = await import('@/lib/academy/coach-tools');
const weeks = async () => (await loadEvidence(db, ['t1'], { t1: 250 }, '2026-10-16')).t1.weeks;

beforeEach(() => {
  beside = [];
  optional = [];
  athletesError = null;
  athlete = { id: 't1', academy_joined_on: '2026-01-01', garmin_auth: true, strava_auth: false, garmin_last_sync_at: '2026-10-16T06:00:00Z' };
});

it('a race by hand that cannot be told apart is no part of this: the weeks are not called unread for everybody', async () => {
  beside = [{ id: 'race', athlete_id: 't2', week_start_date: WEEK, status: 'draft', parsed_workouts: { manual: true, workouts: [{ dayOfWeek: 2 }] } }];
  const unread = vi.fn();
  const got = await loadEvidence(db, ['t1', 't2'], { t1: 250, t2: null }, '2026-10-16', unread);
  expect(unread).not.toHaveBeenCalled();
  expect(got.t1.weeks).toHaveLength(1);
});

describe('days that can be missed', () => {
  it('a working watch: three days not run are three missed', async () => {
    expect(detectMissed(await weeks(), '2026-10-16')).toMatchObject({ missed: 3, planned: 3 });
  });

  it('days after the watch stopped sending are not missed', async () => {
    athlete = { ...athlete, garmin_last_sync_at: '2026-10-12T06:00:00Z' };
    expect((await weeks())[0].sessions.map(s => s.color)).toEqual(['red', 'grey', 'grey']);
    expect(detectMissed(await weeks(), '2026-10-16')).toBeNull();
  });

  it('an optional workout is not missed and not counted as planned', async () => {
    optional = ['2026-10-12'];
    expect(detectMissed(await weeks(), '2026-10-16')).toMatchObject({ missed: 2, planned: 2 });
  });

  it('days before joining are not missed', async () => {
    athlete = { ...athlete, academy_joined_on: '2026-10-13' };
    expect(detectMissed(await weeks(), '2026-10-16')).toBeNull();
  });

  it('a failed read of the watch state grades as before', async () => {
    athletesError = { code: 'XX000', message: 'down' };
    expect(detectMissed(await weeks(), '2026-10-16')).toMatchObject({ missed: 3 });
  });
});
