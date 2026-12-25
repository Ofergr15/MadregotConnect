import { describe, expect, it } from 'vitest';
import { holdsTime, pacesOf, withoutPaces } from '@/lib/academy/pace-text';

const own = [[198, 202], [206, 206], [218, 222], [370, 420]] as const;

describe('a pack’s paces out of a note (R59-01)', () => {
  it.each([
    'Meet at 19:30', 'נפגשים ב-19:30', 'נפגשים בשעה 6:15', 'יוצאים ב-6:15', 'Start at 6:15', 'עד 7:00 בחניה',
    '2:00 rest', '2:00 מנוחה', '3:20 הליכה בין החזרות', '10 ק״מ ב-39:00', 'חצי מרתון 1:45', 'מרתון ב-3:20:00',
    '3.20 ק״מ', '3.20 km', 'ב-3.10 אין אימון', '3.20-3.25 ק״מ', '4.30-4.40', '6:00-7:30 בפארק', 'at 6:00-6:30', 'משהו 4:44', 'נפגשים 5:00-5:30', '3:20-5:00', '12.10', 'בלי שום מספר',
  ])('stays: %s', (text) => {
    expect(withoutPaces(text, own)).toBe(text);
  });

  it.each([
    ['4:30-4:40', ''],
    ['קל, 4:30-4:40', 'קל'],
    ['לרוץ ב-4:30-4:40', 'לרוץ'],
    ['4:30/km', ''],
    ['6x1000 ב-3:20', '6x1000'],
    ['3:20 / 3:30 / 3:40', ''],
    ['3:20/3:30 חזק', 'חזק'],
    ['בקצב 3:20/3:30/3:40', ''],
    ['3:20-3:25 / 3:30-3:35', ''],
    ['3:20-3:25/3:30-3:35/3:40-3:45 חזק', 'חזק'],
    ['3.20 חזק', 'חזק'],
    ['לרוץ ב-3.20', 'לרוץ'],
    ['קצב 4.44', ''],
    ['5x1000 ב-3:20 מנוחה 2:00', '5x1000 מנוחה 2:00'],
    ['5x1000 at 3:20 rest 2:00', '5x1000 rest 2:00'],
    ['5x1000 ב־3:20, מנוחה 2:00', '5x1000, מנוחה 2:00'],
    ['5x1000 ב-3:20 מנוחה של 2:00', '5x1000 מנוחה של 2:00'],
    ['מ-3:22 עד 3:18 חזק', 'חזק'],
    ['from 3:22 to 3:18, hard', 'hard'],
    ['נפגשים 6:15, 6x1000 3:20', 'נפגשים 6:15, 6x1000'],
    ['קצב: 3:20', ''],
    ['pace: 3:20', ''],
    ['קצב: 6:15', ''],
    ['טמפו 4:00-4:10-4:20', 'טמפו'],
    ['03:20/km', ''],
    ['קל 6:15-6:30', 'קל'],
    ['לרוץ ב-4:30/km', 'לרוץ'],
    ['Run at 4:30/km, then relax', 'Run, then relax'],
    ['קל 5:10 לק״מ', 'קל'],
    ['קל 5.10/ק״מ', 'קל'],
    ['4:30 דק׳/ק״מ', ''],
    ['בקצב 4:44 עד הסוף', 'עד הסוף'],
    ['3:20 (3:30) ((3:40)) חזק', 'חזק'],
    ['חזק, 3:20', 'חזק'],
    ['5 × 1 ק״מ ב-3:20', '5 × 1 ק״מ'],
    ['Meet at 19:30, 4:30-4:40, 2:00 rest', 'Meet at 19:30, 2:00 rest'],
    ['נפגשים ב-19:30\n4:30/km', 'נפגשים ב-19:30'],
  ])('goes: %s', (text, left) => {
    expect(withoutPaces(text, own)).toBe(left);
  });

  it('the workout’s own paces are read from every pack and inside a repeat', () => {
    expect([...pacesOf([{ order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 2, repeatSteps: [
      { order: 1, type: 'interval', durationType: 'open', targetType: 'pace', targetPaceMinPerKm: 200, group2Pace: { min: 206, max: 210 } },
      { order: 2, type: 'rest', durationType: 'open', targetType: 'no_target', notes: '2:00 הליכה' },
    ] }, { order: 2, type: 'active', durationType: 'open', targetType: 'no_target', notes: '60 דקות 4:40-5:15' }])]).toEqual([[200, 200], [206, 210], [280, 315]]);
  });

  it('a time that stayed and may be a pace is pointed at', () => {
    for (const text of ['דבוקה 2 3:30', 'ב-3.44', '4.30-4.40', 'at 6:15']) expect(holdsTime(text)).toBe(true);
    for (const text of ['נפגשים ב-19:30', '10 ק״מ ב-39:00', 'קל', null]) expect(holdsTime(text)).toBe(false);
  });
});
