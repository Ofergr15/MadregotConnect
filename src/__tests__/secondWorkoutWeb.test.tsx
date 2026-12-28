// @vitest-environment happy-dom
// The website's three academy parts on a day with two workouts. Synthetic data only.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

let from: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, SECOND_WORKOUT_SHOWN_FROM: null }));
const asked: string[] = [];
let answers: Record<string, unknown> = {};
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  useApi: (key: string | null) => { if (key) asked.push(key); return { data: key ? answers[key.split('?')[0]] : undefined, isLoading: false, mutate: async () => undefined }; },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/dashboard/academy',
}));
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T10:00:00Z') });
const { eachWorkout, othersRanM, wholeWeek } = await import('@/lib/academy/both-workouts');
const { AcademyCompliance } = await import('@/components/AcademyCompliance');
const { QueueList } = await import('@/components/academy/WeeklyQueue');
const { AcademyMyView } = await import('@/components/academy/AcademyMyView');
const show = (ui: React.ReactElement) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>).container;

const TUE = '2026-12-29';
beforeEach(() => { from = '2026-12-27'; answers = {}; asked.length = 0; });
afterEach(cleanup);

const graded = (name: string, more: object = {}) => ({
  date: TUE, name, completed: true,
  distance: { status: 'on_target', plannedMin: 10000, plannedMax: 10000, actual: 10000 }, duration: { status: 'unknown', planned: 3000, actual: 3000, estimated: true },
  pace: { status: 'on_target', plannedMin: 300, plannedMax: 330, comparedMin: 300, comparedMax: 330, actual: 315 }, score: 1, execution: null as { score: number | null } | null, ...more,
});
const weekOf = (more: object = {}) => ({ plannedCount: 1, completedCount: 1, completionRate: 1, avgScore: 1, avgAccuracy: 0.9, gradedCount: 1, workouts: [graded('evening', { execution: { score: 90, direction: 'on_target' } })], ...more });

describe('the week with every workout', () => {
  it('no second workout: the very same objects', () => {
    const w = weekOf();
    expect(wholeWeek(w)).toBe(w);
    expect(eachWorkout(w.workouts, undefined)).toBe(w.workouts);
    expect(othersRanM([{ date: TUE }])).toBe(0);
  });
  it('counted: rows, counts and accuracy; only shown: rows alone', () => {
    const second = graded('morning', { execution: { score: 70 } });
    const all = { plannedCount: 2, completedCount: 2, completionRate: 1 };
    const both = wholeWeek(weekOf({ sameDay: [second], all }) as never) as ReturnType<typeof weekOf>;
    expect(both.workouts.map((w) => w.name)).toEqual(['evening', 'morning']);
    expect(both).toMatchObject({ plannedCount: 2, completedCount: 2, gradedCount: 2 });
    expect(both.avgAccuracy).toBeCloseTo(0.8);
    expect(othersRanM([{ date: TUE, sameDay: [{ actualM: 6000 }, { actualM: null }] }])).toBe(6000);
    from = null;
    expect(wholeWeek(weekOf({ sameDay: [second] }) as never)).toMatchObject({ plannedCount: 1, gradedCount: 1, avgAccuracy: 0.9, workouts: [{}, {}] });
    expect(othersRanM([{ date: TUE, sameDay: [{ actualM: 6000 }] }])).toBe(0);
  });
});

describe('compliance', () => {
  const table = (week: object) => {
    answers = { '/api/academy/adherence': { athletes: [{ athleteId: 'a', name: 'Runner a', week }] } };
    const c = show(<AcademyCompliance />);
    fireEvent.click(Array.from(c.querySelectorAll('button')).find((b) => b.textContent!.includes('Runner a'))!);
    return c.textContent!;
  };
  it('the missed first is a row and is counted, and one nobody can judge is not "not done"', () => {
    const t = he.academyCompliance;
    const missed = table(weekOf({ sameDay: [graded('morning', { completed: false })], all: { plannedCount: 2, completedCount: 1, completionRate: 0.5 } }));
    expect(missed).toContain('morning');
    expect(missed).toContain(t.workoutsDone.replace('{done}', '1').replace('{planned}', '2'));
    expect(missed).toContain(t.notDone);
    cleanup();
    const unsure = table(weekOf({ sameDay: [graded('morning', { completed: false, notJudged: true })], all: { plannedCount: 1, completedCount: 1, completionRate: 1 } }));
    expect(unsure).toContain(t.notKnown);
    expect(unsure).not.toContain(t.notDone);
  });
});

