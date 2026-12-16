import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { TrendWeek } from '@/lib/academy/trends';

const api = vi.hoisted(() => ({ value: {} as { data?: unknown; error?: unknown } }));
vi.mock('@/lib/api', () => ({ useApi: () => api.value }));

import { AcademyTrendChart } from '@/components/academy/AcademyTrendChart';

const week = (over: Partial<TrendWeek>): TrendWeek =>
  ({ weekStart: '2026-12-06', trainees: 12, joined: 0, km: 340, runs: 41, completionRate: 0.8, ...over });

function html(locale: 'he' | 'en') {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyTrendChart coachScope={false} />
    </NextIntlClientProvider>,
  );
}

describe('AcademyTrendChart copy', () => {
  beforeEach(() => {
    api.value = { data: { weeks: [week({}), week({ weekStart: '2026-12-13', trainees: 14, joined: 2 })] } };
  });

  it('reads in Hebrew exactly as it did before the strings moved', () => {
    const out = html('he');
    for (const s of ['מתאמנים בכל שבוע', 'ביצוע', 'ק״מ', 'היו כבר', 'הצטרפו באותו שבוע']) expect(out).toContain(s);
    expect(out).toContain('aria-label="מתאמנים בכל שבוע: 6.12 12 מתאמנים, 13.12 14 מתאמנים · 2 חדשים"');
  });

  it('reads in English with no Hebrew left', () => {
    const out = html('en');
    expect(out).toContain('aria-label="Trainees each week: 6.12 12 trainees, 13.12 14 trainees · 2 new"');
    expect(out).not.toMatch(/[א-ת]/);
  });

  it('says the chart failed to load in both languages', () => {
    api.value = { error: new Error('x') };
    expect(html('he')).toContain('לא הצלחתי לטעון את הגרף');
    expect(html('en')).toContain('t load the chart');
  });

  it('keeps a large or fractional number as it was, with no thousands separator', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'academyTrendChart' });
    expect(t('kmCount', { km: 1234.5 })).toBe('1234.5 ק״מ');
    expect(t('runsCount', { count: 1200 })).toBe('1200 ריצות');
    expect(t('ofPlan', { percent: 80 })).toBe('80% מהתוכנית');
  });
});
