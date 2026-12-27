// GET /api/academy/queue reads which run each review is of: a day's second run still waits for its own.
import { expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { DEFAULT_TOLERANCES } from '@/lib/academy/adherence';

const db = createMemoryDb({ schema: {
  academy_workout_feedback: ['athlete_id', 'workout_date', 'activity_id'],
  workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'comment', 'wants_feedback', 'created_at'],
  athlete_activities: ['id', 'athlete_id', 'garmin_activity_id', 'start_time'],
} });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'c1' } }) }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => null }));
const run = (name: string, id: string) => ({ date: '2026-12-21', name, completed: true, actual: { id }, pace: {}, execution: null });
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/report')>()),
  computeAcademyWeekAdherence: async () => ({
    weekStart: '2026-12-20', weekEnd: '2026-12-26', tolerances: DEFAULT_TOLERANCES,
    athletes: [{ athleteId: 'a1', name: 'א', week: { plannedCount: 2, completedCount: 2, completionRate: 1, avgScore: 1, workouts: [run('בוקר', 'm'), run('ערב', 'e')] } }],
  }),
}));

const { GET } = await import('@/app/api/academy/queue/route');

it('one of the two runs reviewed: one still pending', async () => {
  db.tables.academy_workout_feedback.push({ athlete_id: 'a1', workout_date: '2026-12-21', activity_id: 'm' });
  const j = await (await GET(new Request('http://x/api/academy/queue?weekStart=2026-12-20'))).json();
  expect(j.totals).toMatchObject({ pending: 1, reviewed: 1 });
  expect(j.rows[0].workouts.map((w: { name: string; reviewed: boolean }) => [w.name, w.reviewed])).toEqual([['בוקר', true], ['ערב', false]]);
});
