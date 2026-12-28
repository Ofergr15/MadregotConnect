// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Both start days as they ship, null, on a day with two workouts: the coach's alerts, the weekend message, missed in a
 * row and the three website parts, byte for byte as before they knew a second workout. The hashes were made by this very
 * file on ce9d23677. One that changes for another reason: read what changed, then write the new one.
 * `page` was written again for one wording only (763c5749e): the back arrow's label went from "שבוע קודם" to "השבוע הקודם".
 * `queue` and `page` were written again for the academy's 12 px letters (text-xs) and the forward arrow, "השבוע הבא".
 */
const GOLDEN = {
  alerts: '07c2eac4da291895', moments: 'b4c8f3f446942143', streaks: 'b2a7308a5f64845f',
  compliance: 'd6a3b2e244a038c8', queue: '36912565775aa7e6', page: '0cfbbac867157573',
};

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
const db = createMemoryDb({ schema: SCHEMA });
let answers: Record<string, unknown> = {};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/coach/quiet', () => ({ computeQuiet: async () => ({ today: '', days: 3, availabilityAvailable: true, quiet: [] }) }));
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({ ...(await orig<object>()), traineeIdsOfCoach: async () => [] }));
vi.mock('@/lib/push', () => ({ notifyAthletes: vi.fn(), notifyAthlete: vi.fn() }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null) => ({ data: key ? answers[key.split('?')[0]] : undefined, isLoading: false, mutate: async () => undefined }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy',
}));
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T10:00:00Z') });
afterEach(cleanup);

const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'aaaaaaaa-0000-4000-8000-000000000002';
const WEEK = '2026-12-27', TUE = '2026-12-29', WED = '2026-12-30';
const km = (dayOfWeek: number, name: string, n: number) => ({
  dayOfWeek, name, workoutName: name, description: '', distanceMinKm: n, distanceMaxKm: n,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'no_target' }],
});
const sha = (x: unknown) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex').slice(0, 16);

