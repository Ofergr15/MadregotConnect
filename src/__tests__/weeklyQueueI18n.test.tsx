// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { QueueRow, QueueWeek, QueueWorkout } from '@/lib/academy/queue';

const answer: { value: unknown } = { value: undefined };
vi.mock('@/lib/api', () => ({
  useApi: () => ({ data: answer.value, isLoading: false, error: undefined, mutate: async () => undefined }),
  apiHeaders: () => ({}),
  bearerHeaders: () => ({}),
}));

import { QueueList, WeeklyQueue } from '@/components/academy/WeeklyQueue';

const show = (locale: 'he' | 'en', ui: React.ReactElement) =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      {ui}
    </NextIntlClientProvider>,
  ).container;

const workout = (over: Partial<QueueWorkout>): QueueWorkout => ({
  date: '2026-09-14', // a Monday
  name: 'Easy 8 km',
  completed: true,
  activityId: null,
  deviationSec: 0,
  score: null,
  reviewed: false,
  ...over,
});

const row = (id: string, reason: QueueRow['reason'], headline: QueueWorkout | null): QueueRow => ({
  athleteId: id,
  name: `Runner ${id}`,
  plannedCount: 3,
  completedCount: 2,
  missedCount: 0,
  reviewedCount: 0,
  pendingCount: 0,
  headline,
  reason,
  urgency: 0,
  workouts: headline ? [headline] : [],
});

const week: QueueWeek = {
  weekStart: '2026-09-13',
  weekEnd: '2026-09-19',
  rows: [
    row('a', 'missed', workout({ completed: false })),
    row('b', 'off_target', workout({ deviationSec: 27 })),
    row('c', 'unreviewed', workout({ deviationSec: -12 })),
    row('d', 'reviewed', workout({ deviationSec: 0 })),
    row('e', 'unreviewed', null),
  ],
  totals: { athletes: 5, pending: 4, missed: 1, reviewed: 1 },
};

afterEach(() => cleanup());

describe('WeeklyQueue copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.weeklyQueue).sort()).toEqual(Object.keys(he.weeklyQueue).sort());
  });

  it('reads in Hebrew as before the strings moved', () => {
    const c = show('he', <QueueList week={week} unmigrated />);
    const text = c.textContent ?? '';
    for (const s of [
      '4 ממתינים', '1 החמצות', '1 נענו',
      'טבלת המשוב עוד לא הוקמה, ולכן כל השבוע מופיע כממתין. אפשר לעבור על האימונים, אבל שמירה של משוב תיכשל.',
      'החמצה', 'מחוץ ליעד', 'ממתין למשוב', 'נענה',
      'ב׳', 'לא בוצע', '27 שנ׳/ק״מ אט מהיעד', '12 שנ׳/ק״מ מהר מהיעד', 'בקצב היעד',
      'לא הוגדרו אימונים לשבוע הזה', 'בוצעו',
    ]) {
      expect(text).toContain(s);
    }
    const empty = show('he', <QueueList week={{ ...week, rows: [] }} />);
    expect(empty.textContent).toContain('אין למי לכתוב השבוע');
    expect(empty.textContent).toContain('או שאין מתאמנים באקדמיה, או שלא הוגדרה תוכנית לשבוע הזה.');
  });

  it('reads in English with no Hebrew left', () => {
    const c = show('en', <QueueList week={week} unmigrated />);
    const text = c.textContent ?? '';
    for (const s of ['4 pending', '1 missed', '1 answered', 'Off target', 'Mon', 'Not done',
      '27 s/km slower than target', '12 s/km faster than target', 'On target pace', 'No workouts set for this week']) {
      expect(text).toContain(s);
    }
    expect(text).not.toMatch(/[֐-׿]/);
  });

  it('the week selector carries translated labels', () => {
    answer.value = { ...week, rows: [] };
    const heC = show('he', <WeeklyQueue />);
    expect(heC.querySelector('button[aria-label="השבוע הקודם"]')).not.toBeNull();
    expect(heC.querySelector('button[aria-label="השבוע הבא"]')).not.toBeNull();
    expect(heC.textContent).toContain('השבוע');
    cleanup();
    const enC = show('en', <WeeklyQueue />);
    expect(enC.querySelector('button[aria-label="Previous week"]')).not.toBeNull();
    expect(enC.querySelector('button[aria-label="Next week"]')).not.toBeNull();
    expect(enC.textContent).toContain('This week');
    expect(enC.textContent).not.toMatch(/[֐-׿]/);
  });
});
