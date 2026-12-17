// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const answer = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/api', () => ({ useApi: () => ({ data: answer.value }) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-17' }));

import { WeekWatchCard } from '@/components/feed/WeekWatchCard';

const show = (locale: 'he' | 'en') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <WeekWatchCard />
    </NextIntlClientProvider>,
  );

const watch = (missing: object) => ({
  garminConnected: true,
  weekStartDate: '2026-12-13',
  onWatch: [],
  missing,
});

afterEach(() => cleanup());

describe('WeekWatchCard copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(en.weekWatchCard).sort()).toEqual(Object.keys(he.weekWatchCard).sort());
  });

  it('names the missing days and the reason in Hebrew', () => {
    answer.value = watch({ expected: ['2026-12-14', '2026-12-16'], missing: ['2026-12-14', '2026-12-16'], reason: 'disconnected', fixable: true });
    const { container } = show('he');
    const text = container.textContent ?? '';
    expect(text).toContain('אימונים השבוע לא בשעון שלך');
    expect(text).toContain('ב׳ וד׳');
    expect(text).toContain('גרמין לא מחובר');
    expect(text).toContain('לחבר את גרמין');
  });

  it('speaks English with no Hebrew left on the card', () => {
    answer.value = watch({ expected: ['2026-12-14'], missing: ['2026-12-14'], reason: 'failed', fixable: false });
    const { container } = show('en');
    const text = container.textContent ?? '';
    expect(text).toContain('One workout this week is not on your watch');
    expect(text).toContain('Mon');
    expect(text).toContain('Garmin did not receive them');
    expect(text).toContain('Your coach can see this');
    expect(text).not.toMatch(/[\u05d0-\u05ea]/);
  });

  it('the all-sent state is translated too', () => {
    answer.value = { ...watch({ expected: ['2026-12-14'], missing: [], reason: null, fixable: false }), days: { '2026-12-14': { sentAt: new Date().toISOString(), ran: false } } };
    const { container } = show('en');
    expect(container.textContent).toContain("All of this week's workouts were sent to Garmin");
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Hide');
    expect(container.textContent).not.toMatch(/[\u05d0-\u05ea]/);
  });
});
