// R9-06 at the route: the thread is read only while academy_queue_message_counts is on, only for whoever missed a session,
// and a chat that was not read takes nobody off the list. Synthetic people only.
import { beforeEach, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { FEATURES } from '@/lib/features/flags';

let mem: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ words: vi.fn(async (_ids: string[]) => new Map<string, { traineeAt: string | null; staffAt: string | null }>()) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'c', isStaff: true } }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), visibleTraineeIds: async () => null }));
vi.mock('@/lib/academy/last-words-server', () => ({ readLastWords: h.words }));
const W = { distance: {}, duration: {}, pace: { status: 'on_target', actual: null }, score: 1, name: 'x' };
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<object>()),
  computeAcademyWeekAdherence: async () => ({
    weekStart: '2026-09-13', weekEnd: '2026-09-19', athletes: [
      { athleteId: 'missed', name: 'M', week: { plannedCount: 1, completedCount: 0, workouts: [{ ...W, date: '2026-09-14', completed: false, actual: null }] } },
      { athleteId: 'ran', name: 'R', week: { plannedCount: 1, completedCount: 1, workouts: [{ ...W, date: '2026-09-14', completed: true, actual: { id: 'r', date: '2026-09-14' } }] } },
    ],
  }),
}));
const { GET } = await import('@/app/api/academy/queue/route');
const row = async () => (await (await GET(new Request('http://x/api/academy/queue?weekStart=2026-09-13'))).json()).rows.find((r: { athleteId: string }) => r.athleteId === 'missed');
const on = () => mem.tables.feature_enablements.push({ feature: 'academy_queue_message_counts', scope_type: 'club', scope_id: '*', enabled: true });
const staffAt = (at: string) => h.words.mockResolvedValue(new Map([['missed', { traineeAt: null, staffAt: at }]]));

beforeEach(() => {
  h.words.mockReset().mockResolvedValue(new Map());
  mem = createMemoryDb({ schema: {
    academy_workout_feedback: ['athlete_id', 'workout_date', 'activity_id'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id', 'pain', 'comment', 'wants_feedback', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  } });
});

it('ships off: the chat is not read, and the missed session stays', async () => {
  expect(FEATURES.academy_queue_message_counts.defaultEnabled).toBe(false);
  staffAt('2026-09-16T08:00:00Z');
  expect(await row()).toMatchObject({ reason: 'missed', missedCount: 1 });
  expect(h.words).not.toHaveBeenCalled();
});

it('on: a message after that day takes it off; the day is Israel\'s', async () => {
  on();
  staffAt('2026-09-14T20:59:00Z'); // 23:59 of the same day
  expect(await row()).toMatchObject({ missedCount: 1 });
  staffAt('2026-09-14T21:01:00Z'); // 00:01 of the day after
  expect(await row()).toMatchObject({ reason: 'reviewed', missedCount: 0 });
  expect(h.words.mock.calls.at(-1)).toEqual([['missed']]);
});

it('on, and the chat was not read: they stay', async () => {
  on();
  expect(await row()).toMatchObject({ reason: 'missed', missedCount: 1 });
});
