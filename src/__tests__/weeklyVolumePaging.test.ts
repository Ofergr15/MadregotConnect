import { afterEach, describe, it, expect } from 'vitest';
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

  it('keeps reading when the whole first page is rides, which are dropped only after paging', async () => {
    // "Full page" must be judged on the raw rows: judged on the runs, page 0 looks empty.
    const rides = weekOfRuns('a1', CURRENT_WEEK, 1000).map((r) => ({ ...r, activity_type: 'cycling' }));
    const { db } = fakeDb(withIds([...rides, ...weekOfRuns('a1', CURRENT_WEEK, 5)]));
    const { byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks: 1, currentWeekStart: CURRENT_WEEK });
    expect(byAthlete.get('a1')![0]).toMatchObject({ runs: 5, meters: 5000 });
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

  it('shows one athlete resting in a week their teammate ran, and a week of rides as rest', async () => {
    const { db } = fakeDb(withIds([
      ...weekOfRuns('a1', '2026-08-24', 3),
      ...weekOfRuns('a2', '2026-08-24', 4),
      ...weekOfRuns('a2', '2026-08-31', 1200),
      ...weekOfRuns('a1', '2026-08-31', 6).map((r) => ({ ...r, activity_type: 'cycling' })),
      ...weekOfRuns('a1', '2026-09-07', 2),
    ]));
    const { byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1', 'a2'], weeks: 3, currentWeekStart: CURRENT_WEEK });
    expect(byAthlete.get('a1')!.map((b) => b.runs)).toEqual([3, 0, 2]);
    expect(byAthlete.get('a2')!.map((b) => b.runs)).toEqual([4, 1200, 0]);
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

describe('fetchWeeklyVolume: the anchor boundary', () => {
  const originalTZ = process.env.TZ;
  afterEach(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  /** One run of `km` at a wall-clock time, as the timestamptz column returns it. */
  const at = (wallClock: string, km: number): Omit<Row, 'id'> => ({
    athlete_id: 'a1', start_time: `${wallClock}+00:00`, distance: km * 1000, duration: km * 300,
    activity_type: 'running', elevation_gain: 0,
  });
  /** The series as [week, km] pairs. */
  const kmByWeek = async (rows: Omit<Row, 'id'>[], weeks: number, currentWeekStart: string, startDay?: 0 | 1) => {
    const { db } = fakeDb(withIds(rows));
    const { byAthlete } = await fetchWeeklyVolume(db, { athleteIds: ['a1'], weeks, currentWeekStart, startDay });
    return byAthlete.get('a1')!.map((b) => [b.weekStart, b.meters / 1000]);
  };

  // Distances are powers of two, so each total names exactly the runs in it.

  it('splits a weekend at Sunday|Monday midnight by default, and at Saturday|Sunday on a Sunday week', async () => {
    const weekend = [
      at('2026-09-05T23:59:59', 1), // last second of Saturday
      at('2026-09-06T00:00:00', 2), // first second of Sunday
      at('2026-09-06T23:59:59', 4), // last second of Sunday
      at('2026-09-07T00:00:00', 8), // first second of Monday
    ];
    expect(await kmByWeek(weekend, 2, '2026-09-07')).toEqual([['2026-08-31', 7], ['2026-09-07', 8]]);
    expect(await kmByWeek(weekend, 2, '2026-09-06', 0)).toEqual([['2026-08-30', 1], ['2026-09-06', 14]]);
  });

  it('starts the first column and ends the last one exactly at midnight', async () => {
    expect(await kmByWeek([
      at('2026-08-30T23:59:59', 1), // the second before the axis
      at('2026-08-31T00:00:00', 2),
      at('2026-09-13T23:59:59', 4),
      at('2026-09-14T00:00:00', 8), // the second after it
    ], 2, '2026-09-07')).toEqual([['2026-08-31', 2], ['2026-09-07', 4]]);
  });

  it('keeps a week that spans New Year in one column', async () => {
    expect(await kmByWeek([
      at('2026-12-27T12:00:00', 1),
      at('2026-12-31T18:00:00', 2),
      at('2027-01-01T08:00:00', 4),
      at('2027-01-04T06:00:00', 8),
    ], 3, '2027-01-04')).toEqual([['2026-12-21', 1], ['2026-12-28', 6], ['2027-01-04', 8]]);
  });

  it.each(['UTC', 'Asia/Jerusalem', 'America/Los_Angeles', 'Pacific/Auckland'])(
    'draws the same columns on a server in %s, across both Israeli clock changes',
    async (tz) => {
      process.env.TZ = tz;
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz); // the zone really moved

      // Israel's clocks go forward on Friday 2026-03-27 and back on Sunday 2026-10-25.
      expect(await kmByWeek([
        at('2026-03-29T23:30:00', 1),
        at('2026-03-30T00:30:00', 2),
      ], 3, '2026-03-30')).toEqual([['2026-03-16', 0], ['2026-03-23', 1], ['2026-03-30', 2]]);
      expect(await kmByWeek([
        at('2026-10-25T23:30:00', 1),
        at('2026-10-26T00:30:00', 2),
      ], 3, '2026-10-26')).toEqual([['2026-10-12', 0], ['2026-10-19', 1], ['2026-10-26', 2]]);
    },
  );
});
