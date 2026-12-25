import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The pack's weekly summary is written once, on Sunday 07:00, and kept. It counted stored marks only, and until the
 * same fix the register stored only the marks by hand: a practice of 13 on the watch and one by hand was kept as 1.
 * Now it counts a saved practice the way the pack page shows it.
 */

vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => { throw new Error('no chat here'); } }));
vi.mock('@/lib/packs/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/packs/server')>()),
  packMembers: async () => members,
}));
const { writePackWeekSummaries } = await import('@/lib/packs/week-summary-server');

const WEEK = '2026-12-20', TUE = '2026-12-22', FRI = '2026-12-25';
const members = Array.from({ length: 14 }, (_, i) => ({ athleteId: `m${i + 1}`, name: `M${i + 1}`, avatarUrl: null }));
const make = () => createMemoryDb({ schema: {
  groups: ['id', 'name'],
  pack_week_summaries: ['pack_id', 'week_start', 'msg_by_day', 'items', 'attendance'],
  pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status', 'source', 'watch_note', 'marked_by', 'marked_at'],
  day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
  weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance'],
} });
let db = make();
const hand = (n: number, status: string, date = TUE) => db.tables.pack_attendance.push({ pack_id: 'p', session_date: date, athlete_id: `m${n}`, status, source: 'leader', watch_note: null });
const watch = (n: number, date = TUE, time = '05:40') => db.tables.athlete_activities.push({ id: `${date}-${n}`, athlete_id: `m${n}`, start_time: `${date}T${time}:00+00:00`, distance: 12_000 });
const summary = async () => { await writePackWeekSummaries(db.client as never, WEEK); return db.tables.pack_week_summaries[0]?.attendance; };

beforeEach(() => {
  db = make();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.groups.push({ id: 'p', name: 'Group 1' });
  for (const d of [TUE, FRI]) db.tables.day_sessions.push({ session_date: d, start_time: '05:30', place: null, title: 'Tempo', pack_paces: [], published_at: '2026-12-20T00:00:00Z' });
});

describe('the weekly summary counts hand and watch together', () => {
  it('14 in the pack, 13 on the watch and the last one marked by hand: 14 of 14, or 13 when the mark says no', async () => {
    for (let n = 1; n <= 13; n += 1) { watch(n); watch(n, FRI); }
    hand(14, 'present'); hand(14, 'absent', FRI);
    expect(await summary()).toEqual([{ date: TUE, present: 14, total: 14 }, { date: FRI, present: 13, total: 14 }]);
  });

  it('a correction by hand wins over the watch, for that person only', async () => {
    for (let n = 1; n <= 14; n += 1) watch(n);
    hand(3, 'absent');
    expect(await summary()).toEqual([{ date: TUE, present: 13, total: 14 }]);
  });

  it('a run at another hour is not the practice, and a practice nobody saved is not in the summary', async () => {
    watch(1, TUE, '18:00'); watch(2); hand(14, 'absent'); watch(4, FRI);
    expect(await summary()).toEqual([{ date: TUE, present: 1, total: 14 }]);
  });

  it('runs that could not be read: nothing is kept, so the next run of the hour writes the right count', async () => {
    for (let n = 1; n <= 13; n += 1) watch(n);
    hand(14, 'present');
    const from = db.client.from;
    db.client.from = ((t: string) => from.call(db.client, t === 'athlete_activities' ? 'not_there' : t)) as typeof from;
    expect(await summary()).toBeUndefined();
    db.client.from = from;
    expect(await summary()).toEqual([{ date: TUE, present: 14, total: 14 }]);
  });
});
