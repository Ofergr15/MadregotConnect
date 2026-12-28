// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// The real sheet loads its drawer lazily.
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children, footer }: { open: boolean; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) =>
    (open ? <div><h2>{title}</h2>{children}{footer}</div> : null),
}));

import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import type { ParsedWorkout } from '@/lib/ai/types';

/** The planner editor's "confirm changes" diff writes its units in the coach's language. */

const workout: ParsedWorkout = {
  dayOfWeek: 2,
  name: 'x',
  steps: [
    { order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetPaceMinPerKm: 285, targetPaceMaxPerKm: 285 },
    { order: 2, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', targetPaceMinPerKm: 220, targetPaceMaxPerKm: 230 },
  ],
} as ParsedWorkout;

const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!;
const click = (label: string) => act(() => { fireEvent.click(button(label)); });

/** Deletes both steps, so the diff describes each of them in one line, and opens the diff. */
function diffAfterDeletingAll(locale: 'he' | 'en') {
  const m = locale === 'he' ? he : en;
  render(
    <NextIntlClientProvider locale={locale} messages={m} timeZone="Asia/Jerusalem">
      <WorkoutEditorPanel workout={workout} dayName="day" onChange={() => {}} onClose={() => {}} />
    </NextIntlClientProvider>,
  );
  for (let i = 0; i < 2; i++) {
    click(m.workoutEditor.editStep);
    click(m.common.delete);
  }
  click(m.common.save);
  return (document.body.textContent ?? '').replace(/[\u2066-\u2069]/g, '');
}

afterEach(cleanup);

describe('WorkoutEditor diff units', () => {
  it('Hebrew', () => {
    const t = diffAfterDeletingAll('he');
    expect(t).toContain('ריצה 5 ק״מ 4:45 לק״מ');
    expect(t).toContain('400 מ׳ 3:40-3:50 לק״מ');
    expect(t).not.toMatch(/\bkm\b/);
  });

  it('English', () => {
    const t = diffAfterDeletingAll('en');
    expect(t).toContain('Run 5 km 4:45/km');
    expect(t).toContain('400 m 3:40-3:50/km');
    expect(t).not.toMatch(/[\u0590-\u05FF]/);
  });
});
