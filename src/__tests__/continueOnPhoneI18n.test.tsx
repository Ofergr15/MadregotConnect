import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ContinueOnPhone } from '@/components/install/ContinueOnPhone';

vi.mock('@/components/install/InstallGuide', () => ({ Qr: () => null }));

const html = (locale: 'he' | 'en', props: { firstName?: string | null }) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    <ContinueOnPhone token="t" onContinueHere={() => {}} {...props} />
  </NextIntlClientProvider>,
);

describe('ContinueOnPhone copy', () => {
  it('has the same keys in both locales', () => {
    expect(Object.keys(en.install.continueOnPhone).sort()).toEqual(Object.keys(he.install.continueOnPhone).sort());
  });

  it('renders the Hebrew copy with the member name in the eyebrow', () => {
    const out = html('he', { firstName: 'Dana' });
    expect(out).toContain('ממשיכים בטלפון');
    expect(out).toContain('✓ Dana, הפרטים נשמרו');
    expect(out).toContain('התראות מהמאמן');
    expect(out).toContain('אמשיך במחשב בינתיים');
  });

  it('renders English without the Hebrew copy of this component', () => {
    const out = html('en', { firstName: 'Dana' });
    expect(out).toContain('Continue on your phone');
    expect(out).toContain('✓ Dana, Details saved');
    expect(out).toContain('Email me the link');
    // The shared journey header/tracker keeps its own Hebrew; only this component's copy is checked.
    for (const v of [he.install.continueOnPhone.title, he.install.continueOnPhone.sendLink, he.install.continueOnPhone.scan]) expect(out).not.toContain(v);
  });

  it('without firstName uses the plain club eyebrow', () => {
    expect(html('en', {})).toContain('Madregot running club');
  });
});
