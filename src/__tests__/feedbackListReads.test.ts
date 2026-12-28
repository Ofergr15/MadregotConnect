import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * GET /api/workout-feedback?list=1. "Who has not answered" was empty when the runs could not be read, and the app says
 * "everybody answered" for an empty list; both app versions show a failure only for an answer that is not a success. And
 * the newest 300 answers were taken before the list was narrowed to the caller's own. Synthetic people only.
 */
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
let db: ReturnType<typeof createMemoryDb>;
let fail: (q: { table: string; columns?: string; filters: string[] }) => boolean = () => false;
let asked = 0;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller }), requireCallerForAthlete: async () => ({ denied: null, caller }) }));
const { GET } = await import('@/app/api/workout-feedback/route');
const { COACH_ID } = await import('@/lib/constants');
const list = () => GET(new Request('http://x/api/workout-feedback?list=1&days=30'));

const COACH = 'coach'; const MINE = 'mine';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const club = { athleteId: 'admin', role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: false };
const academyCoach = { athleteId: COACH, role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fail = () => false; asked = 0; caller = club;
  db = createMemoryDb({
    schema: {
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'created_at', 'athlete_last_read_at', 'coach_last_read_at'],
      workout_feedback_messages: ['id', 'feedback_id', 'sender_athlete_id', 'body', 'created_at'],
      athletes: ['id', 'name', 'avatar_url', 'group_id', 'status', 'approved', 'coach_id', 'academy_coach_id', 'is_academy', 'role', 'extra_roles', 'email', 'is_super_user'],
      groups: ['id', 'name'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time'],
    },
    fail: (q) => (q.op === 'select' && fail(q) ? TIMEOUT : null),
  });
  for (const id of [MINE, 'other']) {
    db.tables.athletes.push({ id, name: id, status: 'active', coach_id: COACH_ID, academy_coach_id: id === MINE ? COACH : null, is_academy: id === MINE, role: 'runner' });
    db.tables.athlete_activities.push({ id: `run-${id}`, athlete_id: id, garmin_activity_id: id === MINE ? 1 : 2, distance: 5000, start_time: ago(60) });
  }
});

describe('who has not answered', () => {
  it('read: the names, as before', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect((await res.json()).missing.map((m: { athleteId: string }) => m.athleteId).sort()).toEqual([MINE, 'other']);
  });

  it.each<[string, typeof fail]>([
    ['the runs', (q) => q.table === 'athlete_activities' && q.filters.some((f) => f.startsWith('distance='))],
    ['the active runners', (q) => q.table === 'athletes' && q.filters.includes('status=eq.active')],
  ])('%s could not be read: a failure, not "everybody answered"', async (_what, bad) => {
    fail = bad;
    expect((await list()).status).toBe(500);
  });

  it('a read that fails once is asked again, so one bad moment does not take the list away', async () => {
    fail = (q) => q.table === 'athlete_activities' && q.filters.some((f) => f.startsWith('distance=')) && ++asked === 1;
    const res = await list();
    expect(res.status).toBe(200);
    expect((await res.json()).missing).toHaveLength(2);
  });

  it('whose the trainees are could not be read: a failure for their coach, not an empty list', async () => {
    caller = academyCoach;
    fail = (q) => q.table === 'academy_trainee_coaches';
    expect((await list()).status).toBe(500);
  });
});

describe('the reply threads', () => {
  const answered = () => {
    db.tables.workout_feedback.push({ id: 'f1', athlete_id: MINE, garmin_activity_id: 1, wants_feedback: true, created_at: ago(50) });
    db.tables.workout_feedback_messages.push({ id: 'm1', feedback_id: 'f1', sender_athlete_id: 'admin', body: 'x', created_at: ago(40) });
  };
  it('could not be read: a failure, not a runner who waits again, and nothing is marked as read', async () => {
    answered(); fail = (q) => q.table === 'workout_feedback_messages';
    expect((await list()).status).toBe(500);
    expect(db.tables.workout_feedback[0].coach_last_read_at ?? null).toBeNull();
  });
  it('failed once: asked again, and the answer is there', async () => {
    answered(); fail = (q) => q.table === 'workout_feedback_messages' && ++asked === 1;
    const j = await (await list()).json();
    expect(j.items[0].messages).toMatchObject([{ fromStaff: true }]);
  });
});

describe('the newest 300 are the caller\'s own', () => {
  const answers = (athlete: string, n: number, from: number) => {
    for (let i = 0; i < n; i++) db.tables.workout_feedback.push({ id: `${athlete}-${i}`, athlete_id: athlete, garmin_activity_id: 1000 + i, feel: 3, created_at: ago(from + i) });
  };

  it('an academy coach sees a trainee\'s answer older than 300 of the club\'s', async () => {
    answers('other', 320, 1); answers(MINE, 2, 2000);
    caller = academyCoach;
    const j = await (await list()).json();
    expect(j.items.map((i: { id: string }) => i.id)).toEqual([`${MINE}-0`, `${MINE}-1`]);
    expect(j.counts.total).toBe(2);
  });

  it('club staff: the club\'s newest 300, as before', async () => {
    answers('other', 320, 1); answers(MINE, 2, 2000);
    expect((await (await list()).json()).items).toHaveLength(300);
  });

  it('older answers are left out: the list says so, and whoever is among them does not read as not having answered', async () => {
    answers('other', 320, 1); answers(MINE, 2, 2000);
    db.tables.workout_feedback.push({ id: 'old', athlete_id: MINE, garmin_activity_id: 1, feel: 3, created_at: ago(3000) }); // about their last run
    const j = await (await list()).json();
    expect(j.truncated).toBe(true);
    expect(j.missing.map((m: { athleteId: string }) => m.athleteId)).toEqual(['other']);
  });

  it('exactly 300, or fewer: nothing is left out and nothing is said', async () => {
    answers('other', 300, 1);
    expect(await (await list()).json()).not.toHaveProperty('truncated');
    db.tables.workout_feedback.pop();
    expect(await (await list()).json()).not.toHaveProperty('truncated');
  });

  it('the older answers were not read: asked again, and then a failure, never a wrong list of who did not answer', async () => {
    answers('other', 320, 1);
    const older = (q: { table: string; columns?: string }) => q.table === 'workout_feedback' && q.columns === 'id, athlete_id, garmin_activity_id';
    fail = (q) => older(q) && ++asked === 1;
    expect((await list()).status).toBe(200);
    fail = older;
    expect((await list()).status).toBe(500);
  });

  it('a coach with no trainees sees nobody', async () => {
    answers('other', 3, 1);
    caller = { ...academyCoach, athleteId: 'nobody' };
    expect((await (await list()).json()).items).toEqual([]);
  });
});
