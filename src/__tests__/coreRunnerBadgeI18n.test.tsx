import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import CoreRunnerBadge from '@/components/CoreRunnerBadge';

function html(locale: 'he' | 'en', variant: 'mark' | 'chip') {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <CoreRunnerBadge variant={variant} />
    </NextIntlClientProvider>,
  );
}

describe('CoreRunnerBadge copy', () => {
  it('reads in Hebrew exactly as it did before the string moved', () => {
    const mark = html('he', 'mark');
    expect(mark).toContain('aria-label="רץ גרעין"');
    expect(mark).toContain('title="רץ גרעין"');
    expect(html('he', 'chip')).toContain('</span>רץ גרעין</span>');
  });

  it('reads in English with no Hebrew left', () => {
    const mark = html('en', 'mark');
    expect(mark).toContain('aria-label="Core Runner"');
    expect(mark).toContain('title="Core Runner"');
    const chip = html('en', 'chip');
    expect(chip).toContain('</span>Core Runner</span>');
    expect(mark + chip).not.toMatch(/[א-ת]/);
  });
});
