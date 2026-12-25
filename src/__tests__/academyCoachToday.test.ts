import { describe, expect, it } from 'vitest';
import { buildCoachBoard, type FeedbackRow } from '@/lib/academy/coach-today';
import type { AthleteAdherence, WorkoutAdherenceRow } from '@/lib/academy/report';

// Saturday 17 Oct 2026 — the last day of a Sunday-first plan week.
const TODAY = '2026-10-17';

function row(date: string, completed: boolean, extra: Partial<WorkoutAdherenceRow> = {}): WorkoutAdherenceRow {
  return {
    date,
    name: 'ריצה',
    completed,
    planned: { date, name: 'ריצה', distanceMin: 8000, distanceMax: 10000, durationSec: 3000 },
    actual: completed ? { id: `a-${date}`, date, distance: 9000, duration: 2700, averagePace: 300, averageHr: 150 } : null,
    distance: { status: 'ok', plannedMin: 8000, plannedMax: 10000, actual: completed ? 9000 : null, pct: 1 },
    duration: { status: 'ok', planned: 3000, actual: null, pct: null, estimated: true },
    pace: { status: 'ok', plannedMin: null, plannedMax: null, comparedMin: null, comparedMax: null, actual: null },
    score: completed ? 1 : 0,
    ...extra,
  } as WorkoutAdherenceRow;
}

const athlete = (id: string, name: string, workouts: WorkoutAdherenceRow[]): AthleteAdherence => ({
  athleteId: id,
  name,
  week: { plannedCount: workouts.length, completedCount: workouts.filter((w) => w.completed).length, completionRate: 0, avgScore: 0, workouts },
});

const fb = (over: Partial<FeedbackRow>): FeedbackRow => ({
  athlete_id: 'x', created_at: `${TODAY}T08:00:00Z`, feel: 3, difficulty: 5, pain: false, pain_detail: null,
  wants_feedback: false, comment: null, coach_reply: null, ...over,
});

