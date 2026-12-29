import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// The morning sweep for a member in Israel, over both changes of the clock: which date is asked, and what is stored. Synthetic people only.
const getWellness = vi.fn(async (date: string) => (new Date().toISOString().slice(0, 10) < date ? { sleepSeconds: null, restingHr: null } : { sleepSeconds: 25000, restingHr: 48, sleepScore: 80 }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: class { getWellness(d: string) { return getWellness(d); } } }));
const { sweepWellness } = await import('@/lib/wellness/sweep');

afterEach(() => vi.useRealTimers());

it.each([
  ['the clock goes back', ['2026-10-24', '2026-10-25', '2026-10-26']],
  ['the clock goes forward', ['2027-03-25', '2027-03-26', '2027-03-27']],
])('%s: one new night a day, under the date it ended', async (_name, days) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  getWellness.mockClear();
  const db = createMemoryDb({
    schema: {
      athletes: ['id', 'garmin_auth', 'is_academy', 'status'],
      athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'sleep_score', 'fetched_at'],
    },
    unique: { athlete_wellness: [['athlete_id', 'date']] },
  });
  db.tables.athletes.push({ id: 'home', garmin_auth: 'x', is_academy: false, status: 'active' });
  const asked: string[][] = [];
  for (const day of days) {
    vi.setSystemTime(new Date(`${day}T05:40:00Z`));
    getWellness.mockClear();
    await sweepWellness(db.client as never);
    asked.push(getWellness.mock.calls.map(([d]) => d));
  }
  expect(asked[0]).toHaveLength(7);
  expect(asked.slice(1)).toEqual([[days[1]], [days[2]]]);
  const rows = db.tables.athlete_wellness.filter((r: any) => r.date >= days[0]).map(({ id: _id, created_at: _at, ...r }: any) => r);
  expect(rows).toEqual(days.map((d) => ({ athlete_id: 'home', date: d, sleep_seconds: 25000, resting_hr: 48, sleep_score: 80, fetched_at: `${d}T05:40:00.000Z` })));
});
