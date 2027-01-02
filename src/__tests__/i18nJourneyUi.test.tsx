import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { JourneyHero, JourneyTracker } from '@/components/onboarding/journey-ui';

const html = (locale: 'he' | 'en', node: ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
    {node}
  </NextIntlClientProvider>,
);

describe('journey-ui copy', () => {
  it('has the same keys in both locales, sorted', () => {
    const keys = Object.keys(he.journeyUi);
    expect(Object.keys(en.journeyUi)).toEqual(keys);
    expect(keys).toEqual([...keys].sort());
  });

  it('renders the Hebrew tracker and logo alt verbatim', () => {
    const out = html('he', <><JourneyHero title="x" /><JourneyTracker done={1} /></>);
    expect(out).toContain('alt="מדרגות"');
    for (const s of ['הרשמה', 'אישור', 'התקנה', 'כניסה']) expect(out).toContain(s);
    expect(out).toContain('aria-label="שלב 2 מתוך 4"');
  });

  it('renders English', () => {
    const out = html('en', <><JourneyHero title="x" /><JourneyTracker done={1} /></>);
    expect(out).toContain('alt="Madregot"');
    for (const s of ['Sign up', 'Approval', 'Install', 'Sign in']) expect(out).toContain(s);
    expect(out).toContain('aria-label="Step 2 of 4"');
    expect(out).not.toMatch(/[\u0590-\u05FF]/);
  });

  it('drops the install step on a computer', () => {
    const out = html('en', <JourneyTracker done={2} computer />);
    expect(out).not.toContain('Install');
    expect(out).toContain('aria-label="Step 3 of 3"');
  });

  it('the sign-in comes before the install, and is the step after the approval', () => {
    const out = html('en', <JourneyTracker done={2} />);
    expect(out.indexOf('Sign in')).toBeLessThan(out.indexOf('Install'));
    expect(out.match(/aria-current="step".*?<\/li>/)?.[0]).toContain('Sign in');
  });

  it('passes another journey\'s labels through untranslated', () => {
    const out = html('en', <JourneyTracker done={0} labels={['Form', 'Call']} />);
    expect(out).toContain('Form');
    expect(out).toContain('aria-label="Step 1 of 2"');
  });
});
