// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

/** The week board and the workout sheet when a part of the answer was not read: one line that names it, and a retry. */

const h = vi.hoisted(() => ({ data: undefined as unknown, mutate: vi.fn(async () => {}) }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<object>()), useApi: () => ({ data: h.data, isLoading: false, error: undefined, mutate: h.mutate }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/trainee/v2', () => ({ useTraineeV2: () => true }));
const { WeekBoard } = await import('@/components/academy/book/WeekBoard');
const { FeelAndTalk } = await import('@/components/trainee/FeelAndTalk');
const { WorkoutPlanSheet } = await import('@/components/academy/WorkoutPlanSheet');
const { TraineeReadiness } = await import('@/components/academy/readiness/TraineeReadiness');
const { ReadinessBoard } = await import('@/components/academy/readiness/ReadinessBoard');

const open = (ui: ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{ui}</NextIntlClientProvider>);
const retry = () => screen.queryByRole('button', { name: he.loadError.retry });
beforeEach(() => h.mutate.mockClear());
afterEach(cleanup);

describe('the week board', () => {
  const say = (parts: string) => `חלק מהסימנים של השבוע לא נטענו: ${parts}.`;
  const line = say('תחושה');
  const board = (over: object) => {
    h.data = {
      weekStart: '2026-12-20', weekEnd: '2026-12-26', today: '2026-12-24', athlete: { id: 't1', name: 'Noa' }, coachName: null, thresholdSec: null, referenceSec: 252, fromClub: false,
      totals: { doneKm: 0, plannedKm: 0, doneCount: 0, plannedCount: 0, doneSec: 0, plannedSec: 0, plannedLoad: null, doneLoad: null },
      workouts: [], restDays: [], unplanned: [], loadOk: false, test: null, canWatch: true, feedGap: null, joinedOn: null, canPlan: false, ...over,
    };
    open(<WeekBoard athleteId="t1" />);
  };

  it('all read: no line', () => {
    board({});
    expect(screen.getByText(he.trainee.week.empty)).toBeTruthy();
    expect(screen.queryByText(line)).toBeNull();
    expect(retry()).toBeNull();
  });

  it('marks not read: the line, a retry, and the week itself', () => {
    board({ marksMissing: true });
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByText(he.trainee.week.empty)).toBeTruthy();
    fireEvent.click(retry()!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ otherMarksMissing: true }, 'תגובות ושיאים'],
    [{ marksMissing: true, otherMarksMissing: true }, 'תחושה, תגובות ושיאים'],
    [{ otherMarksMissing: true, otherMarksParts: ['reviews'] }, 'תגובות'],
    [{ marksMissing: true, otherMarksMissing: true, otherMarksParts: ['records'] }, 'תחושה ושיאים'],
  ])('%j: one line, and it names only what was not read', (over, parts) => {
    board(over);
    expect(screen.getByText(say(parts))).toBeTruthy();
    expect(screen.getAllByText(/לא נטענו/)).toHaveLength(1);
    fireEvent.click(retry()!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('the coach\'s readiness', () => {
  const detail = (over: object) => {
    h.data = {
      today: '2026-12-24', athleteId: 't1', name: 'Noa', gender: 'female', status: { kind: 'ok' },
      numbers: { fitness: 47, fatigue: 50, form: -3, ramp: 1, bandKey: 'maintain', rampWordKey: 'maintaining', heavyLastWeek: false },
      series: [{ date: '2026-12-16', fitness: 46, fatigue: 48 }, { date: '2026-12-23', fitness: 47, fatigue: 50 }],
      projection: { series: [{ date: '2026-12-26', fitness: 47, fatigue: 49 }, { date: '2027-01-02', fitness: 48, fatigue: 51 }], nextWeekLoad: 300, projectedForm: -3, verdict: 'hold' },
      feel: { face: null, effort: null, n: 0, pain: false, weekDone: 1, weekPlanned: 3 },
      body: {
        rhr: { today: null, isToday: false, date: null, missing: null, judged: false, range: null, aboveRun: 0, flag: false },
        sleep: { last: null, range: null, date: null, missing: null, judged: false },
      },
      pace: { suggestion: null, held: null, gate: { paused: false, reasons: [] } }, ...over,
    };
    open(<TraineeReadiness athleteId="t1" name="Noa" onClose={() => {}} onApprove={() => {}} />);
  };

  it('nights or new runs not read: the line with a retry, and no advice on load', () => {
    detail({ gateUnread: true });
    expect(screen.getByText(he.loadError.partial)).toBeTruthy();
    expect(screen.getByText(/אין כאן המלצה על עומס/)).toBeTruthy();
    expect(screen.queryByText(/לא מוסיפים עומס/)).toBeNull();
    fireEvent.click(retry()!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it('the board of all: the line with a retry, only then', () => {
    const board = (over: object) => {
      h.data = { today: '2026-12-24', rows: [], alert: null, ...over };
      open(<ReadinessBoard scope="" onOpen={() => {}} onLightWeek={() => {}} onWrite={() => {}} />);
    };
    board({});
    expect(retry()).toBeNull();
    cleanup();
    board({ gateUnread: true });
    fireEvent.click(retry()!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });
});

describe('the workout sheet', () => {
  const words = he.academy.workoutPlanSheet;
  const sheet = (feedback: object | null, over: object) => {
    h.data = {
      sheet: {
        date: '2026-12-22', name: 'Easy', status: { kind: 'done' }, badge: null, startClock: null, locationName: null, activityId: null, route: null, chart: null, steps: [],
        distance: { plannedMinM: 10000, plannedMaxM: 10000, actualM: 10000, verdict: null }, pace: null, time: null, feedback,
      },
      ...over,
    };
    open(<WorkoutPlanSheet athleteId="t1" date="2026-12-22" coachName="Dana Levi" onOpenChange={() => {}} onOpenThread={() => {}} />);
  };

  it('read, and no review: as before', async () => {
    sheet(null, {});
    expect(await screen.findByText(words.noFeedbackYet)).toBeTruthy();
    expect(screen.queryByText(words.reviewUnread)).toBeNull();
    expect(retry()).toBeNull();
  });

  it('not read: says so with a retry, never "no feedback yet"', async () => {
    sheet(null, { reviewUnread: true });
    expect(await screen.findByText(words.reviewUnread)).toBeTruthy();
    expect(screen.queryByText(words.noFeedbackYet)).toBeNull();
    fireEvent.click(retry()!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it('a review that was read: only the review', async () => {
    sheet({ text: 'Well done', mentorName: 'Dana Levi' }, {});
    expect(await screen.findByText('Well done')).toBeTruthy();
    expect(screen.queryByText(words.reviewUnread)).toBeNull();
  });
});

describe('"how did it feel"', () => {
  const words = he.trainee.feel;
  const run = { activity: { id: 'run', garminId: 777 }, feelPrefill: null };
  const read = { ...run, feedback: { feel: 1, difficulty: 8, pain: true } };
  const unread = { ...run, activity: { id: 'run', garminId: null }, feedback: null, feedbackUnread: true };
  const onRetry = vi.fn();
  const ui = (data: object) => (
    <NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">
      <FeelAndTalk athleteId="t1" date="2026-12-22" dayLabel="שלישי" workoutName="Easy" coachName={null} data={data as never} onClose={() => {}} onRetry={onRetry} />
    </NextIntlClientProvider>
  );
  const pain = () => screen.queryByRole('switch', { name: words.pain });

  it('read: the form, and no line', () => {
    render(ui(read));
    expect(pain()?.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText(words.answerUnread)).toBeNull();
  });

  it('not read: the line and a retry, no form; read again: the form opens on the saved answer, pain included', () => {
    const { rerender } = render(ui(unread));
    expect(screen.getByText(words.answerUnread)).toBeTruthy();
    expect(pain()).toBeNull();
    fireEvent.click(retry()!);
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(ui(read));
    expect(screen.queryByText(words.answerUnread)).toBeNull();
    expect(pain()?.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: he.trainee.feel.faces[1] }).getAttribute('aria-checked')).toBe('true');
  });

  it('the run itself was not read, and no mark says so: once it comes the form opens on the saved answer', () => {
    const { rerender } = render(ui({ activity: null, feelPrefill: null, feedback: null }));
    expect(pain()).toBeNull();
    expect(retry()).toBeNull();
    rerender(ui(read));
    expect(pain()?.getAttribute('aria-checked')).toBe('true');
  });

  it('a later read that fails and comes back keeps what the runner tapped', () => {
    const { rerender } = render(ui(read));
    fireEvent.click(pain()!);
    rerender(ui(unread));
    rerender(ui(read));
    expect(pain()?.getAttribute('aria-checked')).toBe('false');
  });

  it('the run was not read: why there is no form, and a retry that brings it with the saved pain', () => {
    const { rerender } = render(ui({ activity: null, feelPrefill: null, feedback: null, runUnread: true }));
    expect(screen.getByText(words.runUnread)).toBeTruthy();
    expect(pain()).toBeNull();
    onRetry.mockClear();
    fireEvent.click(retry()!);
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(ui(read));
    expect(screen.queryByText(words.runUnread)).toBeNull();
    expect(pain()?.getAttribute('aria-checked')).toBe('true');
  });
});
