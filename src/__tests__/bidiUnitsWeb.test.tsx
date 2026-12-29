import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import en from '../../messages/en.json';
import he from '../../messages/he.json';
import { Figure } from '@/components/BidiText';
import type { ParsedWorkout } from '@/lib/ai/types';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { getDefaultPaceProfile } from '@/lib/garmin/pace';
import { teammateActivityCopy } from '@/lib/notifications/copy';

/** A distance on the website reads "8.1 ק״מ", number first; and what leaves the website holds no mark of it. */
const raw = (text: string | null | undefined) => renderToStaticMarkup(<Figure text={text} />);
const html = (text: string) => raw(text).replace(' class="whitespace-nowrap"', '');
const MARKS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
/** Files that hold `text`, by git: the tree is too big to read file by file. */
const holding = (text: string, ...paths: string[]) => {
  try { return execFileSync('git', ['grep', '-lE', text, '--', ...paths], { encoding: 'utf8' }).split('\n').filter((f) => f && !f.includes('__tests__')); } catch { return []; }
};

describe('Figure', () => {
  it('a Hebrew unit comes after its number', () => {
    expect(html('8.1 ק״מ')).toBe('<bdi dir="rtl"><bdi dir="ltr">8.1</bdi> ק״מ</bdi>');
    expect(html('850 מ׳')).toBe('<bdi dir="rtl">850 מ׳</bdi>');
  });
  it('a range, a pace and a repeat keep their own order inside it', () => {
    expect(html('8–10 ק״מ')).toBe('<bdi dir="rtl"><bdi dir="ltr">8–10</bdi> ק״מ</bdi>');
    expect(html('4:10 לק״מ')).toBe('<bdi dir="rtl"><bdi dir="ltr">4:10</bdi> לק״מ</bdi>');
    expect(html('4:10–4:20 לק״מ')).toBe('<bdi dir="rtl"><bdi dir="ltr">4:10–4:20</bdi> לק״מ</bdi>');
    expect(html('6×1000 מ׳')).toBe('<bdi dir="rtl"><bdi dir="ltr">6×1000</bdi> מ׳</bdi>');
    expect(html('~8–10 ק״מ')).toBe('<bdi dir="auto"><bdi dir="ltr">~8–10</bdi> ק״מ</bdi>');
    expect(html('+8 ק״מ')).toBe('<bdi dir="auto"><bdi dir="ltr">+8</bdi> ק״מ</bdi>');
    expect(html('א+8–10')).toBe('<bdi dir="auto">א+<bdi dir="ltr">8–10</bdi></bdi>');
    expect(html('5 ק״מ + 3 ק״מ')).toBe('<bdi dir="rtl">5 ק״מ + 3 ק״מ</bdi>');
  });
  it('English stays left to right, and words stay with the page', () => {
    expect(html('8.1 km')).toBe('<bdi dir="ltr"><bdi dir="ltr">8.1</bdi> km</bdi>');
    expect(html('ריצה קלה 8 ק״מ')).toBe('<bdi dir="auto">ריצה קלה 8 ק״מ</bdi>');
  });
  it('one value and its unit stay on one line; a longer line may wrap', () => {
    for (const text of ['8.1 ק״מ', '8–10 ק״מ', '4:10–4:20 לק״מ', '6×1000 מ׳', '+8 ק״מ', '8.1 km']) expect(raw(text)).toContain('whitespace-nowrap');
    for (const text of ['2 ק״מ חימום ואז 6×1000 מ׳', '8:20 · ~7.5 ק״מ', 'ריצה קלה 8 ק״מ']) expect(raw(text)).not.toContain('whitespace-nowrap');
  });
  it('no text shows nothing', () => {
    for (const text of [undefined, null, '']) expect(raw(text)).toBe('<bdi dir="auto"></bdi>');
  });
  it('adds no character to the text', () => {
    for (const text of ['8.1 ק״מ', '8–10 ק״מ', '6×1000 מ׳', '3 × (2 × 2 ק״מ) ב־3:50–3:55', '+8–10 ק״מ', 'Tempo 5 km']) expect(html(text).replace(/<[^>]+>/g, '')).toBe(text);
  });
});

it('no page puts a value with its unit in a left-to-right element', () => {
  const forced = /<(bdi|span|b|div)\b[^>]*\bdir="ltr"[^>]*>[^<]*\{(units\.(km|m)|unit|tc?\('(km|m|unitKm|kmUnit|perKm)'\)|readHeadline\(|stepLength\()/;
  const files = holding('dir="ltr"', 'src/app/*.tsx', 'src/components/*.tsx');
  expect(files.length).toBeGreaterThan(50);
  const bad = files.filter((f) => forced.test(readFileSync(f, 'utf8')));
  expect(bad).toEqual([]);
});

describe('what leaves the website', () => {
  it('the server never uses the page helper', () => {
    expect(holding("from '@/components/BidiText", 'src/lib', 'src/app/api')).toEqual([]);
    expect(holding('textDir\\(', 'src/lib', 'src/app/api')).toEqual(['src/lib/bidi.ts']);
  });
  it('a workout for the watch and a push are as they were, with no hidden mark', () => {
    const workout: ParsedWorkout = { dayOfWeek: 2, name: '6×1000 מ׳', description: '', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'no_target', notes: '8–10 ק״מ בקצב 4:10 לק״מ' }] };
    const watch = JSON.stringify(convertToGarminWorkout(workout, getDefaultPaceProfile()));
    expect(watch).toContain('6×1000 מ׳');
    expect(watch).toContain('8–10 ק״מ בקצב 4:10 לק״מ');
    expect(watch).not.toMatch(MARKS);
    const push = teammateActivityCopy('he', { name: 'דנה', gender: null, km: '8.1' });
    expect(push.pushBody).toBe('ריצה חדשה של דנה • 8.1 ק"מ');
    expect(push.historyBody).toBe('8.1 ק"מ');
  });
});

it('the line under a threshold speaks to nobody as a man or a woman', () => {
  expect(he.completion.fields.thresholdSub).toBe('לפיו נקבעים כל הקצבים והעומס');
  expect(en.completion.fields.thresholdSub).toBe('Every pace and the load come from it');
});
