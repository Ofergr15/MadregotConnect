import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { COMPOSE_TEMPLATES, SURVEY_PUSH_BODY_HE, workoutReminder } from '@/lib/notifications/compose-templates';

const week = (weekStart: string, km: number, target?: { min: number; max: number }) => ({ weekStart, km, runs: 3, durationSec: 1, target });
vi.mock('@/lib/api', () => ({
  apiHeaders: async () => ({}),
  useApi: () => ({ data: { series: [week('2026-11-30', 40), week('2026-12-07', 52.5, { min: 45, max: 55 })], weeksReturned: 12, peakKm: 52.5, avgKm: 46.3 } }),
}));

import { VolumeHistory } from '@/components/VolumeHistory';

const HEBREW = /[֐-׿]/;
const html = (locale: 'he' | 'en') => renderToStaticMarkup(
  <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem"><VolumeHistory athleteId="a" /></NextIntlClientProvider>,
);

describe('VolumeHistory copy', () => {
  it('reads in Hebrew exactly as the inline strings did', () => {
    const out = html('he');
    for (const s of [
      'נפח שבועי', '+12.5 ק״מ', 'שבועות', 'חודשים', 'שנים',
      'שיא: <b class="text-ink-700 tabular-nums">52.5</b> ק״מ', 'ממוצע: <b class="text-ink-700 tabular-nums">46.3</b> ק״מ',
      'ק״מ לשבוע (שני–ראשון), 12 שבועות אחרונים', 'הירוק = טווח היעד של אותו שבוע',
    ]) expect(out).toContain(s);
  });

  it('has no Hebrew left for an English reader', () => {
    const out = html('en');
    for (const s of ['Weekly volume', '+12.5 km', 'Peak: <b', 'Km per week (Mon–Sun), last 12 weeks']) expect(out).toContain(s);
    expect(out).not.toMatch(HEBREW);
  });
});

describe('NotificationCenter copy', () => {
  it('builds the same Hebrew sentences as before', () => {
    const t = createTranslator({ locale: 'he', messages: he, namespace: 'notificationCenter' });
    expect(t('confirmNow', { audience: t('toAll') })).toBe('ההתראה תישלח לכל הרצים עכשיו');
    expect(t('confirmScheduled', { audience: t('toGroup', { name: 'A' }) })).toBe('ההתראה תישלח לדבוקת "A" — מתוזמן');
    expect(t('confirmSurvey', { audience: t('toAcademy') })).toBe('הסקר יישלח לרצי האקדמיה');
    expect(t('academyCount', { count: 12 })).toBe('👥 12 רצי אקדמיה יקבלו את זה');
    expect(t('responses', { count: 1 })).toBe('1 תשובות');
  });

  it('counts one and many in English', () => {
    const t = createTranslator({ locale: 'en', messages: en, namespace: 'notificationCenter' });
    expect(t('responses', { count: 1 })).toBe('1 response');
    expect(t('responses', { count: 4 })).toBe('4 responses');
    expect(t('academyCount', { count: 12 })).toBe('👥 12 academy runners will get this');
  });

  it('every template chip has a label', () => {
    for (const { key } of COMPOSE_TEMPLATES) {
      expect(he.notificationCenter.templates[key], key).toBeTruthy();
      expect(en.notificationCenter.templates[key], key).toBeTruthy();
    }
  });

  it('what is SENT stays Hebrew in the Hebrew field, whatever language the admin reads', () => {
    expect(workoutReminder(0, '10×400')).toEqual({
      titleHe: 'תזכורת אימון 🏃', bodyHe: 'יום ראשון: 10×400', titleEn: 'Workout reminder 🏃', bodyEn: '10×400',
    });
    expect(workoutReminder(6, null).bodyHe).toBe('יום שבת: אימון');
    for (const tpl of COMPOSE_TEMPLATES) expect(`${tpl.titleEn}${tpl.bodyEn}`).not.toMatch(HEBREW);
    expect(SURVEY_PUSH_BODY_HE).toBe('לחצו לענות על הסקר');
  });
});
