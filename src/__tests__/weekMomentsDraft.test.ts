import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';
import { failingReads, filtersBy } from './helpers/failing-reads';

/**
 * The weekly moments' drafts are pre-written from the club's week as it is really stored:
 * `{ workouts: [...] }` or a list per pack, with km in distanceMinKm / distanceMaxKm. The
 * code read an array with `distanceKm`, so no draft ever got its km, count or session name.
 */
let trainees: string[] = [];
vi.mock('@/lib/academy/trainee-coaches', () => ({ traineeIdsOfCoach: async () => trainees }));
vi.mock('@/lib/push', () => ({ notifyAthletes: vi.fn() }));
const { coachWeek, managerBoard } = await import('@/lib/academy/week-moments-server');

const WEEK = '2026-12-20';
let db: ReturnType<typeof createMemoryDb>;
const run = (km: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }];
const WORKOUTS = [
  { dayOfWeek: 0, name: 'ראשון', distanceMinKm: 8, distanceMaxKm: 13, steps: run(8) },
  { dayOfWeek: 1, name: 'מנוחה', steps: [] },
  { dayOfWeek: 2, name: 'שלישי', workoutName: '6 × 1000', distanceMinKm: 12, distanceMaxKm: 12, steps: run(12) },
  { dayOfWeek: 3, name: 'ערב - אופציה', optional: true, distanceMinKm: 5, distanceMaxKm: 5, steps: run(5) },
  { dayOfWeek: 5, name: 'שישי', workoutName: 'ארוכה', distanceMinKm: 20, distanceMaxKm: 20, steps: run(20) },
];
const plan = (parsed_workouts: unknown, over: object = {}) => db.tables.weekly_plans.push({
  id: `p${db.tables.weekly_plans.length}`, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts, created_at: '2026-12-19T00:00:00Z', ...over,
});
const drafts = async () => {
  const { moments } = await coachWeek(db.client as never, 'coach', WEEK, '2026-12-19T10:00:00Z');
  return Object.fromEntries(moments.map((m) => [m.kind, m]));
};

beforeEach(() => {
  trainees = [];
  db = createMemoryDb({ schema: {
    academy_week_moments: ['id', 'week_start', 'kind', 'author_id', 'body', 'goals', 'notes', 'scheduled_at', 'sent_at'],
    academy_week_moment_receipts: ['moment_id', 'read_at'],
    athletes: ['id', 'name', 'role'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'created_at'],
  } });
});

describe('the drafts of a week', () => {
  it.each([
    ['one list', { workouts: WORKOUTS }],
    ['a list per pack', { group1: { workouts: [] }, group2: { workouts: WORKOUTS }, group3: { workouts: [] } }],
  ])('km, count and the quality sessions, from %s', async (_name, parsed) => {
    plan(parsed);
    const d = await drafts();
    // 10.5 + 12 + 20: the middle of a range, without the optional evening and the rest day.
    expect(d.plan.body).toContain('43 ק״מ, 3 אימונים');
    expect(d.plan.goals[0].text).toBe('3 מתוך 3 אימונים');
    expect(d.prep_tue.body).toBe('מחר 6 × 1000. ');
    expect(d.prep_fri.body).toBe('מחר ארוכה. ');
  });

  it('a week that reached only some watches is published too', async () => {
    plan({ workouts: WORKOUTS }, { status: 'partial' });
    expect((await drafts()).plan.body).toContain('43 ק״מ');
  });

  it("a draft week, and a trainee's own week, are not read", async () => {
    plan({ workouts: WORKOUTS }, { status: 'draft' });
    plan({ workouts: WORKOUTS }, { athlete_id: 'a' });
    const d = await drafts();
    expect(d.plan.body).not.toContain('ק״מ');
    expect(d.prep_tue.body).toBe('לקראת האיכות בשלישי: ');
  });
});

describe('a failed read is an error, not an empty week', () => {
  const NOW = '2026-12-20T10:00:00Z';
  const sent = () => {
    db.tables.academy_week_moments.push({ id: 'm1', week_start: WEEK, kind: 'plan', author_id: 'coach', body: 'x', goals: [], notes: {}, scheduled_at: null, sent_at: NOW });
    db.tables.academy_week_moment_receipts.push({ moment_id: 'm1', read_at: NOW }, { moment_id: 'm1', read_at: null });
    db.tables.athletes.push({ id: 'coach', name: 'Coach', role: 'academy_coach' });
    trainees = ['t1'];
  };

  it('the receipts: not "reached nobody"', async () => {
    sent();
    expect((await drafts()).plan).toMatchObject({ delivered: 2, read: 1 });
    const unread = failingReads(db.client, (t) => t === 'academy_week_moment_receipts');
    await expect(coachWeek(unread as never, 'coach', WEEK, NOW)).rejects.toMatchObject({ code: '57014' });
    await expect(managerBoard(unread as never, WEEK, NOW)).rejects.toMatchObject({ code: '57014' });
  });

  it("the manager's board: not an academy without coaches", async () => {
    sent();
    expect((await managerBoard(db.client as never, WEEK, NOW)).coaches).toMatchObject([{ id: 'coach', name: 'Coach' }]);
    for (const column of ['role', 'id']) {
      const unread = failingReads(db.client, (t, calls) => t === 'athletes' && filtersBy(calls, 'in', column));
      await expect(managerBoard(unread as never, WEEK, NOW)).rejects.toMatchObject({ code: '57014' });
    }
  });
});
