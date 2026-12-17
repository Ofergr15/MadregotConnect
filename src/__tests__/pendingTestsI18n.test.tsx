import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { PendingTests, type PendingSubmission } from '@/components/academy/PendingTests';

const item: PendingSubmission = {
  testId: 't1',
  athleteId: 'a1',
  name: 'Dana',
  date: '2026-12-10',
  protocol: '30min',
  durationSec: 1800,
  distanceM: 6500,
  avgHr: 172,
  paceSec: 277,
  submittedAt: null,
  implausible: false,
};

function html(locale: 'he' | 'en', pending: PendingSubmission[]) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <PendingTests pending={pending} onDecided={() => {}} />
    </NextIntlClientProvider>,
  );
}

describe('PendingTests copy', () => {
  it('keeps the Hebrew markup, with every number isolated left-to-right', () => {
    const out = html('he', [item]);
    expect(out).toContain('>טסט אחד ממתין לאישור</h3>');
    expect(out).toContain('<bdi dir="ltr">6500</bdi> מ׳ · דופק <bdi dir="ltr">172</bdi></p>');
    expect(html('he', [item, { ...item, testId: 't2' }]))
      .toContain('><bdi dir="ltr">2</bdi> טסטים ממתינים לאישור</h3>');
  });

  it('renders in English with no Hebrew left over', () => {
    const out = html('en', [item, { ...item, testId: 't2', distanceM: 6.42, avgHr: null, implausible: true }]);
    expect(out).toContain('<bdi dir="ltr">2</bdi> tests awaiting approval');
    expect(out).toContain('<bdi dir="ltr">6.42</bdi> m</p>');
    expect(out).toContain('look plausible');
    expect(out).not.toMatch(/[\u0590-\u05FF]/);
    expect(html('en', [item])).toContain('One test awaiting approval');
  });
});
