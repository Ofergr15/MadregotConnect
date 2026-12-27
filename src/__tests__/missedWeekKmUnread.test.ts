import { beforeEach, expect, it, vi } from 'vitest';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';

/** The km of a missed week come from two plans. One that was not read is said, and is never "an empty week". */

vi.mock('@/lib/academy/book-server', async (o) => ({ ...(await o<object>()), loadTrainees: async () => [{ id: 't1', name: 'A', isAcademy: true, active: true }] }));
vi.mock('@/lib/academy/pace-update-work', async (o) => ({ ...(await o<object>()), loadOpenPaceUpdates: async () => [] }));
vi.mock('@/lib/academy/coach-tools-server', async (o) => ({
  ...(await o<object>()),
  loadTestBasis: async () => ({ t1: { testDate: '2026-09-16', thresholdSec: 268 } }),
  loadDecisions: async () => ({ stored: true, rows: [] }),
  loadNotes: async () => ({}),
  loadEvidence: async () => ({ t1: {
    weeks: [{ weekStart: MISSED, sessions: ['2026-10-12', '2026-10-14'].map((date) => ({ date, color: 'red', isLong: false, excused: false })) }],
    paceSessions: [],
  } }),
}));
const MISSED = '2026-10-11', TARGET = '2026-10-18';
const { buildCoachTools } = await import('@/lib/academy/coach-tools-build');
const { COACH_ID } = await import('@/lib/constants');

const db = createMemoryDb({ schema: { weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'] } });
const plan = (week: string, m: number) => db.tables.weekly_plans.push({
  id: week, coach_id: COACH_ID, athlete_id: 't1', week_start_date: week, status: 'pushed', created_at: week,
  parsed_workouts: { workouts: [1, 3].map((dayOfWeek) => ({ dayOfWeek, name: 'x', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' }] })) },
});
/** `alone`: only the reads that ask about this one week for the missed-week card fail, not the empty-next-week ones before them. */
const ask = async (down: string | null) => {
  let seen = 0;
  const first = down === TARGET ? 1 : 0;   // the target is this week, which the page reads once before
  const t = await buildCoachTools(failingReads(db.client as never, (table, calls) => table === 'weekly_plans'
    && filtersBy(calls, 'eq', 'week_start_date') && calls.some(([, a]) => a[1] === down) && seen++ >= first) as never, ['t1'], { now: new Date('2026-10-19T09:00:00+03:00') });
  return { missing: t.missing, km: t.missed[0] };
};

beforeEach(() => {
  db.tables.weekly_plans.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('both read: the km, and nothing is said; an empty week is empty', async () => {
  plan(MISSED, 6000);
  const { missing, km } = await ask(null);
  expect(km).toMatchObject({ weekStart: MISSED, targetWeek: TARGET, targetKm: null, missedKm: 12 });
  expect(km.lightKm).toBeGreaterThan(0);
  expect(km).not.toHaveProperty('kmUnread');
  expect(missing).toBeUndefined();
});

it('the missed week was not read: said, and the other km stand', async () => {
  plan(MISSED, 6000); plan(TARGET, 5000);
  const { missing, km } = await ask(MISSED);
  expect(km).toMatchObject({ targetKm: 10, missedKm: null, kmUnread: true });
  expect(km.lightKm).toBeGreaterThan(0);
  expect(missing).toEqual(['weeks']);
});

it('the target week was not read: said, and the light week is not made of the missed one', async () => {
  plan(MISSED, 6000); plan(TARGET, 5000);
  const { missing, km } = await ask(TARGET);
  expect(km).toMatchObject({ targetKm: null, lightKm: null, missedKm: 12, kmUnread: true });
  expect(missing).toEqual(['weeks']);
});
