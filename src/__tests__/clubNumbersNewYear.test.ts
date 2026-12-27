import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { addDays, launchDateOf, runsFrom, sundayOf } from '@/lib/club-numbers/compute';
import { loadClubNumbers } from '@/lib/club-numbers/server';
import { israelToday } from '@/lib/utils';

/**
 * 22.12: the runs behind "מדרגות במספרים" were read from a week before 1 January, so on 1.1 every rolling figure restarted
 * from nothing: 8-week stability fell, and members who were off for two weeks read as never having synced. The whole
 * loader runs here on a fixed clock, Israel time, around the new year. Synthetic people only.
 */
const SCHEMA = {
  athletes: ['id', 'name', 'status', 'role', 'is_super_user', 'is_academy', 'academy_band_id', 'academy_joined_on', 'group_id', 'created_at', 'first_seen_at', 'last_seen_at', 'approved', 'garmin_auth', 'strava_auth', 'birth_date', 'gender', 'is_core_runner'],
  groups: ['id', 'name'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'activity_type', 'source'],
};
let mem = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
const LAUNCH = '2026-07-01';
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Runner ${id}`, status: 'active', role: 'runner', is_super_user: false, is_academy: false, academy_band_id: null, academy_joined_on: null, group_id: 'g1',
  created_at: `${LAUNCH}T10:00:00Z`, first_seen_at: `${LAUNCH}T11:00:00Z`, last_seen_at: '2027-02-15T00:00:00Z', approved: true, garmin_auth: 'enc:x', strava_auth: null,
  birth_date: null, gender: null, is_core_runner: false, ...over,
});
let n = 0;
let history: Array<Record<string, unknown> & { id: string; start_time: string }> = [];
const run = (athlete: string, date: string, km = 10) => history.push({
  id: `r${String(++n).padStart(6, '0')}`, athlete_id: athlete, start_time: `${date}T06:00:00+00:00`, distance: km * 1000, duration: km * 300, moving_duration: km * 300, activity_type: 'running',
});
/** Moves the clock: the runs up to that day in Israel are the ones in the table. */
const clock = (iso: string) => {
  vi.setSystemTime(new Date(iso));
  mem.tables.athlete_activities.splice(0, Infinity, ...history.filter((r) => r.start_time.slice(0, 10) <= israelToday()));
};
/** The numbers as loaded at an instant. The date is the loader's own default: today in Israel, not in UTC. */
const at = (iso: string) => { clock(iso); return loadClubNumbers(mem.client as never); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  mem = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
  n = 0;
  history = [];
  mem.tables.groups.push({ id: 'g1', name: 'Group 1' });
  mem.tables.athletes.push(person('steady'), person('paused'), person('old'), person('never'), person('boss', { role: 'admin', created_at: '2020-01-01T00:00:00Z' }));
  // steady: Sunday, Tuesday, Friday, every week from launch to mid February.
  for (let w = sundayOf(LAUNCH); w <= '2027-02-14'; w = addDays(w, 7)) for (const d of [0, 2, 5]) run('steady', addDays(w, d));
  run('paused', '2026-12-10'); // stopped two weeks before the year turned
  run('old', '2026-03-01');    // ran before the app launched, imported, and never since
});
afterEach(() => { vi.useRealTimers(); });

const CLOCKS: Array<[string, string, string]> = [
  ['31.12', '2026-12-31T10:00:00Z', '2026-12-31'],
  ['1.1, just after midnight in Israel (still 31.12 in UTC)', '2026-12-31T22:30:00Z', '2027-01-01'],
  ['7.1', '2027-01-07T10:00:00Z', '2027-01-07'],
  ['15.2', '2027-02-15T10:00:00Z', '2027-02-15'],
];

describe('club numbers around the new year', () => {
  it.each(CLOCKS)('%s: the rolling figures do not restart', async (_n, iso, today) => {
    const out = await at(iso);
    expect(out.today).toBe(today);
    const s = out.stability;
    const steady = s.runners.find((r) => r.id === 'steady')!;
    expect(steady.counts12).toEqual(Array(12).fill(3));
    expect(steady.runs8).toBe(24);
    expect([s.threePlusAll8, s.ran7of8]).toEqual([1, 1]);
    expect(out.attention.notStarted.map((p) => p.id)).toEqual(['never']);
    const core = out.core.suggested.find((r) => r.id === 'steady')!;
    expect(core).toMatchObject({ runs8: 24, avg4: 30 });
    expect(out.packs.share.find((r) => r.pack === 'דבוקה 1')!.km).toBeGreaterThanOrEqual(500); // 120 days, about 51 runs of 10 km
    // Growth goes back to launch in the new year too.
    expect(out.growth.weeklyKm[1]).toBe(30);
    expect(out.growth.weeklyKm.every((km) => km >= 30)).toBe(true);
  });

  // The app's רצי גרעין tab (released builds): the load and its "קפיצה" flag, the averages, the bars, the long run.
  it.each([...CLOCKS, ['22.1', '2027-01-22T10:00:00Z', '2027-01-22'] as [string, string, string]])('%s: a core runner with a steady routine reads steady, with no jump', async (_n, iso) => {
    mem.tables.athletes.push(person('squad', { is_core_runner: true }));
    for (const r of history.filter((x) => x.athlete_id === 'steady')) history.push({ ...r, id: `${r.id}s`, athlete_id: 'squad' });
    const out = await at(iso);
    expect(out.core.runners.map((r) => r.id)).toEqual(['squad']);
    expect(out.core.runners[0]).toMatchObject({
      load: { ratio: 1, state: 'normal' }, last7: 30, weekly28: 30, avg4: 30, km12: Array(12).fill(30), counts12: Array(12).fill(3),
      runs8: 24, weeks3plus8: 8, weeksRun8: 8, rec2: 30, prev6: 30, change: 0, cv: 0, teamHit: 8, teamOf: 8, long: { km: 10 },
    });
    expect(out.core.suggested.map((r) => r.id)).toEqual(['steady']);
    for (const id of ['squad', 'steady']) expect(out.attention.dropping.map((r) => r.id)).not.toContain(id);
  });

  it('the figures of the calendar year keep their meaning: they start again on 1.1', async () => {
    const dec = await at('2026-12-31T10:00:00Z');
    expect(dec.packs.months).toHaveLength(12);
    expect(dec.packs.packMonthKm['דבוקה 1'][2]).toBe(10); // the March run is in 2026
    const jan = await at('2026-12-31T22:30:00Z');
    expect(jan.packs.months).toEqual([1]);
    expect(jan.insights.runs).toBe(1); // steady ran on Friday 1.1; the week before is not counted
    expect(jan.stability.weeksSinceJan).toBe(0);
    const feb = await at('2027-02-15T10:00:00Z');
    expect(feb.packs.packMonthKm['דבוקה 1']).toHaveLength(2);
    expect(feb.stability).toMatchObject({ weeksSinceJan: 7, everyWeekSinceJan: 1 });
  });

  it('a failed look-up of older runs names nobody as never synced', async () => {
    const from = mem.client.from.bind(mem.client);
    const broken = { from: (t: string) => { const q = from(t) as unknown as { gt: () => never }; q.gt = () => { throw new Error('down'); }; return q; } };
    clock('2027-01-07T10:00:00Z');
    const out = await loadClubNumbers(broken as never);
    expect(out.stability.members).toBe(2);
    expect(out.attention.notStarted).toEqual([]);
  });
});

describe('runsFrom', () => {
  it('the earliest of a week before 1.1, 120 days back, and a week before launch', () => {
    expect(runsFrom('2026-12-31', '2026-07-01')).toBe('2025-12-25');
    expect(runsFrom('2027-01-01', '2026-10-01')).toBe('2026-09-03');
    expect(runsFrom('2027-01-07', '2026-12-20')).toBe('2026-09-09');
    expect(runsFrom('2027-01-01', '2026-07-01')).toBe('2026-06-24');
    expect(runsFrom('2027-11-01', '2027-06-01')).toBe('2026-12-25');
  });
  it('launch ignores admin and test accounts', () => {
    expect(launchDateOf([{ name: 'Test A', role: null, createdAt: '2020-01-01T00:00:00Z' }, { name: 'B', role: 'admin', createdAt: '2021-01-01T00:00:00Z' }, { name: 'C', role: 'runner', createdAt: '2026-07-01T00:00:00Z' }], '2026-12-31')).toBe('2026-07-01');
  });
});
