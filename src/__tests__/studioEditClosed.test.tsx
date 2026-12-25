// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { DayByDayReview } from '@/components/DayByDayReview';
import type { GroupedWeeklyPlans, ParsedWorkout } from '@/lib/ai/types';

/** Clipboard studio: a pack without this session has no steps to open, and the coach is told why. */
const wo = (name: string) => ({ dayOfWeek: 0, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] }) as ParsedWorkout;
const week = (second: string[]): GroupedWeeklyPlans => ({ group1: { workouts: [wo('א')] }, group2: { workouts: second.map(wo) }, group3: { workouts: [wo('א')] } });
const nothing = () => {};

function show(grouped: GroupedWeeklyPlans, group: 1 | 2 | 3, locale: 'he' | 'en' = 'he') {
  const onEditSteps = vi.fn();
  const m = locale === 'he' ? he : en;
  render(
    <NextIntlClientProvider locale={locale} messages={m} timeZone="Asia/Jerusalem">
      <DayByDayReview
        grouped={grouped} weekStartDate="2027-06-06" index={0} onIndex={nothing} group={group} onGroup={nothing}
        preview={null} previewText="" loading={false} publishing={false} saving={false} published={false} onEditSteps={onEditSteps}
        programPdfUrl={null} onOpenPdf={nothing} instruction="" onInstruction={nothing} refineScope="all" onRefineScope={nothing}
        onRefine={nothing} onSaveDraft={nothing} onPublish={nothing} onMatches={nothing}
      />
    </NextIntlClientProvider>,
  );
  const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(m.planner.editSteps))! as HTMLButtonElement;
  fireEvent.click(button);
  return { button, onEditSteps, why: document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent ?? null };
}
afterEach(cleanup);

describe('the studio\'s "edit steps" button', () => {
  it('opens the editor for a pack that has the session, with nothing to explain', () => {
    const { button, onEditSteps, why } = show(week(['א']), 2);
    expect(button.disabled).toBe(false);
    expect(onEditSteps).toHaveBeenCalledTimes(1);
    expect(why).toBeNull();
  });
  it('is off for a pack without it, and says so', () => {
    const { button, onEditSteps, why } = show(week([]), 2);
    expect(button.disabled).toBe(true);
    expect(onEditSteps).not.toHaveBeenCalled();
    expect(why).toBe('לדבוקה 2 אין את האימון הזה, ולכן אין לה כאן שלבים לעריכה.');
  });
  it('is off when it is not certain which one it is, and says that', () => {
    const { button, why } = show(week(['ב', 'ג']), 2, 'en');
    expect(button.disabled).toBe(true);
    expect(why).toBe("It isn't clear which of Pack 2's workouts that day is this one, so it can't be edited from here.");
  });
  it('is on for the other packs of that same week', () => {
    expect(show(week([]), 3).button.disabled).toBe(false);
  });
});
