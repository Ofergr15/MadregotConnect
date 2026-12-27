import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * The club's week holds a session per pack ({ group1, group2, group3 }). The leader's home, the register and the weekly
 * summary read pack 1's for every pack: the leader of pack 2 saw another pack's workout as today's, or "no practice" on
 * a day only pack 1 rests, and then nobody was marked from the watch. The week page already read the pack's own.
 */

vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => { throw new Error('no chat here'); } }));
const { packRegister, packSession } = await import('@/lib/packs/server');
const { writePackWeekSummaries } = await import('@/lib/packs/week-summary-server');

const WEEK = '2026-12-20', TUE = '2026-12-22', WED = '2026-12-23';
const w = (dayOfWeek: number, workoutName: string) => ({ dayOfWeek, workoutName, steps: [] });
const PER_PACK = {
  group1: { workouts: [w(3, 'Pack 1 hills')] },
  group2: { workouts: [w(2, 'Pack 2 tempo'), w(3, 'Pack 2 easy')] },
  group3: { workouts: [w(2, 'Pack 3 strides')] },
};
const make = (parsed_workouts: unknown) => {
  const db = createMemoryDb({ schema: {
    groups: ['id', 'name', 'coach_id', 'pace_profile', 'created_at'],
    athletes: ['id', 'name', 'avatar_url', 'last_seen_at', 'status', 'group_id'],
    pack_week_summaries: ['pack_id', 'week_start', 'msg_by_day', 'items', 'attendance'],
    pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status', 'source', 'watch_note'],
    day_sessions: ['session_date', 'start_time', 'place', 'title', 'pack_paces', 'published_at'],
    weekly_plans: ['id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance'],
  } });
  db.tables.weekly_plans.push({ id: 'p', athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts, created_at: '2026-12-19T10:00:00Z' });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((name, i) => db.tables.groups.push(
    { id: `g${i + 1}`, name, coach_id: COACH_ID, pace_profile: { marathonGoal: name }, created_at: `2026-01-0${i + 1}` }));
  return db;
};
let db = make(PER_PACK);
beforeEach(() => { db = make(PER_PACK); });
const title = async (date: string, pack: number) => (await packSession(db.client as never, date, `g${pack}`))?.title ?? null;

describe("the pack's session is its own", () => {
  it('on a day pack 1 rests, packs 2 and 3 have theirs', async () => {
    expect([await title(TUE, 1), await title(TUE, 2), await title(TUE, 3)]).toEqual([null, 'Pack 2 tempo', 'Pack 3 strides']);
  });
  it('on a day all but pack 3 run, each has its own and pack 3 rests', async () => {
    expect([await title(WED, 1), await title(WED, 2), await title(WED, 3)]).toEqual(['Pack 1 hills', 'Pack 2 easy', null]);
  });
  it('one plan for the whole club: it is for everyone', async () => {
    db = make({ workouts: [w(2, 'Everyone')] });
    expect([await title(TUE, 1), await title(TUE, 3)]).toEqual(['Everyone', 'Everyone']);
  });
});

describe('attendance follows the same session', () => {
  const member = { athleteId: 'm1', name: 'Dana', avatarUrl: null, lastSeenAt: null };
  beforeEach(() => { db.tables.athlete_activities.push({ id: 'r1', athlete_id: 'm1', start_time: `${TUE}T05:40:00+00:00`, distance: 12_000 }); });

  it("the register of pack 2 is marked from the watch on pack 1's rest day", async () => {
    const r = await packRegister(db.client as never, 'g2', TUE, [member]);
    expect(r.session?.title).toBe('Pack 2 tempo');
    expect(r.rows[0]).toMatchObject({ athleteId: 'm1', status: 'present', source: 'watch' });
  });

  it('and so is its weekly summary', async () => {
    db.tables.athletes.push(
      { id: 'm1', name: 'Dana', status: 'active', group_id: 'g2' }, { id: 'm2', name: 'Noa', status: 'active', group_id: 'g2' });
    db.tables.pack_attendance.push({ pack_id: 'g2', session_date: TUE, athlete_id: 'm2', status: 'present', source: 'leader', watch_note: null });
    await writePackWeekSummaries(db.client as never, WEEK);
    expect(db.tables.pack_week_summaries[0]?.attendance).toEqual([{ date: TUE, present: 2, total: 2 }]);
  });
});
