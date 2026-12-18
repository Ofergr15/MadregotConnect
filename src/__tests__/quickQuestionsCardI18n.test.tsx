// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

vi.mock('@/lib/api', () => ({
  useApi: (url: string) =>
    url.includes('characterization')
      ? { data: { availableDays: [], weeklyKm: null, limitations: null, answered: false, suggestedWeeklyKm: 42 }, mutate: async () => {} }
      : { data: undefined, mutate: async () => {} },
}));
vi.mock('@/components/academy/completion/GoalSheet', () => ({ GoalSheet: () => null, goalSummary: () => '' }));
vi.mock('@/components/academy/completion/shared', () => ({ sendJson: async () => ({}) }));

afterEach(cleanup);

async function card(locale: 'he' | 'en') {
  const { QuickQuestionsCard } = await import('@/components/academy/QuickQuestionsCard');
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <QuickQuestionsCard athleteId="a1" />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('QuickQuestionsCard copy', () => {
  it('keeps the Hebrew copy', async () => {
    const t = await card('he');
    expect(t).toContain('4 שאלות קצרות');
    expect(t).toContain('דקה אחת');
  });
  it('speaks English with no Hebrew left', async () => {
    const t = await card('en');
    expect(t).toContain('4 quick questions');
    expect(t).not.toMatch(/[֐-׿]/);
  });
  it('keeps he and en keys in step', () => {
    const k = (m: Record<string, any>) => Object.keys(m.academyQuickQuestions).sort();
    expect(k(en)).toEqual(k(he));
  });
});
