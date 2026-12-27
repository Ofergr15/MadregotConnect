import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { FEATURES } from '@/lib/features/flags';
import {
  dayPain, dayRpe, indexDays, israelDayOf, mergeRpe, newPainReason, rpeHighReason, rpeScore,
  type PainReportRow, type TraineeReportRow,
} from '@/lib/academy/monitoring';

/** Monitoring step 1 (lib/academy/monitoring.ts): the pure rules. The routes have their own tests. */

const report = (workout_date: string, over: Partial<TraineeReportRow> = {}): TraineeReportRow => ({
  workout_date, rpe: 5, pain: false, pain_area: null, pain_level: null, ...over,
});
const pain = (over: Partial<PainReportRow> = {}): PainReportRow => ({
  id: 'p1', created_at: '2026-12-15T07:00:00Z', area: 'knee', side: 'left', severity: 5, effect: 'altered', status: 'open', seen_at: null, ...over,
});

describe('the flag', () => {
  it('academy_monitoring_v1 is on by default (owner 22.12); who it reaches: t13SwitchDefaults.test.ts', () => {
    expect(FEATURES.academy_monitoring_v1.defaultEnabled).toBe(true);
  });
  it('both routes read it', () => {
    const root = join(__dirname, '..');
    for (const f of ['app/api/academy/week-board/route.ts', 'app/api/academy/coach-today/route.ts']) {
      expect(readFileSync(join(root, f), 'utf8')).toMatch(/isFeatureEnabled\('academy_monitoring_v1'/);
    }
  });
});

describe('RPE', () => {
  it('the self-report wins; the questionnaire fills a day without one', () => {
    expect(mergeRpe(6, 9)).toEqual({ value: 6, source: 'report' });
    expect(mergeRpe(null, 9)).toEqual({ value: 9, source: 'feedback' });
    expect(mergeRpe(undefined, undefined)).toBeNull();
  });
  it('only 1–10 counts', () => {
    expect(rpeScore(0)).toBeNull();
    expect(rpeScore(11)).toBeNull();
    expect(rpeScore('x')).toBeNull();
    expect(rpeScore(7.6)).toBe(8);
    expect(mergeRpe(0, 4)).toEqual({ value: 4, source: 'feedback' });
  });
  it("a day's questionnaire fallback is its hardest run", () => {
    const idx = indexDays([], []);
    expect(dayRpe(idx, '2026-12-15', [{ difficulty: 4, pain: false, pain_detail: null }, undefined, { difficulty: 7, pain: false, pain_detail: null }]))
      .toEqual({ value: 7, source: 'feedback' });
  });
});

describe('pain on a day', () => {
  it('null when nothing was said or opened', () => {
    expect(dayPain(indexDays([report('2026-12-15')], []), '2026-12-15', [])).toBeNull();
  });
  it("the self-report's level and area, and the reports opened that Israel day", () => {
    const idx = indexDays(
      [report('2026-12-15', { pain: true, pain_area: 'שוק', pain_level: 4 })],
      // 23:30 UTC on the 14th is the 15th in Israel; a withdrawn one never shows.
      [pain({ id: 'a', created_at: '2026-12-14T23:30:00Z' }), pain({ id: 'w', status: 'withdrawn' }), pain({ id: 'b', created_at: '2026-12-16T08:00:00Z' })],
    );
    expect(dayPain(idx, '2026-12-15', [])).toEqual({
      reported: true, level: 4, area: 'שוק',
      reports: [{ id: 'a', area: 'knee', side: 'left', severity: 5, effect: 'altered', status: 'open' }],
    });
    expect(dayPain(idx, '2026-12-16', [])).toMatchObject({ reported: false, level: null, area: null, reports: [{ id: 'b' }] });
  });
  it("the run questionnaire's pain counts, with its text and no level", () => {
    expect(dayPain(indexDays([], []), '2026-12-15', [{ difficulty: 6, pain: true, pain_detail: 'ברך ימין' }]))
      .toEqual({ reported: true, level: null, area: 'ברך ימין', reports: [] });
  });
  it('israelDayOf', () => {
    expect(israelDayOf('2026-12-14T22:30:00Z')).toBe('2026-12-15');
    expect(israelDayOf('2026-12-15')).toBe('2026-12-15');
  });
});

describe('coach-today reasons', () => {
  const today = '2026-12-19';
  it('rpeHigh needs two days above 8', () => {
    expect(rpeHighReason({ today, reports: [report('2026-12-18', { rpe: 9 })], feedback: [] })).toBeNull();
    expect(rpeHighReason({ today, reports: [report('2026-12-18', { rpe: 9 })], feedback: [{ created_at: '2026-12-13T10:00:00Z', difficulty: 10 }] }))
      .toEqual({ kind: 'rpeHigh', count: 2, dates: ['2026-12-13', '2026-12-18'], max: 10 });
    // The 12th is outside the seven days.
    expect(rpeHighReason({ today, reports: [report('2026-12-18', { rpe: 9 }), report('2026-12-12', { rpe: 10 })], feedback: [] })).toBeNull();
  });
  it('newPain names the newest open, unseen report', () => {
    expect(newPainReason({ today, painReports: [pain({ id: 'old', created_at: '2026-12-14T07:00:00Z' }), pain({ id: 'new', area: 'hip', severity: 8, created_at: '2026-12-18T07:00:00Z' })] }))
      .toEqual({ kind: 'newPain', count: 2, area: 'hip', severity: 8, at: '2026-12-18T07:00:00Z' });
    expect(newPainReason({ today, painReports: [pain({ seen_at: '2026-12-15T09:00:00Z' })] })).toBeNull();
  });
});