describe('the feedback list', () => {
  const row = (more: object = {}) => ({
    athleteId: 'a', name: 'Runner a', plannedCount: 1, completedCount: 1, missedCount: 0, reviewedCount: 0, pendingCount: 1, reason: 'missed', urgency: 1,
    headline: { date: TUE, name: 'morning', completed: false, activityId: null, deviationSec: null, score: null, reviewed: false }, workouts: [], ...more,
  });
  const list = (more: object) => show(<QueueList week={{ weekStart: '', weekEnd: '', rows: [row(more)], totals: { athletes: 1, pending: 1, missed: 0, reviewed: 0 } } as never} />).textContent!;
  const chip = he.weeklyQueue.totalsMissed.split('{')[0].trim();
  it('a missed second is in the row\'s count and in the total', () => {
    const on = list({ all: { plannedCount: 2, completedCount: 1, missedCount: 1, notJudgedCount: 0 } });
    expect(on).toContain('1/2');
    cleanup();
    const off = list({});
    expect(off).toContain('1/1');
    expect(on.length).toBeGreaterThan(off.length);
    if (chip) expect([on.includes(chip), off.includes(chip)]).toEqual([true, false]);
  });
});

describe('the trainee\'s own page', () => {
  const home = (name: string, more: object = {}) => ({ date: TUE, name, status: { kind: 'done', score: null }, plannedM: 10000, actualM: 10000, plannedDurationSec: null, pace: null, plannedPace: null, hasFeedback: false, ...more });
  const page = (workout: object, more: object = {}) => {
    answers = { '/api/academy/me': {
      isMember: true, weekStart: '2026-12-27', athlete: { athleteId: 'a', name: 'R', avatarUrl: null, hasWatch: true },
      km: { weeks: [{ weekStart: '2026-12-27', km: 16 }], plannedKm: 10, avgKm: null }, week: { plannedCount: 1, completedCount: 1, workouts: [workout], ...more },
    } };
    return show(<AcademyMyView athleteId="a" />);
  };
  const rowOf = (name: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent!.includes(name));
  const sheets = () => asked.filter((k) => k.startsWith('/api/academy/workout?'));

  it('both are rows, both runs are in the km, and each opens its own sheet', async () => {
    const c = page(home('first one', { sameDay: [home('second one', { actualM: 6000, plannedM: 6000, workoutKey: 'k 2' })] }), { all: { plannedCount: 2, completedCount: 2, plannedKm: 16 } });
    expect(rowOf('second one')).toBeTruthy();
    expect(c.textContent).toContain('16');
    fireEvent.click(rowOf('second one')!);
    await vi.waitFor(() => expect(sheets().at(-1)).toBe(`/api/academy/workout?athleteId=a&date=${TUE}&workoutKey=k%202`));
    fireEvent.click(rowOf('first one')!);
    await vi.waitFor(() => expect(sheets().at(-1)).toBe(`/api/academy/workout?athleteId=a&date=${TUE}`));
  });
  it('one nobody can judge says so, and one workout a day is as before', () => {
    const c = page(home('first one', { sameDay: [home('second one', { status: { kind: 'upcoming' }, actualM: null, notJudged: true })] }));
    expect(c.textContent).toContain(he.academyMyView.notKnown);
    cleanup();
    const one = page(home('first one'));
    expect(one.textContent).not.toContain(he.academyMyView.notKnown);
    expect(rowOf('second one')).toBeUndefined();
  });
});
