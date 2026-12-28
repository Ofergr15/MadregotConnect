// @vitest-environment happy-dom
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/**
 * An academy-only trainee has the v2 screens without the switch: the week and the workout inside their own board follow.
 * A coach opens the same two components from the coach's pages, and nothing changes there while the switch is off.
 */
const h = vi.hoisted(() => ({ asked: [] as string[], board: {} as unknown, workout: {} as { data?: unknown; error?: unknown }, params: '' }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<object>()),
  apiHeaders: async () => ({}),
  useApi: (k: string | null) => {
    if (k) h.asked.push(k);
    const base = { data: undefined, error: undefined, isLoading: false, isValidating: false, mutate: async () => undefined };
    // The week after is not read: the week before it stays on screen, as keepPreviousData leaves it.
    if (k?.startsWith('/api/academy/week-board')) return { ...base, data: h.board, error: k.includes('weekStart=2026-12-27') ? new Error('boom') : undefined };
    if (k?.startsWith('/api/academy/workout?')) return { ...base, ...h.workout };
    if (k?.startsWith('/api/academy/me')) return { ...base, data: { isMember: true, athlete: { athleteId: 't1' } } };
    return base;
  },
}));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => false }));
vi.mock('@/lib/use-athlete-id', () => ({ useAthleteId: () => 'coach' }));
vi.mock('@/components/academy/TraineeHeader', () => ({ TraineeHeader: () => null }));
const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams(h.params) }));
const { TraineeBoard } = await import('@/components/trainee/TraineeBoard');
const { default: WeekPage } = await import('@/app/(app)/dashboard/academy/week/page');

const done = {
  date: '2026-12-22', dayOfWeek: 2, name: 'Alpha', compliance: { color: 'green', caret: null, ratio: 1, measure: 'distance' }, plannedM: 8000, actualM: 8100, plannedSec: null, actualSec: 2500,
  plannedPace: null, actualPace: null, onWatch: false, steps: [], note: null, activityId: 'r1', load: null, plannedLoad: null, marks: {}, offLine: null, comment: null, plannedRpe: null,
};
const draw = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const tapDay = (c: Element) => fireEvent.click([...c.querySelectorAll('button')].find((b) => b.textContent!.includes('Alpha'))!);
const text = () => document.body.textContent ?? '';

beforeEach(() => {
  h.asked = []; h.workout = {}; h.params = '';
  h.board = {
    weekStart: '2026-12-20', weekEnd: '2026-12-26', today: '2026-12-24', athlete: { id: 't1', name: 'Noa' }, coachName: null, thresholdSec: null, referenceSec: 252, fromClub: false,
    totals: { doneKm: 8.1, plannedKm: 8, doneCount: 1, plannedCount: 1, doneSec: 2500, plannedSec: 0, plannedLoad: null, doneLoad: null },
    workouts: [done], restDays: [{ date: '2026-12-21' }], unplanned: [], loadOk: false, test: null, canWatch: true, feedGap: null, joinedOn: null, canPlan: false,
  };
});
afterEach(cleanup);

describe('the switch is off', () => {
  it("the trainee's own board: the v2 week, and a done workout opens its summary", () => {
    const c = draw(<TraineeBoard athleteId="t1" view="week" openDate={null} />).container;
    expect(text()).toContain('מנוחה'); // the rest day has a row only in the v2 week
    tapDay(c);
    expect(h.asked.some((k) => k.startsWith('/api/academy/workout?athleteId=t1&date=2026-12-22'))).toBe(true);
    expect(text()).toContain(he.workoutBook.loading);
  });

  it('that summary not read: said with a retry, not "loading" for ever', () => {
    h.workout = { error: new Error('boom') };
    tapDay(draw(<TraineeBoard athleteId="t1" view="week" openDate={null} />).container);
    expect(text()).toContain(he.loadError.title);
    expect(text()).not.toContain(he.workoutBook.loading);
  });

  it('an arrow to a week that was not read: said, and the week on screen stays', () => {
    const ui = draw(<TraineeBoard athleteId="t1" view="week" openDate={null} />);
    expect(text()).not.toContain(he.workoutBook.error.load);
    fireEvent.click(ui.getByRole('button', { name: he.workoutBook.nextWeek }));
    expect(ui.getByRole('status').textContent).toContain(he.workoutBook.error.load);
    expect(text()).toContain('Alpha');
  });

  it("a coach on a trainee's week: the week and the workout they had", () => {
    h.params = 'athleteId=t1';
    h.board = { ...(h.board as object), canPlan: true };
    const c = draw(<WeekPage />).container;
    expect(text()).toContain(he.workoutBook.weekTitle);
    expect(text()).not.toContain('מנוחה');
    tapDay(c);
    expect(text()).toContain(he.workoutBook.change);
    expect(h.asked.filter((k) => k.startsWith('/api/academy/workout?'))).toEqual([]);
  });

  it("only the trainee's own screens ask for it", () => {
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((n) => { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== '__tests__') walk(p); } else if (p.endsWith('.tsx')) files.push(p); });
    walk('src');
    const asks = files.filter((f) => /<(WeekBoard|TraineeWorkout)\b[^>]*?\btraineeV2\b/.test(readFileSync(f, 'utf8').replace(/=>/g, '')));
    expect(asks.map((f) => f.split('/').pop()).sort()).toEqual(['TraineeBoard.tsx', 'TraineeToday.tsx', 'WeekBoard.tsx']);
  });
});
