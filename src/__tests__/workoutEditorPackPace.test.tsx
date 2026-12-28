// @vitest-environment happy-dom
// The planner editor's step row: "3:50" alone is a pace of all three packs. When a pack has none, the row says which.
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/components/ui/Sheet', () => ({ Sheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null) }));

import { StepPace } from '@/components/PaceTokens';
import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import type { ParsedWorkout } from '@/lib/ai/types';
import { formatPaceCell, parsePaceCell } from '@/lib/web-admin/plan-table';

afterEach(cleanup);
const at = (sec: number) => ({ min: sec, max: sec });
const NONE = { min: null, max: null };
/** The line under the step's length. */
const row = (step: object, locale: 'he' | 'en' = 'he') => {
  const workout = { dayOfWeek: 2, name: 'x', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, ...step }] } as unknown as ParsedWorkout;
  render(<NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><WorkoutEditorPanel workout={workout} dayName="day" onChange={() => {}} onClose={() => {}} /></NextIntlClientProvider>);
  return document.querySelector('[data-id] .truncate')!.textContent;
};
const paced = { targetType: 'pace', targetPaceMinPerKm: 230, targetPaceMaxPerKm: 230 };

it.each<[string, object, string]>([
  ['nothing written for the others: all three', paced, '@3:50'],
  ['each its own', { ...paced, group2Pace: at(240), group3Pace: at(250) }, '@3:50 (4:00) ((4:10))'],
  ['only pack 3 is written: pack 2 runs as pack 1', { ...paced, group3Pace: at(250) }, '@3:50 (3:50) ((4:10))'],
  ['a range for all', { ...paced, targetPaceMaxPerKm: 240 }, '@3:50–4:00'],
  ['packs 2 and 3 have none', { ...paced, group2Pace: NONE, group3Pace: NONE }, '❶ 3:50❷ ❸ בלי קצב'],
  ['pack 2 has none', { ...paced, group2Pace: NONE, group3Pace: at(250) }, '❶ 3:50❸ 4:10❷ בלי קצב'],
  ['pack 1 has none', { targetType: 'no_target', group2Pace: at(240), group3Pace: at(250) }, '❷ 4:00❸ 4:10❶ בלי קצב'],
  ['no pace at all', { targetType: 'no_target' }, ''],
  ['a zone', { targetType: 'pace', targetZone: 'easy' }, `@${he.workoutEditor.zoneEasy}`],
])('%s', (_, step, text) => {
  expect(row(step)).toBe(text);
});

it('in English', () => {
  expect(row({ ...paced, group2Pace: NONE, group3Pace: NONE }, 'en')).toBe(`❶ 3:50❷ ❸ ${en.workoutEditor.noPace}`);
});

it.each<[string, object, string]>([
  ['one pace, all three', paced, '3:50'],
  ['each its own', { ...paced, group2Pace: at(240), group3Pace: at(250) }, '3:50(4:00)((4:10))'],
  ['packs 2 and 3 have none', { ...paced, group2Pace: NONE, group3Pace: NONE }, '❶ 3:50'],
  ['pack 2 has none', { ...paced, group2Pace: NONE, group3Pace: at(250) }, '❶ 3:50❸ 4:10'],
  ['pack 1 has none', { targetType: 'no_target', group2Pace: at(240), group3Pace: at(250) }, '❷ 4:00❸ 4:10'],
  ['no pace at all', { targetType: 'no_target' }, ''],
])('the planner week, %s', (_, step, text) => {
  expect(render(<StepPace step={step} />).container.textContent).toBe(text);
});

it('the table cell says all three when only one differs, and is read back the same', () => {
  const cell = formatPaceCell({ ...paced, group3Pace: at(250) } as never);
  expect(cell).toBe('3:50 (3:50) ((4:10))');
  expect(parsePaceCell(cell)).toEqual({ g1: at(230), g2: at(230), g3: at(250) });
  expect(formatPaceCell(paced as never)).toBe('3:50');
});
