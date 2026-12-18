// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import type { WeekRow, WeekSection } from '@/lib/stories/area';

const h = vi.hoisted(() => ({
  settings: [] as Array<{ feature: string; state: string; generate_at?: string }>,
  upcoming: [] as Array<{ status: string }>,
}));

vi.mock('@/lib/api', () => ({
  useApi: (key: string | null) => ({
    data: key === '/api/admin/stories'
      ? { settings: h.settings }
      : key?.startsWith('/api/admin/stories/upcoming') ? { rows: h.upcoming } : undefined,
  }),
}));

vi.mock('@/lib/stories/area', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/stories/area')>();
  const row = (section: WeekSection, title: string): WeekRow => ({ key: `${section}:${title}`, section, emoji: '•', title, sub: '', href: '/x' });
  return {
    ...real,
    weekSections: () => ({ air: [row('air', 'A')], scheduled: [row('scheduled', 'B')], testing: [row('testing', 'C')] }),
  };
});

import { StoriesHome } from '@/components/content/StoriesHome';

function show(locale: 'he' | 'en', upcoming = [{ status: 'ready' }, { status: 'ready' }, { status: 'draft' }]) {
  h.settings = [
    { feature: 'birthday', state: 'all' },
    { feature: 'weekly', state: 'testers', generate_at: '19:30:00' },
    { feature: 'annual', state: 'off' },
  ];
  h.upcoming = upcoming;
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <StoriesHome live={[]} today="2026-12-18" />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('StoriesHome copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved', () => {
    const text = show('he');
    for (const s of ['באוויר עכשיו', 'מתוזמן השבוע', 'בבדיקה', 'באוויר', 'מתוזמן', 'סיפורים', '2 השבוע', 'שבת 19:30', '31.12']) {
      expect(text).toContain(s);
    }
  });

  it('says none this week when no birthday story is ready', () => {
    expect(show('he', [{ status: 'draft' }])).toContain('אין השבוע');
    cleanup();
    expect(show('en', [])).toContain('None this week');
  });

  it('reads in English', () => {
    const text = show('en');
    for (const s of ['On air now', 'Scheduled this week', 'In testing', 'On air', 'Scheduled', 'Testing', 'Stories', '2 this week', 'Saturday 19:30']) {
      expect(text).toContain(s);
    }
    expect(text).not.toMatch(/באוויר|מתוזמן|סיפורים|השבוע/);
  });
});
