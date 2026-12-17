// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const answers = vi.hoisted(() => ({
  self: null as unknown,
  goal: null as unknown,
}));
vi.mock('@/lib/api', () => ({
  useApi: (url: string) => ({
    data: url.startsWith('/api/academy/characterization/self') ? answers.self : answers.goal,
    mutate: async () => undefined,
  }),
}));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, footer, children }: { open: boolean; title: ReactNode; footer?: ReactNode; children: ReactNode }) =>
    open ? <section><h2>{title}</h2>{children}{footer}</section> : null,
  Spinner: () => null,
}));
vi.mock('@/components/academy/completion/GoalSheet', () => ({
  GoalSheet: () => null,
  goalSummary: () => null,
}));
vi.mock('@/components/academy/completion/shared', () => ({ sendJson: async () => ({}) }));

import { QuickQuestionsCard } from '@/components/academy/QuickQuestionsCard';

const SELF = { availableDays: [], weeklyKm: null, limitations: null, answered: false, suggestedWeeklyKm: 47 };

const show = (locale: 'he' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <QuickQuestionsCard athleteId="a1" />
    </NextIntlClientProvider>,
  );

const openSheet = (container: HTMLElement) => fireEvent.click(container.querySelector('button')!);

afterEach(() => cleanup());

describe('QuickQuestionsCard copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.academyQuickQuestions).sort()).toEqual(Object.keys(he.academyQuickQuestions).sort());
  });

  it('renders nothing once answered', () => {
    answers.self = { ...SELF, answered: true };
    const { container } = show('he');
    expect(container.textContent).toBe('');
  });

  it('shows the Hebrew card and sheet unchanged', () => {
    answers.self = SELF;
    const { container } = show('he');
    expect(container.textContent).toContain('4 שאלות קצרות');
    expect(container.textContent).toContain('דקה אחת · במקום שיחת אפיון · כדי שהמאמן יבנה שבוע שמתאים לך');
    openSheet(container);
    const text = container.textContent ?? '';
    expect(text).toContain('אותו דבר ששואלים בשיחת אפיון — כדי שהמאמן יבנה שבוע שמתאים לך.');
    expect(text).toContain('באילו ימים אפשר להתאמן?');
    expect(text).toContain('כמה ק״מ בשבוע בערך היום?');
    expect(text).toContain('ק״מ בשבוע');
    expect(text).toContain('לפי השעון: 47 ק״מ בממוצע ב־4 השבועות האחרונים');
    expect(text).toContain('המטרה הקרובה');
    expect(text).toContain('לבחור מרוץ או מטרה');
    expect(text).toContain('פציעות או מגבלות? (לא חובה)');
    expect(text).toContain('לשלוח למאמן');
    for (const d of ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳']) expect(text).toContain(d);
    expect(container.querySelector('bdi')?.textContent).toBe('47');
    expect(container.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('ימי אימון');
    expect(container.querySelector('textarea')?.getAttribute('placeholder')).toBe('למשל: ברך ימין, לא בירידות…');
    expect(container.querySelector('.space-y-4')?.getAttribute('dir')).toBe('rtl');
  });

  it('speaks English with no Hebrew left on the screen', () => {
    answers.self = SELF;
    const { container } = show('en');
    openSheet(container);
    const text = container.textContent ?? '';
    expect(text).toContain('4 quick questions');
    expect(text).toContain('Which days can you train?');
    expect(text).toContain('From your watch: 47 km a week');
    expect(text).toContain('Send to the coach');
    expect(text).toContain('Sun');
    expect(container.querySelector('textarea')?.getAttribute('placeholder')).not.toMatch(/[\u05d0-\u05ea]/);
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
    expect(container.querySelector('.space-y-4')?.getAttribute('dir')).toBe('ltr');
  });
});
