import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ClubWeekStats } from '@/components/week-story/ClubWeekStats';
import type { ClubWeekPayload } from '@/lib/week-story/model';

const week = { km: 1234, runners: 20, records: 0, marathons: 0 } as unknown as ClubWeekPayload;

function html(locale: 'he' | 'en', w: ClubWeekPayload) {
  const messages = locale === 'he' ? he : en;
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Jerusalem">
      <ClubWeekStats week={w} />
    </NextIntlClientProvider>,
  );
}

describe('ClubWeekStats', () => {
  it('shows km and runners, and hides the empty record / marathon tiles', () => {
    const out = html('he', week);
    expect(out).toContain('ק״מ');
    expect(out).toContain('רצים');
    expect(out).toContain('1,234');
    expect(out).not.toContain('שיאים');
    expect(out).not.toContain('מרתון');
  });

  it('adds the record and marathon tiles when there are some', () => {
    const out = html('he', { ...week, records: 3, marathons: 2 } as ClubWeekPayload);
    expect(out).toContain('שיאים');
    expect(out).toContain('מרתון');
  });

  it('speaks English in the en locale', () => {
    const out = html('en', { ...week, records: 1 } as ClubWeekPayload);
    expect(out).toContain('runners');
    expect(out).toContain('records');
    expect(out).not.toContain('רצים');
  });
});
