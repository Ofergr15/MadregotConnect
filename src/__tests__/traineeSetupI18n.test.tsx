// @vitest-environment happy-dom
import { cleanup, render, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const answer: { value: unknown } = { value: undefined };
vi.mock('@/lib/api', () => ({
  useApi: () => ({ data: answer.value, isLoading: false, error: undefined, mutate: async () => undefined }),
  apiHeaders: async () => ({}),
  bearerHeaders: () => ({}),
}));
vi.mock('@/components/ui', () => ({
  Sheet: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) =>
    open ? <div><h2>{title}</h2>{children}</div> : null,
}));
vi.mock('@/components/academy/ZoneRows', () => ({ ZoneRows: () => null }));
vi.mock('@/components/academy/CharacterizationForm', () => ({ CharacterizationForm: () => null }));

import { TraineeSetupBanner } from '@/components/academy/TraineeSetup';

const show = (locale: 'he' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <TraineeSetupBanner athleteId="a1" />
    </NextIntlClientProvider>,
  ).container;

const setup = (missing: string[]) => ({
  name: 'Test Runner', coachingType: null, bandId: null,
  bands: [{ id: 'b1', name: 'Band One' }], candidateId: null,
  fromTrainee: { medicalHistory: null, medicalDetails: null }, missing,
});

afterEach(() => { cleanup(); answer.value = undefined; });

describe('TraineeSetup i18n', () => {
  it('renders the banner in Hebrew verbatim, with plural', () => {
    answer.value = setup(['band']);
    expect(show('he').textContent).toContain('טופס התאמה — פרט אחד חסר');
    cleanup();
    answer.value = setup(['band', 'goal']);
    const c = show('he');
    expect(c.textContent).toContain('2 פרטים חסרים');
    expect(c.textContent).toContain('דבוקה, מטרה');
  });

  it('renders the banner in English', () => {
    answer.value = setup(['band', 'goal']);
    const c = show('en');
    expect(c.textContent).toContain('2 details missing');
    expect(c.textContent).toContain('Pack, Goal');
    expect(c.textContent).not.toMatch(/[א-ת]/);
  });

  it('shows the done state in both locales', () => {
    answer.value = setup([]);
    expect(show('he').textContent).toContain('טופס התאמה ✓');
    cleanup();
    expect(show('en').textContent).toContain('Fit form ✓');
  });

  it('opens the sheet with no Hebrew left in English', () => {
    answer.value = setup(['band']);
    const c = show('en');
    fireEvent.click(c.querySelector('button')!);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Coaching type');
    expect(text).toContain('Pace baseline');
    expect(text).not.toMatch(/[א-ת]/);
  });
});
