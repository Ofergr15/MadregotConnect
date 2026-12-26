// A feedback link can carry a Strava run's number (minus its Strava id). When Garmin completes that run the
// row keeps its id and gets Garmin's number, so the link named nothing: an empty form, and 404 on saving.
// Synthetic people only.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const RUN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';

let db: ReturnType<typeof createMemoryDb>;
const alerts = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: ME } }),
  requireStaffCaller: async () => ({ denied: null }),
}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: alerts }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}) }));

const { GET, POST } = await import('@/app/api/workout-feedback/route');
const save = (activityId: string, body: Record<string, unknown>) => POST(new Request('http://x/api/workout-feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: ME, activityId, ...body }),
}));
const form = async (activityId: string) => (await GET(new Request(`http://x/api/workout-feedback?athleteId=${ME}&activityId=${activityId}`))).json();
const answers = () => db.tables.workout_feedback;

beforeEach(() => {
  alerts.mockClear();
  db = createMemoryDb({
    schema: {
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'vs_plan', 'edited_at', 'withdrawn_at', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at', 'created_at'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'strava_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time', 'perceived_rpe', 'perceived_feel'],
      feedback_prompts: ['id', 'athlete_id', 'activity_id', 'answered_at'],
      athletes: ['id', 'name', 'avatar_url', 'email', 'is_academy', 'role', 'extra_roles', 'status', 'is_super_user'],
    },
    unique: { workout_feedback: [['athlete_id', 'garmin_activity_id']] },
  });
  // Came from Strava as -555, then Garmin completed the same row as 777.
  db.tables.athlete_activities.push({ id: RUN, athlete_id: ME, garmin_activity_id: 777, strava_activity_id: 555, activity_name: 'Easy' });
  db.tables.feedback_prompts.push({ id: 'q', athlete_id: ME, activity_id: '-555', answered_at: null });
});

it.each([['the old number', '-555'], ['the id of the row', RUN], ['the new number', '777']])('%s: the form opens on the run, the answer is saved under its number and the question is answered', async (_n, name) => {
  expect((await form(name)).activity).toMatchObject({ id: RUN, activity_name: 'Easy' });
  expect((await save(name, { difficulty: 6 })).status).toBe(200);
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatchObject({ garmin_activity_id: 777, difficulty: 6 });
  expect(db.tables.feedback_prompts[0].answered_at).toEqual(expect.any(String));
  expect((await form(name)).existing).toMatchObject({ difficulty: 6 });
});

it.each([['the old number', '-555'], ['the id of the row', RUN], ['the new number', '777']])('answered before Garmin completed it, then opened by %s: the same one answer, and the pain is not told again', async (_n, name) => {
  answers().push({ id: 'f', athlete_id: ME, garmin_activity_id: -555, difficulty: 8, pain: true, comment: 'knee' });
  expect((await form(name)).existing).toMatchObject({ difficulty: 8, comment: 'knee' });
  expect((await save(name, { feel: 3, pain: true })).status).toBe(200);
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatchObject({ id: 'f', garmin_activity_id: -555, difficulty: 8, comment: 'knee', feel: 3 });
  expect(alerts).not.toHaveBeenCalled();
});

it("somebody else's run is not found by its old number", async () => {
  db.tables.athlete_activities[0].athlete_id = OTHER;
  expect((await form('-555')).activity).toBeNull();
  expect((await save('-555', { difficulty: 6 })).status).toBe(404);
  expect(answers()).toEqual([]);
});

it('a run that still carries its Strava number is named by it as before', async () => {
  db.tables.athlete_activities[0].garmin_activity_id = -555;
  expect((await save('-555', { difficulty: 6 })).status).toBe(200);
  expect(answers()[0]).toMatchObject({ garmin_activity_id: -555 });
});

it('the older answer cannot be read: an error, never an empty form or a second answer', async () => {
  answers().push({ id: 'f', athlete_id: ME, garmin_activity_id: -555, difficulty: 8 });
  const real = db.client.from.bind(db.client);
  db.client.from = ((t: string) => {
    if (t === 'athlete_activities') {
      const q = real(t) as unknown as { select: (c: string) => unknown };
      const select = q.select.bind(q);
      q.select = (c: string) => {
        if (c !== 'strava_activity_id') return select(c);
        const bad = { eq: () => bad, maybeSingle: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) };
        return bad;
      };
      return q;
    }
    return real(t);
  }) as unknown as typeof db.client.from;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await GET(new Request(`http://x/api/workout-feedback?athleteId=${ME}&activityId=${RUN}`))).status).toBe(500);
  expect((await save(RUN, { difficulty: 6 })).status).toBe(500);
  expect(answers()).toHaveLength(1);
});
