import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { WaitingCard } from '@/components/academy/MyTest';
import type { PendingSubmission } from '@/components/academy/PendingTests';

const item = { testId: 't1', athleteId: 'a1', date: '2026-12-10', distanceM: 7200, paceSec: 250 } as unknown as PendingSubmission;

function html(locale: 'he' | 'en', it: PendingSubmission) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <WaitingCard item={it} />
    </NextIntlClientProvider>,
  );
}

describe('MyTest WaitingCard copy', () => {
  it('has the same keys in both locales', () => {
    expect(Object.keys(en.myTestCard).sort()).toEqual(Object.keys(he.myTestCard).sort());
  });

  it('renders in Hebrew with the pace unit', () => {
    const out = html('he', item);
    expect(out).toContain('הטסט שלך נשלח למאמן.');
    expect(out).toContain('לק״מ');
  });

  it('renders in English, and omits the pace unit when there is no pace', () => {
    expect(html('en', item)).toContain('Your test was sent to the coach.');
    expect(html('en', item)).toContain('/km');
    expect(html('en', { ...item, paceSec: null } as PendingSubmission)).not.toContain('/km');
  });
});