it('every answer is the one of before', async () => {
  const { computeCoachAlerts } = await import('@/lib/coach/alerts');
  const { coachWeek } = await import('@/lib/academy/week-moments-server');
  const { loadMissedStreaks } = await import('@/lib/academy/missed-streak-server');
  const { AcademyCompliance } = await import('@/components/AcademyCompliance');
  const { QueueList } = await import('@/components/academy/WeeklyQueue');
  const { AcademyMyView } = await import('@/components/academy/AcademyMyView');

  const workouts = [km(1, 'monday', 5), km(2, 'morning', 10), km(2, 'evening', 6), km(3, 'wed morning', 9), km(3, 'wed evening', 4), km(4, 'thursday', 8)];
  const parsed = normalizeParsedWorkouts({ workouts } as never) as unknown as { workouts: Array<{ workoutKey: string }> };
  const plan = (id: string, athlete_id: string | null) => ({ id, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: parsed });
  db.tables.groups.push({ id: 'g1', name: 'קבוצה 1', coach_id: COACH_ID });
  for (const id of [A, B]) db.tables.athletes.push({ id, coach_id: COACH_ID, name: `R${id.slice(-1)}`, group_id: 'g1', status: 'active', approved: true, is_academy: true, role: 'athlete', availability: 'active', garmin_auth: 'enc:x', has_garmin: true, garmin_last_sync_at: `${WED}T06:00:00Z` });
  db.tables.weekly_plans.push(plan('club', null), plan('own', A));
  // A ran Wednesday's morning, B nothing; each has one of Wednesday's two on the watch, and A not even Thursday's.
  db.tables.athlete_activities.push({ id: 'r1', athlete_id: A, start_time: `${WED}T05:00:00Z`, distance: 9000, duration: 2700, moving_duration: 2700, average_pace: 300, activity_type: 'running', source: 'garmin' });
  db.tables.activity_plan_matches.push({ id: 'm1', activity_id: 'r1', athlete_id: A, weekly_plan_id: 'own', workout_key: parsed.workouts[3].workoutKey, group_number: 1, match_method: 'auto', score: 90 });
  for (const id of [A, B]) db.tables.workout_deliveries.push({ id: `d${id}`, athlete_id: id, workout_date: WED, status: 'success', workout_key: parsed.workouts[3].workoutKey });

  const alerts = await computeCoachAlerts(db.client as never, { scope: null, healthIds: null, health: 'none', noRunDays: 3 });
  expect(alerts.runners.map((r) => r.alerts)).toEqual([[{ kind: 'notOnWatch', date: '2026-12-31', workout: 'thursday' }]]);
  const moments = await coachWeek(db.client as never, 'coach', WEEK, '2026-12-26T10:00:00Z');
  const streaks = await loadMissedStreaks(db.client as never, [A, B], WED, 2);
  expect(streaks.people.map((p) => p.count)).toEqual([2]);

  const html = (ui: React.ReactElement, open?: string) => {
    const c = render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>).container;
    if (open) fireEvent.click(Array.from(c.querySelectorAll('button')).find((b) => b.textContent!.includes(open))!);
    const out = c.innerHTML;
    cleanup();
    return out;
  };
  const graded = (date: string, name: string, completed: boolean, score: number | null) => ({
    date, name, completed, distance: { status: 'on_target', plannedMin: 10000, plannedMax: 12000, actual: completed ? 11000 : null }, duration: { status: 'unknown', planned: 3000, actual: 3000, estimated: true },
    pace: { status: 'on_target', plannedMin: 300, plannedMax: 330, comparedMin: 300, comparedMax: 330, actual: 315 }, score: 1, execution: score == null ? null : { score, direction: 'on_target' },
  });
  answers = { '/api/academy/adherence': { athletes: [{ athleteId: 'a', name: 'Runner a', week: { plannedCount: 3, completedCount: 2, completionRate: 2 / 3, avgScore: 1, avgAccuracy: 0.9, gradedCount: 1, workouts: [graded(TUE, 'x', true, 90), graded(WED, 'y', true, null), graded('2026-12-31', 'z', false, null)] } }] } };
  const compliance = html(<AcademyCompliance />, 'Runner a');
  const headline = { date: TUE, name: 'x', completed: false, activityId: null, deviationSec: null, score: null, reviewed: false };
  const queue = html(<QueueList week={{ weekStart: WEEK, weekEnd: WEEK, rows: [{ athleteId: 'a', name: 'Runner a', plannedCount: 3, completedCount: 2, missedCount: 1, reviewedCount: 0, pendingCount: 1, reason: 'missed', urgency: 1, headline, workouts: [headline] }], totals: { athletes: 1, pending: 1, missed: 1, reviewed: 0 } } as never} />);
  const row = (date: string, name: string, status: object, actualM: number | null) => ({ date, name, status, plannedM: 10000, actualM, plannedDurationSec: 3000, pace: null, plannedPace: 320, hasFeedback: false });
  answers = { '/api/academy/me': {
    isMember: true, weekStart: WEEK, athlete: { athleteId: 'a', name: 'R', avatarUrl: null, hasWatch: true },
    km: { weeks: [{ weekStart: WEEK, km: 16 }], plannedKm: 30, avgKm: 20 }, journey: { monthsWithUs: 3, runs: 40, km: 300, planPct: 80, streakWeeks: 2, longestKm: 18 },
    week: { plannedCount: 3, completedCount: 1, workouts: [row('2026-12-28', 'a', { kind: 'missed' }, null), row(TUE, 'b', { kind: 'done', score: 88 }, 10000), row(WED, 'c', { kind: 'upcoming' }, null)] },
  } };
  const page = html(<AcademyMyView athleteId="a" />);
  expect({ alerts: sha(alerts), moments: sha(moments), streaks: sha(streaks), compliance: sha(compliance), queue: sha(queue), page: sha(page) }).toEqual(GOLDEN);
}, 60_000);
