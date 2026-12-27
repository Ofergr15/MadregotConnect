// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// The real sheet loads its drawer lazily.
vi.mock('@/components/ui/Sheet', () => ({
  Sheet: ({ open, title, children, footer }: { open: boolean; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) =>
    (open ? <div><h2>{title}</h2>{children}{footer}</div> : null),
}));

import { WeekView } from '@/components/WeekView';
import { WorkoutEditorPanel } from '@/components/WorkoutEditor';
import type { ParsedWorkout } from '@/lib/ai/types';

/** An edit the week can't hold is not saved, and what the coach typed is not lost. */
const workout = { dayOfWeek: 2, name: 'שלישי', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] } as ParsedWorkout;
const why = 'לא נשמר';
const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!;
const click = (label: string) => act(() => { fireEvent.click(button(label)); });
const nameBox = () => document.querySelector<HTMLInputElement>(`input[aria-label="${he.workoutEditor.workoutNamePlaceholder}"]`)!;
const alert = () => document.querySelector('[role="alert"]')?.textContent ?? null;
const show = (node: React.ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
const typeAndSave = () => {
  act(() => { fireEvent.change(nameBox(), { target: { value: 'שם שהוקלד' } }); });
  click(he.workoutEditor.editStep);
  click(he.workoutEditor.duplicate);
  click(he.workoutEditor.closeStep);
  save();
};
const save = () => { click(he.common.save); click(he.workoutEditor.saveChanges); };
afterEach(cleanup);

describe('an edit that is refused', () => {
  it('keeps the editor open with what was typed, says why, and can be saved after it is changed', () => {
    const onClose = vi.fn();
    const onChange = vi.fn<(w: ParsedWorkout) => string | undefined>(() => why);
    show(<WorkoutEditorPanel workout={workout} dayName="day" onChange={onChange} onClose={onClose} />);
    typeAndSave();
    expect(onClose).not.toHaveBeenCalled();
    expect(alert()).toBe(why);
    expect(nameBox().value).toBe('שם שהוקלד');
    onChange.mockImplementation(() => undefined);
    save();
    expect(onChange.mock.calls[1][0]).toEqual(onChange.mock.calls[0][0]);
    expect(onChange.mock.calls[1][0].steps).toHaveLength(2);
    expect((onChange.mock.calls[1] as unknown[])[1]).toEqual([{ from: [0] }, { from: [0] }]); // the copy is known as one
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reaches the editor through the week', () => {
    show(<WeekView workouts={[workout]} editable onWorkoutChange={() => why} />);
    click(he.planner.editDayTooltip.replace('{day}', (he.common.dayNames as string[])[2]));
    typeAndSave();
    expect(alert()).toBe(why);
    expect(nameBox().value).toBe('שם שהוקלד');
  });

  it('the message names the packs', () => {
    const say = (locale: 'he' | 'en', packs: string) => createTranslator({ locale, messages: locale === 'he' ? he : en, namespace: 'planner' })('errors.packStepsDiffer', { packs });
    expect(say('he', '2')).toContain('של דבוקה 2 שונה');
    expect(say('he', '2')).not.toContain('דבוקה 3');
    expect(say('he', '3')).toContain('של דבוקה 3 שונה');
    expect(say('he', 'both')).toContain('של דבוקה 2 ושל דבוקה 3 שונה');
    expect(say('en', '3')).toContain("different for Pack 3 than for Pack 1, and one list can't");
    expect(say('en', 'both')).toContain('for Pack 2 and Pack 3 than');
  });
});
