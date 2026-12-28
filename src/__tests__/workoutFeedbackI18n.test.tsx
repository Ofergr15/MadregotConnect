import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { TraineeReportBlock, WorkoutFeedbackPanel } from '@/components/academy/WorkoutFeedback';
import type { SegmentReport, SegmentVerdict } from '@/lib/academy/segments';

const html = (locale: 'he' | 'en', node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>,
);

function seg(over: Partial<SegmentVerdict> & { index: number; label: string }): SegmentVerdict {
  return {
    type: 'interval',
    plannedPaceMin: null, plannedPaceMax: null, actualPace: null, actualDistanceM: null,
    status: 'unknown', graded: false, metric: 'none',
    plannedHrMin: null, plannedHrMax: null, actualHr: null,
    ...over,
  };
}

const report = (segments: SegmentVerdict[]): SegmentReport => ({ aligned: true, segments, gradedCount: 0, onTargetCount: 0 });

// The engine's own English labels, so any Hebrew in the English render is our copy.
const PACE = report([
  seg({ index: 0, type: 'warmup', label: 'Warmup 2km', actualPace: 320 }),
  seg({ index: 1, label: 'Interval 1km', graded: true, metric: 'pace', plannedPaceMin: 240, plannedPaceMax: 246, actualPace: 244, status: 'on_target' }),
  seg({ index: 2, type: 'recovery', label: 'Recovery 2min', actualPace: 400 }),
  seg({ index: 3, label: 'Interval 400m', graded: true, metric: 'pace', plannedPaceMin: 240, plannedPaceMax: 246, actualPace: 230, status: 'faster' }),
  seg({ index: 4, type: 'cooldown', label: 'Cooldown 30s', actualPace: 330 }),
]);

const HR = report([
  seg({ index: 0, label: 'Run 5km', metric: 'hr', plannedHrMin: 148, plannedHrMax: 152, actualHr: 160, status: 'faster' }),
  seg({ index: 1, label: 'Run 2km', metric: 'hr', hrUngradedReason: 'no_anchor', actualHr: 150 }),
  seg({ index: 2, label: 'Rest 1min', metric: 'hr', hrUngradedReason: 'no_hr_data', plannedHrMin: 120, plannedHrMax: 130 }),
]);

const panel = (r: SegmentReport) => (
  <WorkoutFeedbackPanel athleteId="a1" date="2026-12-15" workoutName="4x1000" report={r} />
);

const TRAINEE = { feel: 3, difficulty: 7, pain: true, painDetail: 'calf', comment: 'felt good' };

describe('WorkoutFeedback copy', () => {
  it('the pace table, in Hebrew exactly as it read before', () => {
    const out = html('he', panel(PACE));
    for (const s of [
      '>מקטע<', '>יעד<', '>בפועל<', '>פער<', '>חימום 2 ק״מ<', '>חזרה 1 ק״מ<', '>התאוששות 2 דק׳<',
      '>חזרה 400 מ׳<', '>שחרור 30 שנ׳<', 'aria-label="הערה על חזרה 1 ק״מ"', '>בטווח<', 'טוען פידבק…',
    ]) {
      expect(out).toContain(s);
    }
  });

  it('the HR table, in Hebrew exactly as it read before', () => {
    const out = html('he', panel(HR));
    for (const s of [
      '>דופק יעד<', '>ריצה 5 ק״מ<', '>מנוחה 1 דק׳<', '>ללא יעד<', '>אין דופק<',
      'האימון נכתב בדופק, ולכן הוא נמדד בדופק. הקצב מוצג לידיעה — מי שרץ קצב טוב בדופק גבוה מהיעד לא ביצע את האימון.',
      'יעד הדופק כתוב באחוזים ואין דופק מקסימלי שמור למתאמן, ולכן אי אפשר לדרג אותו.',
    ]) {
      expect(out).toContain(s);
    }
  });

  it('both tables, in English with no Hebrew left', () => {
    const pace = html('en', panel(PACE));
    for (const s of ['>Segment<', '>Target<', '>Actual<', '>Gap<', '>Warm-up 2 km<', '>Interval 400 m<', '>Recovery 2 min<', '>Cool-down 30 s<', 'aria-label="Comment on Interval 1 km"', '>In range<', 'Loading feedback…']) {
      expect(pace).toContain(s);
    }
    expect(pace).not.toMatch(/[֐-׿]/);
    const hr = html('en', panel(HR));
    for (const s of ['>Target HR<', '>No target<', '>No HR<', 'measured in heart rate', 'no saved max HR']) {
      expect(hr).toContain(s);
    }
    expect(hr).not.toMatch(/[֐-׿]/);
  });

  it('the trainee report, in both languages', () => {
    const heOut = html('he', <TraineeReportBlock report={TRAINEE} />);
    for (const s of ['>מה המתאמן דיווח<', '🙂 חזק · קושי 7/10 · <svg', '</svg> כאב: calf', '״felt good״']) expect(heOut).toContain(s);
    expect(html('he', <TraineeReportBlock report={{ ...TRAINEE, painDetail: null }} />)).toContain('</svg> כאב<');

    const enOut = html('en', <TraineeReportBlock report={TRAINEE} />);
    for (const s of ['>What the trainee reported<', '🙂 Strong · Difficulty 7/10 · <svg', '</svg> Pain: calf', '“felt good”']) expect(enOut).toContain(s);
    expect(enOut).not.toMatch(/[֐-׿]/);
  });

  it('every key the component names exists in both files, and nothing else', () => {
    const src = readFileSync(join(__dirname, '..', 'components/academy/WorkoutFeedback.tsx'), 'utf8');
    const keys = new Set([
      ...[...src.matchAll(/\bt\('(\w+)'/g)].map(m => m[1]),
      // Built through lookup tables rather than a literal t('…') call.
      ...[...src.matchAll(/'((?:step|feel)\w+)'/g)].map(m => m[1]),
    ]);
    const sorted = (o: object) => Object.keys(o).sort();
    expect([...keys].sort()).toEqual(sorted(he.academyWorkoutFeedback));
    expect([...keys].sort()).toEqual(sorted(en.academyWorkoutFeedback));
  });

  it('keeps the namespace in alphabetical order', () => {
    for (const ns of [he.academyWorkoutFeedback, en.academyWorkoutFeedback]) {
      expect(Object.keys(ns)).toEqual(Object.keys(ns).sort());
    }
  });
});
