import { describe, it, expect } from 'vitest';
import { fetchWeeklyVolume, weekAxis } from '@/lib/athletes/weekly-volume';

/**
 * The paged read and the generated axis TOGETHER, against a fake that behaves like
 * PostgREST where it matters. weeklyVolume.test.ts pins the bucketing with a fake that
 * ignores filters and ordering; this one enforces them, because each is a way to get a
 * plausible wrong kilometre total with no error:
 *
 *  - a response never holds more than 1000 rows, and the cut is reported as success;
 *  - a select with no `.order()` comes back in a different order on every request, so
 *    its pages are not a partition;
 *  - `.in()` and `.gte()` really filter.
 *
 * There is no `rpc` on the fake, so every call takes the paged path.
 */

const DB_MAX_ROWS = 1000;

type Row = {
  id: number;
  athlete_id: string;
  start_time: string;
  distance: number;
  duration: number;
  activity_type: string;
  elevation_gain: number;
};

/** `failAt`: fail the page that starts at this offset. */
function fakeDb(rows: Row[], failAt?: number) {
  const ranges: [number, number][] = [];
  let requests = 0;
  const db = {
    from: (table: string) => {
      expect(table).toBe('athlete_activities');
      let data = [...rows];
      let order: keyof Row | null = null;
      let window: [number, number] = [0, Infinity];
      const query = {
        select: () => query,
        returns: () => query,
        in: (col: keyof Row, values: unknown[]) => { data = data.filter((r) => values.includes(r[col])); return query; },
        gte: (col: keyof Row, min: string) => { data = data.filter((r) => String(r[col]) >= min); return query; },
        order: (col: keyof Row) => { order = col; return query; },
        range: (from: number, to: number) => { window = [from, to]; ranges.push(window); return query; },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
          const request = requests++;
          const [from, to] = window;
          if (from === failAt) {
            return Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(resolve, reject);
          }
          const key = order;
          const sorted = key
            ? [...data].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0))
            // No order asked for: rotate by a different amount on each request.
            : data.map((_, i) => data[(i + request * 137) % data.length]);
          const page = sorted.slice(from, Math.min(to + 1, from + DB_MAX_ROWS));
          return Promise.resolve({ data: page, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  return { db: db as unknown as Parameters<typeof fetchWeeklyVolume>[0], ranges };
}

const CURRENT_WEEK = '2026-09-07';

/** `count` 1 km runs in the week starting `weekStart`, spread over its seven days. */
function weekOfRuns(athleteId: string, weekStart: string, count: number): Omit<Row, 'id'>[] {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(`${weekStart}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + (i % 7));
    return {
      athlete_id: athleteId,
      start_time: `${day.toISOString().slice(0, 10)}T06:00:00+00:00`,
      distance: 1000,
      duration: 300,
      activity_type: 'running',
      elevation_gain: 2,
    };
  });
}

const withIds = (rows: Omit<Row, 'id'>[]): Row[] => rows.map((r, i) => ({ ...r, id: i + 1 }));

describe('fetchWeeklyVolume: paging past the 1000-row cap', () => {
  it('keeps every week when they are spread over several pages', async () => {
    // Ids run oldest to newest, so a read that stopped at the cap would lose the LATEST weeks.
    const counts = [700, 650, 600, 550];
    const axis = weekAxis(CURRENT_WEEK, 4);
    const { db } = fakeDb(withIds(axis.flatMap((w, i) => weekOfRuns('a1', w, counts[i]))));

    const { weeks, byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks: 4, currentWeekStart: CURRENT_WEEK });

    expect(weeks).toEqual(axis);
    expect(byAthlete.get('a1')).toEqual(axis.map((weekStart, i) => ({
      weekStart, runs: counts[i], meters: counts[i] * 1000, seconds: counts[i] * 300, climbM: counts[i] * 2,
    })));
  });

  it('counts an athlete whose runs all sit past row 1000', async () => {
    // A capped read shows a2 as resting. Other athletes and older runs stay out.
    const { db } = fakeDb(withIds([
      ...weekOfRuns('a1', '2026-08-31', 1100),
      ...weekOfRuns('stranger', '2026-08-31', 400),
      ...weekOfRuns('a1', '2026-06-01', 300), // before the axis
      ...weekOfRuns('a2', '2026-09-07', 900),
      ...weekOfRuns('a1', '2026-09-07', 50),
    ]));

    const { byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1', 'a2'], weeks: 2, currentWeekStart: CURRENT_WEEK });

    expect([...byAthlete.keys()]).toEqual(['a1', 'a2']);
    expect(byAthlete.get('a1')!.map((b) => b.runs)).toEqual([1100, 50]);
    expect(byAthlete.get('a2')!.map((b) => b.runs)).toEqual([0, 900]);
  });

  it.each([
    [999, 1],
    [1000, 9], // a full first page is not proof of the end, so the next wave goes out
    [1001, 9],
    [9000, 17], // the first wave came back full too
    [9001, 17],
  ])('reads all %i rows, in %i requests', async (total, requests) => {
    const { db, ranges } = fakeDb(withIds(weekOfRuns('a1', CURRENT_WEEK, total)));
    const { byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks: 1, currentWeekStart: CURRENT_WEEK });

    expect(byAthlete.get('a1')![0].runs).toBe(total);
    expect(ranges).toEqual(Array.from({ length: requests }, (_, i) => [i * 1000, i * 1000 + 999]));
  });

  it.each([0, 1000])('rejects when the page at row %i fails, rather than returning a short total', async (failAt) => {
    const { db } = fakeDb(withIds(weekOfRuns('a1', CURRENT_WEEK, 1500)), failAt);
    await expect(fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks: 1, currentWeekStart: CURRENT_WEEK }))
      .rejects.toMatchObject({ code: '57014' });
  });
});

describe('fetchWeeklyVolume: the axis is generated, not collected', () => {
  it('keeps a rest week between two busy ones as a zero column, across a page boundary', async () => {
    const { db } = fakeDb(withIds([
      ...weekOfRuns('a1', '2026-08-17', 1000),
      // 2026-08-24: nobody ran at all, so no row anywhere names this week
      ...weekOfRuns('a1', '2026-08-31', 600),
      ...weekOfRuns('a1', '2026-09-07', 20),
    ]));

    const { weeks, byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks: 4, currentWeekStart: CURRENT_WEEK });

    expect(weeks).toEqual(['2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07']);
    expect(byAthlete.get('a1')!.map((b) => b.runs)).toEqual([1000, 0, 600, 20]);
    expect(byAthlete.get('a1')![1]).toEqual({ weekStart: '2026-08-24', meters: 0, runs: 0, seconds: 0, climbM: 0 });
  });

  it('keeps rest weeks at both ends, including the week we are standing in', async () => {
    const { db } = fakeDb(withIds(weekOfRuns('a1', '2026-08-24', 3)));
    const { weeks, byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks: 4, currentWeekStart: CURRENT_WEEK });
    expect(weeks).toHaveLength(4);
    expect(byAthlete.get('a1')!.map((b) => b.runs)).toEqual([0, 3, 0, 0]);
  });

  it('draws the full axis when there are no activities at all', async () => {
    const { db } = fakeDb([]);
    const { weeks, byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1', 'a2'], weeks: 8, currentWeekStart: CURRENT_WEEK });
    expect(weeks).toEqual(weekAxis(CURRENT_WEEK, 8));
    for (const id of ['a1', 'a2']) {
      expect(byAthlete.get(id)!.map((b) => b.weekStart)).toEqual(weeks);
      expect(byAthlete.get(id)!.every((b) => b.runs === 0 && b.meters === 0)).toBe(true);
    }
  });

  it('keeps the rest week on a Sunday-anchored axis too', async () => {
    const { db } = fakeDb(withIds([
      ...weekOfRuns('a1', '2026-08-23', 4),
      ...weekOfRuns('a1', '2026-09-06', 7),
    ]));
    const { weeks, byAthlete } = await fetchWeeklyVolume(db, {
      athleteIds: ['a1'], weeks: 3, currentWeekStart: '2026-09-06', startDay: 0,
    });
    expect(weeks).toEqual(['2026-08-23', '2026-08-30', '2026-09-06']);
    expect(byAthlete.get('a1')!.map((b) => b.runs)).toEqual([4, 0, 7]);
  });
});
