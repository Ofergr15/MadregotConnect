// Two runs on one day, each with its own review: GET /api/academy/feedback?date must not lose one of them.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const A = 'a1';
const MORNING = '11111111-1111-4111-8111-111111111111';
const EVENING = '22222222-2222-4222-8222-222222222222';
const DAY = '2026-12-21';
const schema = {
  academy_workout_feedback: ['id', 'athlete_id', 'workout_date', 'activity_id', 'author_id', 'execution', 'effort', 'action', 'lap_comments', 'note', 'rendered', 'metric', 'sent_at'],
  athletes: ['id', 'name'],
  athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'strava_activity_id', 'start_time', 'activity_type'],
  workout_feedback: ['athlete_id', 'garmin_activity_id', 'feel', 'difficulty', 'pain', 'pain_detail', 'comment', 'created_at'],
};
let db = createMemoryDb({ schema });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'c1', isStaff: true } }), mayActFor: () => true }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async () => true }));
vi.mock('@/lib/feedback/pain-server', () => ({ callerMaySeePain: async () => true }));

const { GET } = await import('@/app/api/academy/feedback/route');
const get = async (q: string) => (await GET(new Request(`http://x/api/academy/feedback?athleteId=${A}&${q}`))).json();
const review = (id: string, activity_id: string | null, sent_at: string) => ({ id, athlete_id: A, workout_date: DAY, activity_id, author_id: null, note: id, sent_at });

beforeEach(() => {
  db = createMemoryDb({ schema });
  db.tables.academy_workout_feedback.push(review('of-morning', MORNING, '2026-12-21T09:00:00Z'), review('of-evening', EVENING, '2026-12-21T20:00:00Z'));
  db.tables.athlete_activities.push(
    { id: MORNING, athlete_id: A, garmin_activity_id: 1, start_time: '2026-12-21T06:00:00+00:00', activity_type: 'running' },
    { id: EVENING, athlete_id: A, garmin_activity_id: 2, start_time: '2026-12-21T18:00:00+00:00', activity_type: 'running' },
  );
  db.tables.workout_feedback.push(
    { athlete_id: A, garmin_activity_id: 1, feel: 2, difficulty: 8, pain: false, comment: 'morning', created_at: '2026-12-21T08:00:00Z' },
    { athlete_id: A, garmin_activity_id: 2, feel: 4, difficulty: 3, pain: false, comment: 'evening', created_at: '2026-12-21T19:00:00Z' },
  );
});

it('the day answers with every review; `feedback` stays one object, the newest', async () => {
  const j = await get(`date=${DAY}`);
  expect(j.feedbacks.map((f: { id: string }) => f.id)).toEqual(['of-evening', 'of-morning']);
  expect(j.feedback).toMatchObject({ id: 'of-evening', activityId: EVENING });
});

it('a named run answers with its own review and what the trainee said about that run', async () => {
  expect(await get(`date=${DAY}&activityId=${MORNING}`)).toMatchObject({ feedback: { id: 'of-morning' }, traineeReport: { comment: 'morning', difficulty: 8 } });
  expect(await get(`date=${DAY}&activityId=${EVENING.toUpperCase()}`)).toMatchObject({ feedback: { id: 'of-evening' }, traineeReport: { comment: 'evening' } });
});

it('a run nobody reviewed is not given the other run\'s review, only one that names no run', async () => {
  db.tables.academy_workout_feedback.splice(1, 1);
  expect((await get(`date=${DAY}&activityId=${EVENING}`)).feedback).toBeNull();
  db.tables.academy_workout_feedback.push(review('of-day', null, '2026-12-21T07:00:00Z'));
  expect((await get(`date=${DAY}&activityId=${EVENING}`)).feedback).toMatchObject({ id: 'of-day' });
});

const STRAVA = '33333333-3333-4333-8333-333333333333';
const strava = (over = {}) => db.tables.athlete_activities.push({ id: STRAVA, athlete_id: A, garmin_activity_id: null, strava_activity_id: 77, start_time: '2026-12-21T12:00:00+00:00', activity_type: 'running', ...over });

it('a named run with no report of its own gives none, never another run\'s pain or feel', async () => {
  strava();
  expect((await get(`date=${DAY}&activityId=${STRAVA}`)).traineeReport).toBeNull();
  expect((await get(`date=${DAY}&activityId=44444444-4444-4444-8444-444444444444`)).traineeReport).toBeNull();
  expect((await get(`date=${DAY}`)).traineeReport).toMatchObject({ comment: 'evening' });
});

it('a Strava run is found by its own key; another athlete\'s run is not', async () => {
  strava();
  db.tables.workout_feedback.push({ athlete_id: A, garmin_activity_id: -77, feel: 1, difficulty: 9, pain: true, pain_detail: 'ברך', comment: 'noon', created_at: '2026-12-21T13:00:00Z' });
  expect((await get(`date=${DAY}&activityId=${STRAVA}`)).traineeReport).toMatchObject({ comment: 'noon', pain: true });
  Object.assign(db.tables.athlete_activities[2], { athlete_id: 'someone-else' });
  expect((await get(`date=${DAY}&activityId=${STRAVA}`)).traineeReport).toBeNull();
});

it('a run upgraded from Strava to Garmin: the answer under its Garmin number wins', async () => {
  strava({ garmin_activity_id: 3 });
  db.tables.workout_feedback.push(
    { athlete_id: A, garmin_activity_id: 3, feel: 3, difficulty: 5, pain: false, comment: 'garmin', created_at: '2026-12-21T13:00:00Z' },
    { athlete_id: A, garmin_activity_id: -77, feel: 1, difficulty: 9, pain: false, comment: 'strava', created_at: '2026-12-21T14:00:00Z' },
  );
  expect((await get(`date=${DAY}&activityId=${STRAVA}`)).traineeReport).toMatchObject({ comment: 'garmin' });
});

it('an id that is not a row id (an old link\'s Garmin number) asks for the day, as before', async () => {
  expect((await get(`date=${DAY}&activityId=12345`)).feedback).toMatchObject({ id: 'of-evening' });
});

it('a day with no review, and a range, answer as before', async () => {
  expect(await get('date=2026-12-20')).toEqual({ feedback: null, feedbacks: [], traineeReport: null });
  const range = await get(`from=${DAY}&to=${DAY}`);
  expect(Object.keys(range)).toEqual(['feedback']);
  expect(range.feedback).toHaveLength(2);
});
