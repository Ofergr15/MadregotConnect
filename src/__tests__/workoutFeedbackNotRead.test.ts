import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { createMemoryDb } from './helpers/memory-db';

/** GET /api/workout-feedback for one run: an answer that was not read is an error, never "nothing saved yet". */

const COLS = ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment'];
const REPLY = ['coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at'];
let db: ReturnType<typeof createMemoryDb>;
let fails = false;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => failingReads(db.client as never, (table, calls) => fails && table === 'workout_feedback' && filtersBy(calls, 'eq', 'garmin_activity_id')),
}));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: 'me' } }),
  requireStaffCaller: async () => ({ denied: null }),
}));
const { GET } = await import('@/app/api/workout-feedback/route');
const get = async () => {
  const res = await GET(new Request('http://x/api/workout-feedback?athleteId=me&activityId=777'));
  return { status: res.status, body: await res.json() };
};
const world = (feedbackCols: string[]) => {
  db = createMemoryDb({ schema: {
    workout_feedback: feedbackCols,
    athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time', 'perceived_rpe', 'perceived_feel'],
    athletes: ['id', 'name', 'email'],
  } });
  db.tables.athlete_activities.push({ id: 'run', athlete_id: 'me', garmin_activity_id: 777, activity_name: 'Easy' });
};
const saved = () => db.tables.workout_feedback.push({ id: 'f', athlete_id: 'me', garmin_activity_id: 777, difficulty: 6, pain: true, pain_detail: 'knee' });

beforeEach(() => {
  fails = false;
  world([...COLS, ...REPLY]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the saved answer of one run', () => {
  it('read: it is there', async () => {
    saved();
    expect((await get()).body.existing).toMatchObject({ id: 'f', pain: true, pain_detail: 'knee' });
  });

  it('nothing saved: null, and the run', async () => {
    expect(await get()).toMatchObject({ status: 200, body: { existing: null, activity: { activity_name: 'Easy' } } });
  });

  it('not read: an error, and no "existing"', async () => {
    saved();
    fails = true;
    const { status, body } = await get();
    expect(status).toBe(500);
    expect(body).not.toHaveProperty('existing');
  });

  it('a database without the reply columns still answers', async () => {
    world(COLS);
    saved();
    expect((await get()).body.existing).toMatchObject({ id: 'f', pain: true });
  });
});
