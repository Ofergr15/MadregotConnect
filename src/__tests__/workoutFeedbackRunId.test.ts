// U-01: the app's run page names a run by its row id (athlete_activities.id), the web by
// garmin_activity_id. The route took only the number, so an answer from the app was a 400.
// Both names end in one answer. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const run = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${n}`;
const [GARMIN, STRAVA, MANUAL, THEIRS] = [1, 2, 3, 4].map(run);
const MANUAL_NUMBER = -1766540000000123;

let db: ReturnType<typeof createMemoryDb>;
let denied: Response | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: async () => (denied ? { denied } : { denied: null, caller: { athleteId: ME } }),
  requireStaffCaller: async () => ({ denied: null }),
}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}) }));

const { GET, POST } = await import('@/app/api/workout-feedback/route');
const post = (activityId: unknown, body: Record<string, unknown> = {}) => POST(new Request('http://x/api/workout-feedback', {
  method: 'POST', body: JSON.stringify({ athleteId: ME, activityId, ...body }),
}));
const get = async (activityId: string) => (await GET(new Request(`http://x/api/workout-feedback?athleteId=${ME}&activityId=${activityId}`))).json();
const answers = () => db.tables.workout_feedback;

beforeEach(() => {
  denied = null;
  db = createMemoryDb({
    schema: {
      workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'difficulty', 'feel', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'vs_plan', 'edited_at', 'withdrawn_at', 'coach_reply', 'coach_reply_at', 'coach_reply_by', 'reply_seen_at'],
      athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'activity_name', 'activity_type', 'distance', 'start_time', 'perceived_rpe', 'perceived_feel'],
      feedback_prompts: ['id', 'athlete_id', 'activity_id', 'answered_at'],
      athletes: ['id', 'name', 'avatar_url', 'email', 'is_academy', 'role', 'extra_roles', 'status', 'is_super_user'],
    },
    unique: { workout_feedback: [['athlete_id', 'garmin_activity_id']] },
  });
  db.tables.athlete_activities.push(
    { id: GARMIN, athlete_id: ME, garmin_activity_id: 777, activity_name: 'Easy', perceived_rpe: 40 },
    { id: STRAVA, athlete_id: ME, garmin_activity_id: -555 },
    { id: MANUAL, athlete_id: ME, garmin_activity_id: MANUAL_NUMBER },
    { id: THEIRS, athlete_id: OTHER, garmin_activity_id: 888 },
  );
});

describe('POST with the id of the run row', () => {
  it.each([['a Garmin run', GARMIN, 777], ['a Strava run', STRAVA, -555], ['a manual run', MANUAL, MANUAL_NUMBER]])('%s: saved under the number of that run', async (_n, id, number) => {
    expect((await post(id, { difficulty: 6 })).status).toBe(200);
    expect(answers()).toHaveLength(1);
    expect(answers()[0]).toMatchObject({ athlete_id: ME, garmin_activity_id: number, difficulty: 6 });
  });

  it.each([['the row id, then the number', [GARMIN, 777]], ['the number, then the row id', ['777', GARMIN]]])('%s: one answer, and the second save keeps the first', async (_n, [first, second]) => {
    await post(first, { difficulty: 6, comment: 'windy' });
    expect((await post(second, { feel: 3 })).status).toBe(200);
    expect(answers()).toHaveLength(1);
    expect(answers()[0]).toMatchObject({ garmin_activity_id: 777, difficulty: 6, comment: 'windy', feel: 3 });
  });

  it('the question about that run is answered', async () => {
    db.tables.feedback_prompts.push({ id: 'q', athlete_id: ME, activity_id: '777', answered_at: null });
    await post(GARMIN, { difficulty: 6 });
    expect(db.tables.feedback_prompts[0].answered_at).toEqual(expect.any(String));
  });

  it("another person's run, or a run that is not there: 404 and nothing saved", async () => {
    expect((await post(THEIRS, { difficulty: 6 })).status).toBe(404);
    expect((await post(run(9), { difficulty: 6 })).status).toBe(404);
    expect(answers()).toEqual([]);
  });

  it('a caller who may not write for this athlete is refused before any read', async () => {
    denied = new Response('{}', { status: 403 });
    expect((await post(GARMIN, { difficulty: 6 })).status).toBe(403);
    expect(db.log).toEqual([]);
  });

  it('what is neither a number nor a row id is still a 400', async () => {
    expect((await post('abc', { difficulty: 6 })).status).toBe(400);
    expect((await post(GARMIN.slice(0, 35), { difficulty: 6 })).status).toBe(400);
    expect(answers()).toEqual([]);
  });
});

describe('GET with the id of the run row', () => {
  it('gives the same as the number', async () => {
    await post(777, { difficulty: 6 });
    const byId = await get(GARMIN);
    expect(byId).toMatchObject({ activity: { id: GARMIN, activity_name: 'Easy' }, watchRpe: 40, existing: { difficulty: 6 } });
    expect(byId).toEqual(await get('777'));
    expect(byId.activity).not.toHaveProperty('garmin_activity_id');
  });

  it('the run cannot be read: an error, never an empty form over a saved answer', async () => {
    await post(777, { difficulty: 6 });
    const real = db.client.from.bind(db.client);
    db.client.from = (t: string) => {
      if (t !== 'athlete_activities') return real(t);
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: { code: 'XX000', message: 'boom' } }) };
      return q;
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await GET(new Request(`http://x/api/workout-feedback?athleteId=${ME}&activityId=${GARMIN}`));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/boom/);
    // By the number the saved answer is found without the run, as before.
    expect((await get('777')).existing).toMatchObject({ difficulty: 6 });
  });

  it("another person's run gives nothing", async () => {
    answers().push({ id: 'x', athlete_id: OTHER, garmin_activity_id: 888, difficulty: 9 });
    expect(await get(THEIRS)).toEqual({ activity: null, watchRpe: null, watchFeel: null, existing: null });
  });
});
