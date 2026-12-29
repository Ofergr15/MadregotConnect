// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

/** The runs no workout took, on the week page (both layouts) and in the trainee's sheet: listed, and the week is not called empty. */

const h = vi.hoisted(() => ({ data: undefined as unknown, v2: false }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), apiHeaders: async () => ({}), useApi: () => ({ data: h.data, isLoading: false, error: undefined, mutate: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => h.v2 }));
vi.mock('@/components/profile/AthleteProgress', () => ({ AthleteProgress: () => null }));
const { WeekBoard } = await import('@/components/academy/book/WeekBoard');
const { MemberSheet } = await import('@/components/academy/MemberSheet');

const WORDS = { he, en };
type Lang = keyof typeof WORDS;
const LANGS: Lang[] = ['he', 'en'];
const open = (ui: ReactNode, lang: Lang = 'he') => render(<NextIntlClientProvider locale={lang} messages={WORDS[lang]} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);

const run = (activityId: string, date: string, distanceM: number | null = 6200) => ({ activityId, date, distanceM, durationSec: 2100, load: 40 });
const workout = (date: string, dayOfWeek: number, name: string) => ({
  date, dayOfWeek, name, compliance: { color: 'green', caret: null, ratio: 1, measure: 'distance' }, plannedM: 8000, actualM: 8100, plannedSec: null, actualSec: 2500,
  plannedPace: null, actualPace: null, onWatch: false, steps: [], note: null, activityId: `w-${date}`, load: null, plannedLoad: null, marks: {}, offLine: null, comment: null, plannedRpe: null,
});
const board = (over: object, lang: Lang = 'he') => {
  h.data = {
    weekStart: '2026-12-20', weekEnd: '2026-12-26', today: '2026-12-24', athlete: { id: 't1', name: 'Noa' }, coachName: null, thresholdSec: null, referenceSec: 252, fromClub: false,
    totals: { doneKm: 12.4, plannedKm: 0, doneCount: 0, plannedCount: 0, doneSec: 4200, plannedSec: 0, plannedLoad: null, doneLoad: null },
    workouts: [], restDays: [], unplanned: [], loadOk: false, test: null, canWatch: true, feedGap: null, joinedOn: null, canPlan: true, ...over,
  };
  return open(<WeekBoard athleteId="t1" />, lang).container;
};
const links = (c: Element) => [...c.querySelectorAll('a[href^="/dashboard/activities/"]')].map((a) => a.getAttribute('href')!.split('/').pop());

