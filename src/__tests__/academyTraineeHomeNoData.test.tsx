// @vitest-environment happy-dom
// The trainee's home and the workout it opens, for somebody with nothing connected: a past day without a run is
// "no data from the watch", as in their own week, not "missed". Synthetic data only.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { assessWorkout, buildPlannedWorkout, DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import type { ParsedWorkout } from '@/lib/ai/types';

const NO_DATA = he.trainee.week.excuse.noData;
const TODAY = '2026-12-15'; // Tuesday
const PAST = '2026-12-14';
vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T10:00:00Z`) });

let bare = false;
vi.mock('@anthropic-ai/sdk', () => ({ default: class {} }));
vi.mock('@/lib/academy/no-data-server', async (orig) => ({ ...(await orig<object>()), loadNoDataIds: async (_: unknown, ids: string[]) => new Set(bare ? ids : []) }));
vi.mock('@/lib/auth/self-or-staff', () => {
  const answer = async () => ({ denied: null, caller: { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner' } });
  return { requireCallerForAthlete: answer, resolveVerifiedCaller: answer };
});
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async () => true }));
const WORKOUT: ParsedWorkout = { dayOfWeek: 1, name: 'Easy', steps: [{ order: 0, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: 340 }] };
const row = (date: string) => ({ ...assessWorkout(buildPlannedWorkout(WORKOUT, date), null, DEFAULT_TOLERANCES), execution: null, workPace: null, detail: { workout: WORKOUT, laps: [], verdict: null, efforts: null } });
vi.mock('@/lib/academy/report', async () => ({
  computeAcademyWeekAdherence: async () => ({
    weekStart: '2026-12-13', weekEnd: '2026-12-19', tolerances: DEFAULT_TOLERANCES,
    athletes: [{ athleteId: 'a1', name: 'Test Runner', week: { plannedCount: 2, completedCount: 0, completionRate: 0, avgScore: 0, workouts: [row(PAST), row(TODAY)] } }],
  }),
  computeAthleteWeekHistory: async () => [],
  sundayOf: (await import('@/lib/utils')).planWeekStartOf,
}));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: DEFAULT_TOLERANCES }) }));
vi.mock('@/lib/academy/thread-server', () => ({ traineeUnreadCount: async () => 0 }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => ({}) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const rows = table === 'athletes' ? [{ id: 'a1', name: 'Test Runner', is_academy: true, academy_joined_on: null }] : [];
      const q: object = new Proxy({}, { get: (_, k) => {
        if (k === 'maybeSingle') return async () => ({ data: rows[0] ?? null, error: null });
        if (k === 'then') return (ok: (r: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok);
        return () => q;
      } });
      return q;
    },
  }),
}));

let answers: Record<string, unknown> = {};
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null) => ({ data: key ? answers[key.split('?')[0]] : undefined, isLoading: false, mutate: async () => undefined }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy',
}));
const me = await import('@/app/api/academy/me/route');
const workout = await import('@/app/api/academy/workout/route');
const { AcademyMyView } = await import('@/components/academy/AcademyMyView');

const home = async () => (await me.GET(new Request('http://x/api/academy/me?athleteId=a1'))).json();
const sheet = async (date: string) => (await workout.GET(new Request(`http://x/api/academy/workout?athleteId=a1&date=${date}`))).json();
const show = async () => {
  answers = { '/api/academy/me': await home(), '/api/academy/workout': await sheet(PAST) };
  render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><AcademyMyView athleteId="a1" /></NextIntlClientProvider>);
};
const missedMarks = () => document.querySelectorAll(`[aria-label="${he.academyMyView.missed}"]`).length;
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); bare = false; });

describe('nothing connected', () => {
  beforeEach(() => { bare = true; });
  it('the home: the past day is not missed and says why; today is as before', async () => {
    const [past, today] = (await home()).week.workouts;
    expect(past).toMatchObject({ date: PAST, status: { kind: 'upcoming' }, noData: true });
    expect(today).toMatchObject({ date: TODAY, status: { kind: 'upcoming' } });
    expect(today).not.toHaveProperty('noData');
  });
  it('the opened workout says the same', async () => {
    expect((await sheet(PAST)).sheet).toMatchObject({ status: { kind: 'upcoming' }, noData: true });
    expect((await sheet(TODAY)).sheet).not.toHaveProperty('noData');
  });
  it('on the screen: the words of their week, no ✕, in the row and in the sheet', async () => {
    await show();
    expect(missedMarks()).toBe(0);
    const line = Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes(NO_DATA))!;
    fireEvent.click(line);
    // The sheet's own code is fetched on the first tap.
    await vi.waitFor(() => expect(document.body.textContent!.split(NO_DATA).length - 1).toBe(2));
    expect(document.body.textContent).not.toContain(he.academy.workoutPlanSheet.notDoneYet);
  });
});

it('connected (or not known): a past day without a run is missed, as before', async () => {
  const [past] = (await home()).week.workouts;
  expect(past.status).toEqual({ kind: 'missed' });
  expect(past).not.toHaveProperty('noData');
  expect((await sheet(PAST)).sheet.status).toEqual({ kind: 'missed' });
  await show();
  expect(missedMarks()).toBe(1);
  expect(document.body.textContent).not.toContain(NO_DATA);
});
