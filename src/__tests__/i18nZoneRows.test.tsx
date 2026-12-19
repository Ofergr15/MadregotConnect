// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { ZoneRows } from '@/components/academy/ZoneRows';

/** The coach's pace-zone rows read their copy from messages/{he,en}.json under `zoneRows`. */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).zoneRows;
const EN = (en as unknown as Record<string, Ns>).zoneRows;

async function mount(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <ZoneRows athleteId="synthetic-athlete" previewThresholdSec={270} />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

afterEach(() => cleanup());

describe('zoneRows copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew zone names and hint as before', async () => {
    await mount('he');
    const s = text();
    for (const w of ['קל', 'קצב מרתון', 'טמפו', 'סף', 'אינטרוולים', 'ספרינט', 'קצב מוצע', '✎ אחרי שמירת הבסיס']) {
      expect(s).toContain(w);
    }
    expect(document.querySelector('button[aria-label="עריכת טמפו"]')).not.toBeNull();
    expect(document.querySelectorAll('bdi[dir="ltr"]').length).toBeGreaterThan(3);
  });

  it('renders English with no Hebrew', async () => {
    await mount('en');
    const s = text();
    for (const w of ['Easy', 'Marathon pace', 'Tempo', 'Threshold', 'Intervals', 'Sprint', 'Suggested pace', 'After saving the baseline']) {
      expect(s).toContain(w);
    }
    expect(document.querySelector('button[aria-label="Edit Tempo"]')).not.toBeNull();
    expect(s).not.toMatch(HEBREW);
  });

  it('pluralises the hand-set count', () => {
    expect(HE.editedCount).toContain('plural');
    expect(EN.editedCount).toContain('one {1 zone');
  });
});
