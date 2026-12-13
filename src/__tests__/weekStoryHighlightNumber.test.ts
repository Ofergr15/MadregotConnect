import { describe, expect, it } from 'vitest';
import { highlightOf, type WeekNumbers } from '@/lib/week-story/model';
import { buildWeekSummary } from '@/lib/week-story/summary';

/**
 * The app read "biggest in N weeks" out of the highlight's Hebrew text. It is now a number
 * on every highlight (0 = not), and the text is exactly what it was for older builds.
 */
const base: WeekNumbers = {
  km: 40, runs: 4, seconds: 12000, dayKm: [], lastWeekKm: null, planShare: null,
  sessionsDone: null, sessionsPlanned: null, records: [], packRank: null,
};

describe('highlight.biggestInWeeks', () => {
  it('is the number on a bigWeek, with the same text as before', () => {
    expect(highlightOf(base, 9)).toEqual({ kind: 'bigWeek', text: 'השבוע הכי גדול שלך ב־9 שבועות!', biggestInWeeks: 9 });
  });

  it('is sent whatever the kind wins, and 0 when there is no streak', () => {
    expect(highlightOf({ ...base, records: [{ label: '10K', seconds: 0, previous: null }] }, 9)).toMatchObject({ kind: 'record', biggestInWeeks: 9 });
    expect(highlightOf(base, 3)).toMatchObject({ kind: 'easy', biggestInWeeks: 3 });
    expect(highlightOf(base)).toMatchObject({ kind: 'easy', biggestInWeeks: 0 });
    expect(typeof highlightOf(base, Number.NaN).biggestInWeeks).toBe('number');
    expect(highlightOf(base, Number.NaN).biggestInWeeks).toBe(0);
  });

  it('reaches the summary the routes send', () => {
    const run = (day: string, km: number) => ({ day, km, seconds: km * 330 });
    const history = Array.from({ length: 8 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 10, 24 - 7 * (i + 1)));
      return run(d.toISOString().slice(0, 10), 20);
    });
    const s = buildWeekSummary({
      window: { weekStart: '2026-11-23', weekEnd: '2026-11-29' },
      runs: [...history, run('2026-11-24', 21)], plan: null, records: [], packRank: null,
    })!;
    expect(s.highlight.kind).toBe('bigWeek');
    expect(s.highlight.biggestInWeeks).toBe(9);
  });
});
