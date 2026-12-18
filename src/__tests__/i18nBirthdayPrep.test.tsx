// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { BirthdayPrep, type PrepRow } from '@/components/birthday/BirthdayPrep';

/**
 * The birthday story prep form reads its copy from messages/{he,en}.json under
 * `birthdayPrep`. Hebrew renders as it did before the move; English has no Hebrew left.
 */

const HEBREW = /[֐-׿]/;
type Ns = Record<string, string>;
const HE = (he as unknown as Record<string, Ns>).birthdayPrep;
const EN = (en as unknown as Record<string, Ns>).birthdayPrep;

const ROW: PrepRow = {
  athleteId: 'a1',
  name: 'Dana Levi',
  birthday: '1990-05-01',
  config: { photos: { km: 'https://example.test/km.jpg' } } as PrepRow['config'],
};

async function mount(locale: 'he' | 'en') {
  await act(async () => {
    render(
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        <BirthdayPrep row={ROW} />
      </NextIntlClientProvider>,
    );
  });
}
const text = () => document.body.textContent ?? '';

afterEach(() => cleanup());

describe('birthdayPrep copy', () => {
  it('keeps he and en keys in step', () => {
    expect(Object.keys(EN).sort()).toEqual(Object.keys(HE).sort());
  });

  it('renders the Hebrew exactly as before', async () => {
    await mount('he');
    const s = text();
    for (const w of ['השם בסטורי (בעברית)', 'מילה אישית מהמועדון (שקף ״תודה״ — בלי טקסט אין שקף). שורה חדשה = פסקה.',
      'שם הריצה של השנה', 'זמן רשמי (אם שונה מהשעון)', 'תמונות לפי שקף · בלי תמונה: תמונת מועדון, או רקע בלי תמונה',
      'פתיחה', 'תודה', 'קילומטרים', 'רצף', 'ריצת השנה', 'הכי ארוכה', 'טיפוס', 'הסיכום', 'שמירת התוכן', 'הסטורי המלא']) {
      expect(s).toContain(w);
    }
    expect(document.querySelector('input[placeholder="מרתון ברלין"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="הסרת התמונה של קילומטרים"]')).not.toBeNull();
  });

  it('renders English with no Hebrew', async () => {
    await mount('en');
    const s = text();
    for (const w of ['Name in the story (in Hebrew)', 'Run of the year name', 'Official time (if different from the watch)',
      'Intro', 'Kilometres', 'Summary', 'Save content', 'Full story']) {
      expect(s).toContain(w);
    }
    expect(s).not.toMatch(HEBREW);
    expect(document.querySelector('input[placeholder="Berlin Marathon"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="Remove the Kilometres photo"]')).not.toBeNull();
  });
});
