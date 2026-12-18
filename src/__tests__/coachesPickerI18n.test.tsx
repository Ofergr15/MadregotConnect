// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock('@/lib/api', () => ({
  useApi: (url: string | null) => ({ data: url ? api.data[url] : undefined }),
  apiHeaders: async () => ({}),
}));

import { CoachesPicker, type PickerCoach } from '@/components/academy/CoachesPicker';

function screen(locale: 'he' | 'en', props: Partial<Parameters<typeof CoachesPicker>[0]> = {}) {
  api.data = {
    '/api/academy/settings': { settings: { coachCapacity: 8 } },
    '/api/academy/coaches': { candidates: [{ id: 'm1', name: 'Dana Levi' }] },
  };
  const coaches: PickerCoach[] = [
    { coachId: 'c1', coachName: 'Avi Cohen', trainees: 0 },
    { coachId: 'c2', coachName: 'Rona Bar', trainees: 8 },
  ];
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <CoachesPicker coaches={coaches} value={[]} onChange={() => {}} sets={[['c2']]} mode="add" recommendedId="c1"
        none={{ on: false, onPick: () => {} }} {...props} />
    </NextIntlClientProvider>,
  );
}
const text = () => document.body.textContent ?? '';
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!;

describe('CoachesPicker copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    screen('he');
    for (const s of ['0 מתוך 8 · פנוי', '8 מתוך 8 · מלא · המאמן היום', 'פנוי · מומלץ', 'בלי מאמן', 'יופיע ב״בלי מאמן״',
      '+ מאמן נוסף מהמועדון']) expect(text()).toContain(s);
    expect(document.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('מאמנים');
    act(() => { fireEvent.click(button('+ מאמן נוסף מהמועדון')); });
    expect(document.querySelector('input')?.getAttribute('placeholder')).toBe('חיפוש חבר מועדון');
    for (const s of ['להוסיף כמאמן', 'ביטול']) expect(text()).toContain(s);
  });

  it('shows the single-coach notices and the empty list in Hebrew', () => {
    screen('he', { multi: false, coaches: [] });
    for (const s of ['כרגע אפשר מאמן אחד למתאמן', 'אין עדיין מאמנים באקדמיה. מוסיפים כאן למטה.']) expect(text()).toContain(s);
    cleanup();
    screen('he', { coaches: [{ coachId: 'c1', coachName: 'Avi Cohen', trainees: 0 }] });
    expect(text()).toContain('יש באקדמיה מאמן אחד. כדי לבחור כמה, מוסיפים מאמן:');
  });

  it('reads in English', () => {
    screen('en');
    for (const s of ['0 of 8 · Free', '8 of 8 · Full · Current coach', 'Free · Recommended', 'No coach',
      '+ Another coach from the club']) expect(text()).toContain(s);
    act(() => { fireEvent.click(button('+ Another coach from the club')); });
    for (const s of ['Add as coach', 'Cancel']) expect(text()).toContain(s);
  });
});
