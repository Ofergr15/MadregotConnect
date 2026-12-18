import { describe, expect, it } from 'vitest';
import { lastWeekBlock, nextSessionBlock, type RunRow, type WeeklyBody } from '@/lib/feed/top';
import type { WeekSession } from '@/lib/plans/workout-parsing';

// The two feed-top builders feedTopBlocks.test.ts does not cover. Synthetic data only.

const SUNDAY = '2026-03-08';
const TUESDAY = '2026-03-10';
const WEDNESDAY = '2026-03-11';

const session = (key: string, dayOfWeek: number, over: Partial<WeekSession> = {}): WeekSession => ({
  key, dayOfWeek, name: key, type: 'easy', kind: null, partIndex: 1, partCount: 1, optional: false,
  kmMin: 10, kmMax: 12, kmFrom: 'plan' as WeekSession['kmFrom'], durationSec: 0, steps: [], ...over,
});
const weekly = (sessions: WeekSession[], over: Partial<WeeklyBody> = {}): WeeklyBody => ({
  currentWeekStart: SUNDAY, hasPlan: true, sessions, ...over,
});
const run = (distance: number | null, over: Partial<RunRow> = {}): RunRow => ({
  id: 'r1', start_time: `${TUESDAY}T06:00:00+00:00`, distance, duration: 3000, ...over,
});

const tue = session('tue', 2);
const wed = session('wed', 3);

describe('nextSessionBlock', () => {
  it('draws nothing without a weekly body, without a plan, or while the runs are unknown', () => {
    expect(nextSessionBlock(null, [], [], TUESDAY, 8)).toBeNull();
    expect(nextSessionBlock(weekly([tue], { hasPlan: false }), [], [], TUESDAY, 8)).toBeNull();
    expect(nextSessionBlock(weekly([tue]), null, [], TUESDAY, 8)).toBeNull();
  });

  it('names today\'s session while it is still to be run', () => {
    const b = nextSessionBlock(weekly([tue, wed], { hasClubPlan: true }), [], null, TUESDAY, 8);
    expect(b).toMatchObject({
      weekStart: SUNDAY, hasClubPlan: true, doneToday: null,
      next: { date: TUESDAY, isToday: true, index: 1, total: 1, asksRsvp: false, lineupWeekStart: SUNDAY },
    });
    expect(b?.next?.session).toBe(tue);
  });

  it('draws nothing on a rest day, and a session with no distance counts as rest', () => {
    expect(nextSessionBlock(weekly([wed]), [], [], TUESDAY, 8)).toBeNull();
    expect(nextSessionBlock(weekly([session('rest', 2, { kmMin: 0, kmMax: 0 })]), [], [], TUESDAY, 8)).toBeNull();
  });

  it('turns to tomorrow at 20:00, across the plan week boundary for the lineup week', () => {
    expect(nextSessionBlock(weekly([tue, wed]), [], [], TUESDAY, 19)?.next?.date).toBe(TUESDAY);
    expect(nextSessionBlock(weekly([tue, wed]), [], [], TUESDAY, 20)?.next).toMatchObject({ date: WEDNESDAY, isToday: false });
    const nextSunday = nextSessionBlock(weekly([session('sun', 7)]), [], [], '2026-03-14', 20);
    expect(nextSunday?.next).toMatchObject({ date: '2026-03-15', lineupWeekStart: '2026-03-15' });
  });

  it('asks "coming?" on a team day; a one-day session asks only when it is a quality one', () => {
    const asks = (s: WeekSession, teamDays: number[]) => nextSessionBlock(weekly([s]), [], teamDays, TUESDAY, 8)?.next?.asksRsvp;
    const daySession = (quality: boolean) => session('day', 2, { daySession: { quality } as unknown as WeekSession['daySession'] });
    expect(asks(tue, [2])).toBe(true);
    expect(asks(tue, [4])).toBe(false);
    expect(asks(daySession(true), [])).toBe(true);
    expect(asks(daySession(false), [2])).toBe(false);
  });

  it('shows today as done, summing its runs and preferring moving time', () => {
    const runs = [
      run(6000, { moving_duration: 1800 }),
      run(4000, { id: 'r2', duration: 1200 }),
      run(9000, { id: 'yesterday', start_time: '2026-03-09T06:00:00+00:00' }),
    ];
    const b = nextSessionBlock(weekly([tue]), runs, [], TUESDAY, 10);
    expect(b?.next).toBeNull();
    expect(b?.doneToday).toEqual({ session: tue, km: 10, sec: 3000, pace: 300, runId: 'r1' });
  });

  it('keeps today\'s ✓ above tomorrow\'s session in the evening', () => {
    const b = nextSessionBlock(weekly([tue, wed]), [run(10000)], [], TUESDAY, 20);
    expect(b?.next?.date).toBe(WEDNESDAY);
    expect(b?.doneToday?.session).toBe(tue);
  });

  it('with nothing next, a run counts as the session only from 75% of its short end', () => {
    expect(nextSessionBlock(weekly([tue]), [run(7500)], [], TUESDAY, 10)?.doneToday?.km).toBe(7.5);
    expect(nextSessionBlock(weekly([tue]), [run(7400)], [], TUESDAY, 10)).toBeNull();
  });

  it('answers pace 0 and a null run id rather than NaN or undefined when the row lacks them', () => {
    const b = nextSessionBlock(weekly([tue]), [run(10000, { id: undefined, duration: null })], [], TUESDAY, 10);
    expect(b?.doneToday).toMatchObject({ sec: 0, pace: 0, runId: null });
  });
});

describe('lastWeekBlock', () => {
  const SATURDAY = '2026-03-14';
  const access = { tester: false, preview: true };
  const act = (date: string, km: number) => ({
    id: date, activity_type: 'running', start_time: `${date}T06:00:00+00:00`, distance: km * 1000, duration: km * 300,
  });
  const night = (date: string, hours: number, rhr: number) => ({ date, sleep_seconds: hours * 3600, resting_hr: rhr });

  it('draws nothing for a week with no runs, even when the week before had some', () => {
    expect(lastWeekBlock(SATURDAY, [], [], false, access)).toBeNull();
    expect(lastWeekBlock(SATURDAY, [act('2026-03-07', 10)], [], true, access)).toBeNull();
  });

  it('reports the seven days ending on the anchor, with that week\'s nights averaged in', () => {
    const b = lastWeekBlock(
      SATURDAY,
      [act('2026-03-07', 30), act('2026-03-08', 10), act(SATURDAY, 20)],
      [night('2026-03-07', 2, 90), night('2026-03-08', 6, 50), night(SATURDAY, 8, 54)],
      false,
      access,
    );
    expect(b).toMatchObject({ anchor: SATURDAY, previous: null, access });
    expect(b?.dismissKey).toContain(SATURDAY);
    expect(b?.report).toMatchObject({
      from: '2026-03-08', to: SATURDAY, runs: 2, km: 30, paceSeconds: 300, sleepSeconds: 7 * 3600, restingHr: 52,
    });
  });

  it('adds the week before only when asked, with no day in both reports', () => {
    const acts = [act('2026-03-01', 5), act('2026-03-07', 30), act('2026-03-08', 10)];
    const b = lastWeekBlock(SATURDAY, acts, [night('2026-03-07', 7, 48)], true, access);
    expect(b?.report).toMatchObject({ runs: 1, km: 10, sleepSeconds: null });
    expect(b?.previous).toMatchObject({ from: '2026-03-01', to: '2026-03-07', runs: 2, km: 35, sleepSeconds: 7 * 3600, restingHr: 48 });
  });
});
