// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

// Synthetic status only: one folder with 4 photos, 1 already published.
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: () => ({
    data: { status: { date: '2026-11-17', name: 'Test folder', workout: 'Test workout', link: 'https://example.test/f', auto: false, checkedAt: null, nextAt: null, found: 4, previews: [], published: 1, publishedId: 'x' } },
    mutate: async () => {},
  }),
}));
vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));
vi.mock('@/components/SizedImg', () => ({ SizedImg: () => null }));
vi.mock('@/components/ui', () => ({
  Switch: ({ ariaLabel }: { ariaLabel: string }) => <button aria-label={ariaLabel} />,
}));

import { StaffSessionPhotos } from '@/components/feed/StaffSessionPhotos';

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).staffSessionPhotos;
const EN = (en as unknown as Record<string, Ns>).staffSessionPhotos;

function mount(locale: 'he' | 'en') {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <StaffSessionPhotos enabled />
    </NextIntlClientProvider>,
  );
  return document.body.textContent ?? '';
}
afterEach(cleanup);

describe('staffSessionPhotos copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });
  it('renders the Hebrew card', () => {
    const s = mount('he');
    for (const w of ['תמונות מהאימון', 'רק לצוות', 'התמונות מאימון האיכות', 'שלישי 17.11', '3 חדשות', '4 תמונות בתיקייה · 1 כבר בפיד', 'להוסיף 3 לכרטיס', 'לפתוח את התיקייה בדרייב']) {
      expect(s).toContain(w);
    }
  });
  it('renders the English card with no Hebrew left', () => {
    const s = mount('en');
    for (const w of ['Session photos', 'Staff only', 'Tuesday 17.11', '3 new', '4 photos in the folder · 1 already in the feed', 'Add 3 to the card', 'Open the folder in Drive']) {
      expect(s).toContain(w);
    }
    expect(s).not.toMatch(HEBREW);
  });
});