beforeEach(() => { h.v2 = false; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each([[false], [true]])('the week page, new layout: %s', (v2) => {
  beforeEach(() => { h.v2 = v2; });

  it.each(LANGS)('only runs, %s: no workouts in the week, never "no plan" (there may be a draft), and each run once with its own page', (lang) => {
    const c = board({ unplanned: [run('a', '2026-12-20'), run('b', '2026-12-22'), run('c', '2026-12-22', null)] }, lang);
    expect(links(c)).toEqual(['a', 'b', 'c']);
    expect(screen.getAllByText(WORDS[lang].trainee.week.unplanned)).toHaveLength(3);
    expect(screen.getByText(v2 ? WORDS[lang].trainee.week.empty : WORDS[lang].workoutBook.weekEmpty)).toBeTruthy();
    expect(screen.queryByText(WORDS[lang].academy.noPlanThisWeek)).toBeNull();
    expect(c.querySelector('[data-testid="empty-plan-coach"]')).toBeNull();
  });

  it('the trainee themselves still reads where the plan will come from', () => {
    const c = board({ unplanned: [run('a', '2026-12-20')], canPlan: false });
    expect(links(c)).toEqual(['a']);
    expect(c.querySelector('[data-testid="empty-plan-coach"]')).toBeTruthy();
  });

  it('nothing at all: the words it had', () => {
    const c = board({});
    expect(links(c)).toEqual([]);
    expect(screen.getByText(v2 ? he.trainee.week.empty : he.workoutBook.weekEmpty)).toBeTruthy();
    expect(screen.queryByText(he.academy.noPlanThisWeek)).toBeNull();
  });

  it('with workouts: a run comes after the workout of its day and before the next one', () => {
    const c = board({ workouts: [workout('2026-12-20', 0, 'Alpha'), workout('2026-12-22', 2, 'Bravo')], unplanned: [run('b', '2026-12-22'), run('a', '2026-12-20'), run('m', '2026-12-21')] });
    const order = [...c.querySelectorAll('button, a')].flatMap((e) => ['Alpha', 'Bravo'].find((n) => e.textContent!.includes(n))
      ?? (e.matches('a[href^="/dashboard/activities/"]') ? e.getAttribute('href')!.split('/').pop()! : []));
    expect(order).toEqual(['Alpha', 'a', 'm', 'Bravo', 'b']);
    expect(c.textContent).not.toContain(he.academy.noPlanThisWeek);
  });

  it('no runs: the same page whether the list is empty or not in the answer', () => {
    const workouts = [workout('2026-12-20', 0, 'Alpha'), workout('2026-12-22', 2, 'Bravo')];
    const some = board({ workouts }).innerHTML;
    cleanup();
    expect(board({ workouts, unplanned: undefined }).innerHTML).toBe(some);
    expect(some).not.toContain(he.trainee.week.unplanned);
  });
});

describe('the trainee\'s sheet', () => {
  const member = {
    athleteId: 't1', name: 'Noa', avatarUrl: null, groupName: null, hasWatch: true, hasGarmin: true, weekKm: 12.4, weekRuns: 2, weekDurationMin: 70, totalKm: 100, totalRuns: 10,
    plannedCount: 0, completedCount: 0, daysSinceActivity: 1, attention: [], academyCoachId: null, academyCoachName: null, academyCoachIds: [], academyCoachNames: [], groupId: null, band: null, paceOffsetSec: null, academyJoinedOn: null,
  };
  const loose = (id: string, date: string) => ({ id, date, distance: 6200, duration: 2200, movingDuration: 2100, averagePace: 339 });
  const row = { date: '2026-12-21', name: 'Alpha', completed: false, distance: { status: 'unknown', plannedMin: 8000, plannedMax: 8000, actual: null }, duration: { status: 'unknown', planned: 0, actual: null }, pace: { status: 'unknown', plannedMin: null, plannedMax: null, actual: null }, score: 0 };
  const sheet = (week: object, lang: Lang = 'he') => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ athletes: [{ athleteId: 't1', week }] }) })));
    open(<MemberSheet member={member as never} weekStart="2026-12-20" onOpenChange={() => {}} />, lang);
  };

  it.each(LANGS)('the runs its answer already holds are listed by date, %s', async (lang) => {
    sheet({ workouts: [], unmatched: [loose('b', '2026-12-22'), loose('a', '2026-12-20')] }, lang);
    await waitFor(() => expect(links(document.body)).toEqual(['a', 'b']));
    expect(screen.getAllByText(WORDS[lang].trainee.week.unplanned)).toHaveLength(2);
    expect(document.body.textContent).toContain('6.2');
    expect(screen.getByText(WORDS[lang].academy.noPlannedWorkouts)).toBeTruthy();
  });

  it.each(LANGS)('a day with two workouts: both are rows, a run of the second is not "not planned", and one nobody can judge says so, %s', async (lang) => {
    const evening = { ...row, name: 'Evening', completed: true, actual: { id: 'b' }, distance: { ...row.distance, actual: 6000 } };
    sheet({ workouts: [row], sameDay: [evening], unmatched: [loose('b', '2026-12-21'), loose('a', '2026-12-20')] }, lang);
    await waitFor(() => expect(screen.getByText('Evening')).toBeTruthy());
    expect(screen.getByText('Alpha').compareDocumentPosition(screen.getByText('Evening')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(links(document.body)).toEqual(['a']);
    expect(screen.getAllByText(WORDS[lang].academy.notCompleted)).toHaveLength(1);
    cleanup();
    sheet({ workouts: [{ ...row, notJudged: true }], sameDay: [{ ...row, name: 'Evening', notJudged: true }], unmatched: [loose('b', '2026-12-21')] }, lang);
    await waitFor(() => expect(screen.getAllByText(WORDS[lang].academyCompliance.notKnown)).toHaveLength(2));
    expect(screen.queryByText(WORDS[lang].academy.notCompleted)).toBeNull();
    expect(links(document.body)).toEqual(['b']);
  });

  it('an answer with one workout a day draws what it always drew', async () => {
    sheet({ workouts: [row, { ...row, date: '2026-12-22', name: 'Beta', completed: true, distance: { ...row.distance, actual: 8100 } }], unmatched: [loose('a', '2026-12-20')] });
    await waitFor(() => expect(screen.getByText('Beta')).toBeTruthy());
    expect([...document.querySelectorAll('.divide-y > *')].map((e) => e.outerHTML)).toMatchSnapshot();
  });

  it('no such runs, or an answer without the list: as it was', async () => {
    sheet({ workouts: [row] });
    await waitFor(() => expect(screen.getByText('Alpha')).toBeTruthy());
    expect(links(document.body)).toEqual([]);
    expect(screen.queryByText(he.trainee.week.unplanned)).toBeNull();
  });
});
