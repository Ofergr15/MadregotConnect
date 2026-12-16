import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ result: {} as { data?: unknown; error?: unknown } }));
vi.mock('@/lib/api', () => ({ useApi: () => api.result }));

import { AcademyTrendChart } from '@/components/academy/AcademyTrendChart';

const week = { weekStart: '2026-12-06', trainees: 12, joined: 3, km: 1234.5, runs: 40, completionRate: 0.8 };

function html(locale: 'he' | 'en', result: { data?: unknown; error?: unknown }) {
  api.result = result;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademyTrendChart coachScope={false} />
    </NextIntlClientProvider>,
  );
}

describe('AcademyTrendChart copy', () => {
  it('renders the same Hebrew as the old inline strings', () => {
    const out = html('he', { data: { weeks: [week] } });
    for (const text of ['מתאמנים בכל שבוע', 'ביצוע', 'ק״מ', 'היו כבר', 'הצטרפו באותו שבוע']) expect(out).toContain(text);
    expect(out).toContain('aria-label="מתאמנים בכל שבוע: 6.12 12 מתאמנים · 3 חדשים"');
    expect(html('he', { error: new Error('x') })).toContain('לא הצלחתי לטעון את הגרף');
  });

  it('leaves the Hebrew numbers unformatted (no thousands separator)', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'academyTrendChart' });
    expect(t('kmValue', { km: 1234.5, runs: 1200 })).toBe('1234.5 ק״מ · 1200 ריצות');
    expect(t('completionValue', { percent: 80 })).toBe('80% מהתוכנית');
  });

  it('renders in English with no Hebrew left', () => {
    const out = html('en', { data: { weeks: [week] } });
    expect(out).toContain('aria-label="Trainees each week: 6.12 12 trainees · 3 new"');
    expect(out).not.toMatch(/[֐-׿]/);
    const t = createTranslator({ locale: 'en', messages: en, namespace: 'academyTrendChart' });
    expect(t('kmValue', { km: 5, runs: 1 })).toBe('5 km · 1 run');
  });
});
