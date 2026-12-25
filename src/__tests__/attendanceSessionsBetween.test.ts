import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/** sessionsBetween (GET /api/attendance/real): who said they'd come is every answer, or a failure — never a short or empty list. */

vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller: { isSuperUser: false, isStaff: true, athleteId: 'coach' } }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { GET } = await import('@/app/api/attendance/real/route');
const { sessionsBetween } = await import('@/lib/attendance/real-server');
const { week } = await import('@/components/attendance/model');

const REST = {
  athletes: ['id', 'name', 'avatar_url', 'group_id', 'is_academy', 'status', 'approved'],
  groups: ['id', 'name'],
  practice_presence: ['id', 'athlete_id', 'week_start', 'day', 'group_label', 'present', 'marked_by', 'marked_at'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'route_preview', 'distance'],
};
const RSVP = { workout_attendance: ['id', 'athlete_id', 'week_start_date', 'day_of_week', 'attending'] };
// Friday 25.12.2026, the day after "today".
const read = () => sessionsBetween(db.client as never, '2026-12-25', '2026-12-25', '2026-12-24');
const get = () => GET(new Request('http://x/api/attendance/real?from=2026-12-25&to=2026-12-25'));

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('who said they would come', () => {
  it('more answers than one database page: all of them', async () => {
    db = createMemoryDb({ schema: { ...REST, ...RSVP }, maxRows: 1000 });
    for (let i = 0; i < 1205; i++) {
      db.tables.workout_attendance.push({ id: uid(), athlete_id: `a${i}`, week_start_date: '2026-12-20', day_of_week: 5, attending: true });
    }
    const [day] = await read();
    expect(day.said).toHaveLength(1205);
  });

  it('who said "not this time" is apart from who did not answer', async () => {
    db = createMemoryDb({ schema: { ...REST, ...RSVP } });
    for (const [athlete_id, attending] of [['yes', true], ['no', false]] as const) {
      db.tables.workout_attendance.push({ id: uid(), athlete_id, week_start_date: '2026-12-20', day_of_week: 5, attending });
    }
    const day = (await (await get()).json()).days[0];
    expect(day.said).toEqual(['yes']);
    expect(day.saidNo).toEqual(['no']);
  });

  it('the answers cannot be read: it throws, and the route answers 500, not zero', async () => {
    db = createMemoryDb({ schema: REST });
    await expect(read()).rejects.toBeTruthy();
    const r = await get();
    expect(r.status).toBe(500);
    expect((await r.json()).days).toBeUndefined();
  });

  it('nobody said yes: an empty list, 200', async () => {
    db = createMemoryDb({ schema: { ...REST, ...RSVP } });
    const r = await get();
    expect(r.status).toBe(200);
    expect((await r.json()).days[0].said).toEqual([]);
  });
});

describe('who ran that morning', () => {
  const NO_RUNS = { athletes: REST.athletes, groups: REST.groups, practice_presence: REST.practice_presence };
  // Tuesday 22.12.2026, held.
  const held = () => sessionsBetween(db.client as never, '2026-12-22', '2026-12-22', '2026-12-24');
  const said = () => db.tables.workout_attendance.push({ id: uid(), athlete_id: 'a1', week_start_date: '2026-12-20', day_of_week: 2, attending: true });

  it('the runs cannot be read: the day says so and keeps the answers', async () => {
    db = createMemoryDb({ schema: { ...NO_RUNS, ...RSVP } });
    said();
    expect(await held()).toEqual([{ date: '2026-12-22', held: true, groups: [], came: [], said: ['a1'], saidNo: [], runsMissing: true }]);
    const r = await GET(new Request('http://x/api/attendance/real?from=2026-12-22&to=2026-12-22'));
    expect(r.status).toBe(200);
  });

  it('read, and nobody ran together: no flag', async () => {
    db = createMemoryDb({ schema: { ...REST, ...RSVP } });
    said();
    expect(await held()).toEqual([{ date: '2026-12-22', held: true, groups: [], came: [], said: ['a1'], saidNo: [] }]);
  });

  it('the week: an unread day is listed, is in no average, and nobody is called absent', () => {
    const came = (date: string, ...ids: string[]) => ({ date, held: true, groups: [ids], came: ids, said: [] });
    const days = [came('2026-12-08', 'a', 'b'), came('2026-12-11', 'a', 'b'), came('2026-12-15', 'a', 'b'), came('2026-12-22', 'b', 'c')];
    const P = (id: string) => ({ id, name: id, avatarUrl: null, pack: 1, academy: false, active: true });
    const data = { today: '2026-12-24', days, people: { a: P('a'), b: P('b'), c: P('c') }, sizes: { 1: 3, 2: 0, 3: 0, academy: 0 } };
    expect(week(data).missing).toEqual([{ id: 'a', n: 3 }]);
    const w = week({ ...data, days: [...days, { date: '2026-12-18', held: true, groups: [], came: [], said: ['a'], runsMissing: true as const }] });
    expect(w.unread.map((d) => d.date)).toEqual(['2026-12-18']);
    expect(w.missing).toEqual([]);
    expect(w.average).toBe(2);
  });
});
