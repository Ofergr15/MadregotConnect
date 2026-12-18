// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const api = vi.hoisted(() => ({ status: null as Record<string, unknown> | null }));
vi.mock('@/lib/api', () => ({
  useApi: (url: string | null) => ({ data: url ? { status: api.status } : undefined, mutate: async () => {} }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));

import { StaffSessionPhotos } from '@/components/feed/StaffSessionPhotos';

const base = {
  date: '2026-12-15', name: 'x', workout: 'Intervals', link: 'https://drive.example/f', auto: false,
  checkedAt: null as string | null, nextAt: null as string | null, found: 0, previews: [] as string[],
  published: 0, publishedId: null as string | null,
};

function screen(locale: 'he' | 'en', status: Partial<typeof base>) {
  api.status = { ...base, ...status };
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <StaffSessionPhotos enabled />
    </NextIntlClientProvider>,
  );
}
const text = () => document.body.textContent ?? '';
const labels = () => Array.from(document.querySelectorAll('[aria-label]')).map((e) => e.getAttribute('aria-label'));

describe('StaffSessionPhotos copy', () => {
  afterEach(() => cleanup());

  it('reads in Hebrew exactly as before the strings moved (waiting)', () => {
    screen('he', {});
    for (const s of ['תמונות מהאימון', 'רק לצוות', 'התמונות מאימון האיכות', 'שלישי 15.12 · Intervals',
      'התמונות עוד לא עלו — התיקייה מוכנה.', 'לפתוח את התיקייה בדרייב ‹', 'לפרסם לבד', 'בלי לאשר, כמו פעם, עם פוש לכולם'])
      expect(text()).toContain(s);
    expect(labels()).toContain('לפרסם לבד');
  });

  it('reads in Hebrew exactly as before the strings moved (photos found)', () => {
    screen('he', { found: 9, checkedAt: new Date().toISOString() });
    for (const s of ['9 חדשות', '9 תמונות בתיקייה · נבדק עכשיו', 'לפרסם לכל המועדון', 'בראש הפיד, עם לייקים ותגובות',
      'להודיע', 'פוש לטלפון', 'רק באפליקציה', 'בשקט', 'למי', 'כולם', 'מי שסימן שמגיע', 'גם בעיגול מדרגות',
      '״התמונות עלו״, להיום', 'לפרסם 6 תמונות', 'לפתוח את התיקייה בדרייב'])
      expect(text()).toContain(s);
    expect(labels()).toEqual(expect.arrayContaining(['לפרסם לכל המועדון', 'גם בעיגול מדרגות']));
  });

  it('reads in Hebrew after publishing', () => {
    screen('he', { found: 6, published: 4 });
    for (const s of ['6 תמונות בתיקייה · 4 כבר בפיד', 'להוסיף 2 לכרטיס']) expect(text()).toContain(s);
    cleanup();
    screen('he', { found: 4, published: 4 });
    expect(text()).toContain('✓ בפיד של כולם');
  });

  it('reads in English', () => {
    screen('en', { found: 1, checkedAt: new Date().toISOString() });
    for (const s of ['Session photos', 'Staff only', 'Tuesday 15.12 · Intervals', '1 photo in the folder · checked just now',
      'Publish to the whole club', 'Phone push', 'Publish 1 photo', 'Open the folder in Drive']) expect(text()).toContain(s);
  });
});
