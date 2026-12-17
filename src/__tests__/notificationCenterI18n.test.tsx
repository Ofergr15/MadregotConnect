import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { BROADCAST_TEMPLATES, SURVEY_PREVIEW_BODY_HE, workoutReminder } from '@/lib/notifications/broadcast-templates';
import { SURVEY_PROMPT_BODY } from '@/lib/notifications/copy';

const HEBREW = /[֐-׿]/;
const tHe = createTranslator({ locale: 'he', messages: he, namespace: 'notificationCenter' });
const tEn = createTranslator({ locale: 'en', messages: en, namespace: 'notificationCenter' });

describe('notificationCenter messages', () => {
  it('every key the component asks for exists, and none is unused', () => {
    const src = readFileSync('src/components/NotificationCenter.tsx', 'utf8');
    const keys = Object.keys(he.notificationCenter);
    const quoted = new Set([...src.matchAll(/'(\w+)'/g)].map((m) => m[1]));
    for (const [, key] of src.matchAll(/\bt\('(\w+)'/g)) expect(keys).toContain(key);
    const nested = ['quickDays', 'templates'];
    expect(keys.filter((k) => !nested.includes(k) && !quoted.has(k))).toEqual([]);
    expect(Object.keys(he.notificationCenter.templates).sort()).toEqual(Object.keys(BROADCAST_TEMPLATES).sort());
  });

  it('is sorted, and the English has no Hebrew left in it', () => {
    for (const m of [he.notificationCenter, en.notificationCenter]) {
      expect(Object.keys(m)).toEqual(Object.keys(m).sort());
    }
    expect(JSON.stringify(en.notificationCenter)).not.toMatch(HEBREW);
  });

  it('renders the Hebrew sentences exactly as the old inline strings did', () => {
    expect(tHe('academyCount', { count: 1 })).toBe('👥 1 רצי אקדמיה יקבלו את זה');
    expect(tHe('surveyResponses', { count: 0 })).toBe('0 תשובות');
    expect(tHe('dayName', { day: he.common.dayNames[0] })).toBe('יום ראשון');
    const audience = tHe('summaryGroup', { name: 'A' });
    expect(tHe('confirmSurvey', { audience })).toBe('הסקר יישלח לדבוקת "A"');
    expect(tHe('confirmMessageNow', { audience: tHe('summaryAll') })).toBe('ההתראה תישלח לכל הרצים עכשיו');
    expect(tHe('confirmMessageScheduled', { audience: tHe('summaryAll') })).toBe('ההתראה תישלח לכל הרצים — מתוזמן');
  });

  it('counts in English', () => {
    expect(tEn('surveyResponses', { count: 1 })).toBe('1 response');
    expect(tEn('academyCount', { count: 3 })).toBe('👥 3 academy runners will get this');
  });
});

describe('what the composer sends does not depend on the UI language', () => {
  it('every template has a Hebrew and an English version', () => {
    for (const tpl of Object.values(BROADCAST_TEMPLATES)) {
      expect(tpl.titleHe).toMatch(HEBREW);
      expect(tpl.bodyHe).toMatch(HEBREW);
      expect(tpl.titleEn + tpl.bodyEn).not.toMatch(HEBREW);
    }
  });

  it('the workout reminder names the day in Hebrew', () => {
    expect(workoutReminder(2, '8x400')).toEqual({
      titleHe: 'תזכורת אימון 🏃', bodyHe: 'יום שלישי: 8x400', titleEn: 'Workout reminder 🏃', bodyEn: '8x400',
    });
    expect(workoutReminder(6, '').bodyHe).toBe('יום שבת: אימון');
  });

  it('the survey preview shows the body the push really carries', () => {
    expect(SURVEY_PREVIEW_BODY_HE).toBe(SURVEY_PROMPT_BODY.he);
  });
});