describe('buildCoachBoard', () => {
  it('puts a trainee who missed in a row first, and says how many', () => {
    const { trainees } = buildCoachBoard({
      today: TODAY,
      reports: [[
        athlete('ok', 'Noa', [row('2026-10-13', true), row('2026-10-15', true), row(TODAY, true)]),
        athlete('gone', 'Raz', [row('2026-10-13', false), row('2026-10-15', false), row(TODAY, false)]),
      ]],
      feedback: [],
    });
    expect(trainees[0].athleteId).toBe('gone');
    expect(trainees[0].reasons).toContainEqual({ kind: 'missedStreak', count: 3 });
    expect(trainees[0].today.state).toBe('notyet');
    expect(trainees[1].reasons).toEqual([]);
    expect(trainees[1].today.state).toBe('done');
  });

  it('what they missed before they came back from an injury is no streak', () => {
    const streak = (back?: Map<string, string>) => buildCoachBoard({
      today: TODAY, feedback: [], back,
      reports: [[athlete('a', 'A', [row('2026-10-12', false), row('2026-10-13', false), row('2026-10-15', false), row('2026-10-16', false)])]],
    }).trainees[0].reasons;
    expect(streak()).toEqual([{ kind: 'missedStreak', count: 4 }]);
    expect(streak(new Map([['other', TODAY]]))).toEqual([{ kind: 'missedStreak', count: 4 }]);
    expect(streak(new Map([['a', '2026-10-15']]))).toEqual([{ kind: 'missedStreak', count: 2 }]);
    expect(streak(new Map([['a', '2026-10-16']]))).toEqual([]); // one is no streak
  });

  it('draws the last seven days with rest days grey and today last', () => {
    const { trainees } = buildCoachBoard({
      today: TODAY,
      reports: [[athlete('a', 'A', [row('2026-10-12', true), row('2026-10-14', false)])]],
      feedback: [],
    });
    const strip = trainees[0].strip;
    expect(strip).toHaveLength(7);
    expect(strip[6].date).toBe(TODAY);
    expect(strip.find((d) => d.date === '2026-10-12')?.state).toBe('done');
    expect(strip.find((d) => d.date === '2026-10-14')?.state).toBe('missed');
    expect(strip.find((d) => d.date === '2026-10-13')?.state).toBe('rest');
  });

  it('flags recent pain and an unanswered request, not an answered one', () => {
    const { trainees } = buildCoachBoard({
      today: TODAY,
      reports: [[athlete('y', 'Yoav', [row(TODAY, true)]), athlete('n', 'Noa', [row(TODAY, true)])]],
      feedback: [
        fb({ athlete_id: 'y', pain: true, pain_detail: 'ברך' }),
        fb({ athlete_id: 'n', wants_feedback: true, coach_reply: 'כל הכבוד' }),
      ],
    });
    const yoav = trainees.find((t) => t.athleteId === 'y')!;
    // `level` is a pain level; workout_feedback has none (difficulty 5 is the run's RPE).
    expect(yoav.reasons).toContainEqual({ kind: 'pain', detail: 'ברך', level: null });
    expect(trainees.find((t) => t.athleteId === 'n')!.reasons).toEqual([]);
  });

  it("counts this plan week's km, done against planned", () => {
    const { trainees } = buildCoachBoard({
      today: TODAY,
      reports: [[athlete('a', 'A', [row('2026-10-11', true), row('2026-10-14', false), row('2026-10-04', true)])]],
      feedback: [],
    });
    expect(trainees[0].weekKm).toEqual({ done: 9, planned: 18, plannedMin: 18, plannedMax: 18 });
  });

  it('counts every run of the plan week as done, also one no session claims and an optional one (G-02)', () => {
    const optional = row('2026-10-15', true);
    optional.planned = { ...optional.planned, optional: true } as never;
    const loose = (date: string, distance: number) => ({ id: `u-${date}`, date, distance, duration: 1800 }) as never;
    const a = athlete('a', 'A', [row('2026-10-11', true), optional]);
    const last = athlete('a', 'A', [row('2026-10-04', true)]);
    a.week.unmatched = [loose('2026-10-13', 5000)];
    last.week.unmatched = [loose('2026-10-06', 6000)];
    const [t] = buildCoachBoard({ today: TODAY, reports: [[a], [last]], feedback: [] }).trainees;
    expect(t.weekKm).toEqual({ done: 23, planned: 9, plannedMin: 9, plannedMax: 9 }); // 9 + 9 + 5; last week's stay out
    expect(t).not.toHaveProperty('noPlan');
  });

  it('lists recent runs and feedback, newest first', () => {
    const { events } = buildCoachBoard({
      today: TODAY,
      reports: [[athlete('a', 'A', [row('2026-10-15', true), row(TODAY, true)])]],
      feedback: [fb({ athlete_id: 'a', pain: true, created_at: `${TODAY}T09:00:00Z` })],
    });
    expect(events[0].kind).toBe('pain');
    expect(events.filter((e) => e.kind === 'run')).toHaveLength(2);
  });

  it("never reports the run's RPE as the pain flag's level (side finding, monitoring spec)", () => {
    const { trainees } = buildCoachBoard({
      today: TODAY,
      reports: [[athlete('y', 'Yoav', [row(TODAY, true)])]],
      feedback: [fb({ athlete_id: 'y', pain: true, pain_detail: 'שוק', difficulty: 9 })],
    });
    const pain = trainees[0].reasons.find((r) => r.kind === 'pain');
    expect(pain).toEqual({ kind: 'pain', detail: 'שוק', level: null });
    // The RPE is still where it belongs.
    expect(trainees[0].lastFeel).toEqual({ feel: 3, difficulty: 9 });
  });

  describe('monitoring reasons (academy_monitoring_v1)', () => {
    const reports = [athlete('a', 'A', [row(TODAY, true)])];
    const painRow = (over: Record<string, unknown> = {}) => ({
      id: 'p1', athlete_id: 'a', created_at: '2026-10-16T06:00:00Z', area: 'knee', side: 'left', severity: 6, effect: 'altered',
      status: 'open', seen_at: null, ...over,
    });

    it('raises neither reason without the monitoring input (flag off), whatever the data says', () => {
      const { trainees } = buildCoachBoard({
        today: TODAY,
        reports: [reports],
        feedback: [fb({ athlete_id: 'a', difficulty: 10, created_at: '2026-10-15T08:00:00Z' }), fb({ athlete_id: 'a', difficulty: 10 })],
      });
      expect(trainees[0].reasons.map((r) => r.kind)).toEqual([]);
    });

    it('rpeHigh: RPE > 8 on two days of the last seven, the self-report winning over the questionnaire', () => {
      const { trainees } = buildCoachBoard({
        today: TODAY,
        reports: [reports],
        // The 13th: questionnaire 10, but the self-report says 6 — the report wins, not a high day.
        feedback: [fb({ athlete_id: 'a', difficulty: 10, created_at: '2026-10-13T08:00:00Z' }), fb({ athlete_id: 'a', difficulty: 9, created_at: '2026-10-16T08:00:00Z' })],
        monitoring: {
          reports: [
            { athlete_id: 'a', workout_date: '2026-10-13', rpe: 6, pain: false, pain_area: null, pain_level: null },
            { athlete_id: 'a', workout_date: TODAY, rpe: 9, pain: false, pain_area: null, pain_level: null },
          ],
          painReports: [],
        },
      });
      expect(trainees[0].reasons).toContainEqual({ kind: 'rpeHigh', count: 2, dates: ['2026-10-16', TODAY], max: 9 });
    });

    it('rpeHigh: one high day, an 8, or a day outside the window is not enough', () => {
      const { trainees } = buildCoachBoard({
        today: TODAY,
        reports: [reports],
        feedback: [fb({ athlete_id: 'a', difficulty: 8, created_at: '2026-10-15T08:00:00Z' })],
        monitoring: {
          reports: [
            { athlete_id: 'a', workout_date: '2026-10-10', rpe: 10, pain: false, pain_area: null, pain_level: null },
            { athlete_id: 'a', workout_date: TODAY, rpe: 9, pain: false, pain_area: null, pain_level: null },
          ],
          painReports: [],
        },
      });
      expect(trainees[0].reasons.some((r) => r.kind === 'rpeHigh')).toBe(false);
    });

    it('newPain: an open, unseen pain report of the window; a seen, resolved or old one is not', () => {
      const on = (rows: ReturnType<typeof painRow>[]) => buildCoachBoard({ today: TODAY, reports: [reports], feedback: [], monitoring: { reports: [], painReports: rows as never } }).trainees[0];
      expect(on([painRow()]).reasons).toContainEqual({ kind: 'newPain', count: 1, area: 'knee', severity: 6, at: '2026-10-16T06:00:00Z' });
      expect(on([painRow({ seen_at: '2026-10-16T09:00:00Z' })]).reasons).toEqual([]);
      expect(on([painRow({ status: 'resolved' })]).reasons).toEqual([]);
      expect(on([painRow({ created_at: '2026-10-09T06:00:00Z' })]).reasons).toEqual([]);
      // Another trainee's report is never theirs.
      expect(on([painRow({ athlete_id: 'b' })]).reasons).toEqual([]);
    });

    it('a new pain report puts the trainee first', () => {
      const { trainees } = buildCoachBoard({
        today: TODAY,
        reports: [[athlete('a', 'Aviv', [row(TODAY, true)]), athlete('z', 'Ziv', [row(TODAY, true)])]],
        feedback: [],
        monitoring: { reports: [], painReports: [painRow({ athlete_id: 'z' }) as never] },
      });
      expect(trainees[0].athleteId).toBe('z');
    });
  });
});
