import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { clockParts } from '@/lib/time-entry';
import { parseDuration } from '@/components/ManualActivitySheet';
import { parseClock } from '@/components/academy/TraineeSetup';
import { parseQuickText } from '@/lib/academy/quick-text';
import { parseClubText } from '@/lib/day-session/workout';
import { attachResults, parseAcademyWorkbook, parseResultSeconds, timeCellText } from '@/lib/academy/sheet-import';

// Seconds (and minutes under an hour) above 59 are a typo. "4:75" was saved as 5:15.

describe('typed clocks', () => {
  it('clockParts: only the first part can pass 59', () => {
    expect(clockParts('75:30')).toEqual([75, 30]);
    expect(clockParts('1:02:59')).toEqual([1, 2, 59]);
    for (const t of ['4:75', '4:60', '1:75:00', '1:02:60', 'x', '4:-5', '1:2:3:4']) expect(clockParts(t), t).toBeNull();
  });
  it('a run entered by hand', () => {
    expect([parseDuration('45:30'), parseDuration('90:00'), parseDuration('1:02:30')]).toEqual([2730, 5400, 3750]);
    for (const t of ['45:75', '1:75:00', '1:02:60', '45', '']) expect(parseDuration(t), t).toBeNull();
  });
  it('the result a coach enters in place of a test', () => {
    expect([parseClock('42:00'), parseClock('4:45'), parseClock('1:32:00'), parseClock('20')]).toEqual([2520, 285, 5520, 1200]);
    for (const t of ['4:75', '42:60', '1:75:00', 'x']) expect(parseClock(t), t).toBeNaN();
  });
});

describe('a workout in words', () => {
  it.each([
    ['5x1000 ב-4:75 מנוחה 2:00', '4:75'], ['5x1000 ב־4:05-4:75 מנוחה 2:00', '4:05-4:75'], ['10 ק"מ ב-4:75', '4:75'],
    ['5x1000 (4:75) מנוחה 2:00', '4:75'], ['5x1000 ב-4:05 מנוחה 1:75', '1:75'], ['10 ק"מ 1:04:75', '1:04:75'],
    ['5x1000 ב-0:90 מנוחה 2:00', '0:90'], ['5x1000 0:90 מנוחה 2:00', '0:90'], ['5x1000 בקצב 0:75 מנוחה 2:00', '0:75'],
  ])('%s: the clock is named, and is in no step', (text, bad) => {
    const p = parseQuickText(text);
    expect(p.unknown).toEqual([bad]);
    expect(p.steps.length).toBeGreaterThan(0);
    expect(JSON.stringify(p.steps)).not.toMatch(/\b(315|135|90|75)\b/);
  });
  it('4:59 is read as before', () => {
    const p = parseQuickText('5x1000 ב-4:59 מנוחה 2:00');
    expect(p.unknown).toEqual([]);
    expect(p.steps[0]).toMatchObject({ effort: { kind: 'pace', min: 299 } });
  });
  // Coaches write a short rest or rep like this: nothing else can be meant.
  it.each([
    ['5x1000 ב-4:05 מנוחה 0:90', 90], ['5x1000 ב-4:05 מנוחה 0:75', 75], ['5x1000 ב-4:05 0:90 מנוחה', 90],
    ["5x1000 ב-4:05 ג'וג 0:90", 90], ['5x1000 ב-4:05 + 0:90 הליכה', 90],
  ])('%s: a rest of %d seconds', (text, sec) => {
    const p = parseQuickText(text);
    expect(p.unknown).toEqual([]);
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]).toMatchObject({ work: { measure: 'distance', value: 1000 }, effort: { min: 245 }, rest: { length: { measure: 'time', value: sec } } });
  });
  it('a rep of 0:90 is ninety seconds', () => {
    const p = parseQuickText('6x0:90 ב-4:05 מנוחה 1:00');
    expect(p.unknown).toEqual([]);
    expect(p.steps[0]).toMatchObject({ count: 6, work: { measure: 'time', value: 90 }, effort: { min: 245 }, rest: { length: { value: 60 } } });
  });
  it("the day session: another pack's pace of 4:75 is named, and no pack gets 5:15", () => {
    const p = parseClubText('5x1000 ב-4:05 (4:75) מנוחה 0:90');
    expect(p.unknown).toEqual(['4:75']);
    expect(JSON.stringify(p.steps)).not.toContain('315');
    expect(JSON.stringify(p.steps)).toContain('90');
    expect(JSON.stringify(parseClubText('5x1000 ב-4:05 (4.75) מנוחה 2:00').steps)).not.toContain('315');
    expect(JSON.stringify(parseClubText('5x1000 ב-4:05 (4:25) מנוחה 2:00').steps)).toContain('265');
  });
});

describe("the academy's file", () => {
  const book = (cells: Array<string | number | null>) => parseAcademyWorkbook({
    sheetNames: ['Form Responses 1', 'טבלת מדדים וקצבים'],
    sheets: { 'Form Responses 1': [['שם ושם משפחה'], ['דנה כהן']], 'טבלת מדדים וקצבים': [['Name', '5K', '10K'], ['דנה כהן', ...cells]] },
  });
  it('a clock that cannot be is no result, and the preview gets it by name', () => {
    expect(parseResultSeconds('41:75', 10)).toBeNull();      // was 42:15
    expect(parseResultSeconds('1:75:00', 21.0975)).toBeNull();
    const p = book(['20:00', '41:75']);
    expect(p.rows[0].sheetResults).toEqual({ '5k': 1200 });
    expect(p.unread).toEqual([{ name: 'דנה כהן', column: '10K', text: '41:75' }]);
  });
  it('a person whose only time was not understood has no results', () => {
    const p = book(['4:75', null]);
    expect(p.unread.map((u) => u.text)).toEqual(['4:75']);
    expect(p.rows[0].sheetResults).toBeNull();
    expect(p.withResults).toBe(0);
    expect(attachResults(p.rows, [{ name: 'דנה כהן', results: {} }])[0].sheetResults).toBeNull();
  });
  it('a time the file keeps as a number is said too; words and empty cells are not', () => {
    expect(book([0.21875, 'אין']).unread).toEqual([{ name: 'דנה כהן', column: '5K', text: '5:15' }]);
    expect(book(['20:00', '42:00']).unread).toEqual([]);
    expect([timeCellText(0.06769675925925926), timeCellText(25), timeCellText(0), timeCellText('fast'), timeCellText(undefined)]).toEqual(['1:37:29', '25', null, null, null]);
  });
  it('the words, in both languages', () => {
    const Line = () => { const t = useTranslations('academyImportFlow'); return <p>{t.rich('unreadTime', { text: '4:75', num: (c) => <bdi dir="ltr">{c}</bdi> })}</p>; };
    const html = (locale: string, messages: typeof he) => renderToStaticMarkup(<NextIntlClientProvider locale={locale} messages={messages}><Line /></NextIntlClientProvider>);
    expect(html('he', he)).toContain('לא הבנתי: &quot;<bdi dir="ltr">4:75</bdi>&quot;');
    expect(html('en', en as unknown as typeof he)).toContain('<bdi dir="ltr">4:75</bdi>');
  });
});
