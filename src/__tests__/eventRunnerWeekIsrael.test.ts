import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { loadRunnerData } from '@/lib/events/runner-data';

/**
 * The runner's eight-week average is over the weeks that ended in Israel. On a UTC server, Monday 00:00 to 02:00 in Israel
 * is still Sunday: the week that had just ended was left out. Setting process.env.TZ puts this file in its own process.
 */
const mem = createMemoryDb({ schema: {
  athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'elevation_gain'],
} });
const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'UTC';
  mem.tables.athlete_activities.push({ id: 'r1', athlete_id: 'noa', activity_type: 'running', start_time: '2026-12-26T07:00:00Z', distance: 16000, duration: 4800 });
});
afterAll(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz; });

describe('the average of the eight weeks that ended, on a UTC server', () => {
  it.each([
    ['Sunday 23:59 in Israel: the week is not over', '2026-12-27T21:59:00Z', 0],
    ['Monday 00:30 in Israel, still Sunday in UTC', '2026-12-27T22:30:00Z', 2],
    ['Monday morning', '2026-12-28T08:00:00Z', 2],
  ])('%s', async (_n, iso, avg) => {
    expect(new Date(iso).getTimezoneOffset()).toBe(0);
    expect((await loadRunnerData(mem.client as never, ['noa'], new Date(iso))).get('noa')?.avgWeeklyKm8w).toBe(avg);
  });
});
