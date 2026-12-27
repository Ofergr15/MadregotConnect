import { describe, expect, it } from 'vitest';
import { DEFAULT_WEEK, PLAN_WEEK, weekChoiceOf } from '@/lib/week-choice';
import { activityWeekStart, computeWeekStreak, SUNDAY_WEEK } from '@/lib/utils';
import { lastClosedWindow, planWeekOfSummary, summaryWindow } from '@/lib/week-story/summary';

describe('weekChoiceOf', () => {
  const of = (q: string) => weekChoiceOf(new Request(`http://x/api/y${q}`));
  it('is Sunday only for week=plan', () => {
    expect(of('?week=plan')).toBe(PLAN_WEEK);
    for (const q of ['', '?week=', '?week=PLAN', '?week=sunday', '?week=2026-12-20', '?weekStart=plan']) expect(of(q), q).toBe(DEFAULT_WEEK);
    expect(DEFAULT_WEEK.echo).toEqual({});
  });
});

describe('computeWeekStreak with a start day', () => {
  const runs = ['2026-12-08T06:00:00Z', '2026-12-19T23:30:00Z', '2026-12-20T00:30:00Z'];
  const now = new Date('2026-12-20T10:00:00Z');
  it('counts Sunday keys, which read 0 against the Monday week', () => {
    const sundays = new Set(runs.map((r) => activityWeekStart(r, SUNDAY_WEEK)));
    expect(computeWeekStreak(sundays, now, SUNDAY_WEEK)).toBe(3);
    expect(computeWeekStreak(sundays, now)).toBe(0);
  });
  it('is the Monday streak without it', () => {
    expect(computeWeekStreak(new Set(runs.map((r) => activityWeekStart(r))), now)).toBe(2);
  });
});

describe('the summary windows of a Sunday week', () => {
  const week = { weekStart: '2026-12-13', weekEnd: '2026-12-19' };
  it('open on Saturday 19:00 and close at the end of Sunday', () => {
    expect(summaryWindow('2026-12-19', 18, SUNDAY_WEEK)).toBeNull();
    expect(summaryWindow('2026-12-19', 19, SUNDAY_WEEK)).toEqual(week);
    expect(summaryWindow('2026-12-20', 23, SUNDAY_WEEK)).toEqual(week);
    expect(summaryWindow('2026-12-21', 0, SUNDAY_WEEK)).toBeNull();
  });
  it('the last closed week, on every day', () => {
    expect(lastClosedWindow('2026-12-19', 18, SUNDAY_WEEK)).toEqual({ weekStart: '2026-12-06', weekEnd: '2026-12-12' });
    for (const d of ['2026-12-20', '2026-12-21', '2026-12-23', '2026-12-25']) expect(lastClosedWindow(d, 12, SUNDAY_WEEK), d).toEqual(week);
  });
  it('is its own plan week; a Monday week still belongs to the Sunday before', () => {
    expect(planWeekOfSummary(week)).toBe('2026-12-13');
    expect(planWeekOfSummary({ weekStart: '2026-12-14', weekEnd: '2026-12-20' })).toBe('2026-12-13');
  });
});
