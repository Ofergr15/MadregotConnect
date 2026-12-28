// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { DEFAULT_ACADEMY_SETTINGS } from '@/lib/academy/settings';

vi.mock('@/lib/auth/bearer-headers', () => ({ bearerHeaders: async () => ({}) }));

import { AcademySettingsPanel } from '@/components/AcademySettings';

const SETTINGS = {
  ...DEFAULT_ACADEMY_SETTINGS,
  tests: ['5k', '10k'],
  paceAlerts: false,
  tolerances: { ...DEFAULT_ACADEMY_SETTINGS.tolerances, paceSec: 10, hrBpm: 5 },
  report: { day: 1, recipients: [] as string[] },
};

async function show(locale: 'he' | 'en', over: Partial<typeof SETTINGS> = {}) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ settings: { ...SETTINGS, ...over } }) })));
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <AcademySettingsPanel />
    </NextIntlClientProvider>,
  );
  await screen.findByRole('combobox');
  return document.body.textContent ?? '';
}

describe('AcademySettings copy', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('reads in Hebrew exactly as before the strings moved', async () => {
    const text = await show('he');
    for (const s of [
      'מבחני מדידה',
      "מבחני בנצ'מרק שאפשר למדוד לפיהם את המתאמנים.",
      'מקומות למאמן',
      'מתאמנים למאמן',
      'צפצוף על קצב',
      'אין צפצוף על קצב לאף אחד, גם למי שבחרו בו',
      'סטייה מותרת מהתוכנית',
      'קצב ± (שניות לק״מ)',
      'דופק ± (פעימות)',
      "לדוגמה: יעד של 5:00 לק״מ עם ±10 שנ' נחשב בטווח בין 4:50 ל-5:10. אימון שנכתב בדופק 150 עם ±5 נחשב בטווח בין 145 ל-155.",
      'דוח שבועי',
      'נשלח ביום',
      'כברירת מחדל נשלח למייל מנהל המועדון.',
      'שמירת הגדרות',
    ]) expect(text).toContain(s);
    expect(screen.getByRole('button', { name: 'הסרת 10k' })).toBeTruthy();
    expect(screen.getByLabelText('שם מבחן חדש').getAttribute('placeholder')).toBe('לדוגמה: 5k');
    const options = [...document.querySelectorAll('option')].map(o => o.textContent);
    expect(options).toEqual(['יום ראשון', 'יום שני', 'יום שלישי', 'יום רביעי', 'יום חמישי', 'יום שישי', 'שבת']);
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('1');
  });

  it('reads in English with no Hebrew left in the copy', async () => {
    const text = await show('en');
    for (const s of [
      'Benchmark tests',
      'Spots per coach',
      'Beep on pace',
      'Nobody gets the beep on pace, not even those who chose it',
      'For example: a target of 5:00 per km with ±10 sec counts as in range between 4:50 and 5:10.',
      'Weekly report',
      'Save settings',
    ]) expect(text).toContain(s);
    expect(text).not.toMatch(/[֐-׿]/);
    expect([...document.querySelectorAll('option')][0].textContent).toBe('Sunday');
  });

  it.each([['he', 'מי שבחרו בצפצוף על קצב מקבלים אותו באימונים האישיים'], ['en', 'Those who chose the beep on pace get it in their personal workouts']] as const)('the beep on pace, when it is on (%s): only for those who chose it', async (locale, line) => {
    expect(await show(locale, { paceAlerts: true })).toContain(line);
  });
});
