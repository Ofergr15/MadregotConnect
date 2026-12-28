// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import { reminderLines, type ReminderCard } from '@/lib/academy/morning-reminder';

/** "Their plan is written outside the system": the week list, the workout's sheet and the reminder say nothing of the watch; with no mark, as before. */

const h = vi.hoisted(() => ({ data: undefined as unknown, v2: false }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: h.data, isLoading: false, error: undefined, mutate: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => h.v2 }));
vi.mock('@/components/profile/AthleteProgress', () => ({ AthleteProgress: () => null }));
const { WeekBoard } = await import('@/components/academy/book/WeekBoard');

const workout = (date: string, dayOfWeek: number, name: string, onWatch: boolean) => ({
  date, dayOfWeek, name, compliance: { color: 'grey', caret: null, ratio: null, measure: 'distance' }, plannedM: 8000, actualM: null, plannedSec: null, actualSec: null,
  plannedPace: null, actualPace: null, onWatch, steps: [], note: null, activityId: null, load: null, plannedLoad: null, marks: {}, offLine: null, comment: null, plannedRpe: null,
});
const board = (over: object) => {
  h.data = {
    weekStart: '2026-12-20', weekEnd: '2026-12-26', today: '2026-12-23', athlete: { id: 't1', name: 'Trainee' }, coachName: null, thresholdSec: null, referenceSec: 252, fromClub: false,
    totals: { doneKm: 0, plannedKm: 24, doneCount: 0, plannedCount: 3, doneSec: 0, plannedSec: 0, plannedLoad: null, doneLoad: null },
    workouts: [workout('2026-12-23', 3, 'Alpha', false), workout('2026-12-24', 4, 'Bravo', true), workout('2026-12-26', 6, 'Charlie', false)],
    restDays: [], unplanned: [], loadOk: false, test: null, canWatch: true, feedGap: null, joinedOn: null, canPlan: true, ...over,
  };
  return render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem"><WeekBoard athleteId="t1" /></NextIntlClientProvider>).container;
};
const WATCH = /שעון|Garmin|גרמין/;
/** The page's words with the sheet of the first workout open. */
const opened = (c: Element) => {
  fireEvent.click([...c.querySelectorAll('button')].find((b) => b.textContent!.includes('Alpha'))!);
  return document.body.textContent!;
};

beforeEach(() => { h.v2 = false; });
afterEach(cleanup);

describe.each([[false], [true]])('the week list, new layout: %s', (v2) => {
  beforeEach(() => { h.v2 = v2; });
  it('marked: the workouts and their days, and not a word of the watch, in the list or in the open workout', () => {
    const c = board({ monitorOnly: true });
    for (const name of ['Alpha', 'Bravo', 'Charlie']) expect(c.textContent).toContain(name);
    expect(c.textContent).toContain(v2 ? he.trainee.week.today : he.workoutBook.today);
    expect(c.textContent).not.toMatch(WATCH);
    expect(opened(c)).not.toMatch(WATCH);
  });
  it('no mark: the words of before', () => {
    const c = board({});
    if (!v2) expect(c.textContent!.split(he.workoutBook.notOnWatch).length - 1).toBe(2);
    else expect(c.textContent).toContain(he.trainee.week.onWatch);
    expect(opened(c)).toMatch(WATCH);
  });
});

describe('the reminder', () => {
  const CARD: ReminderCard = { title: 'Easy', distanceM: 8000, durationSec: 2700, paceSec: null, paceOf: 'run', kind: 'easy', onWatch: false };
  const keys = (card: ReminderCard) => reminderLines({ card, when: 'today', body: null, form: null }).facts.map((f) => f.key.split('.').pop());
  it('one workout or two, sent or not: the numbers stay and the watch is not named', () => {
    for (const onWatch of [false, true]) {
      const one = { ...CARD, onWatch }, two = { ...one, sameDay: [{ ...CARD, title: 'Second' }] };
      expect(keys({ ...one, monitorOnly: true })).toEqual(['km', 'min']);
      expect(keys({ ...two, monitorOnly: true })).toEqual(['km', 'min']);
      expect(keys(one)).toEqual(['km', 'min', onWatch ? 'onWatch' : 'notOnWatch']);
      expect(keys(two)).toEqual(['km', 'min', onWatch ? 'someOnWatch' : 'notOnWatch']);
    }
  });
});
