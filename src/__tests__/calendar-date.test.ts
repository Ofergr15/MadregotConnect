import { describe, expect, it } from 'vitest';
import { isCalendarDate } from '@/lib/calendar-date';

describe('isCalendarDate', () => {
  it.each(['2026-01-01', '2026-06-15', '2026-12-31', '1999-12-31'])('accepts a real day: %s', (v) => {
    expect(isCalendarDate(v)).toBe(true);
  });

  it('accepts the last day of every month and refuses the day after it', () => {
    const lastDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // 2026, not a leap year
    lastDays.forEach((last, i) => {
      const month = `2026-${String(i + 1).padStart(2, '0')}`;
      expect(isCalendarDate(`${month}-${last}`), `${month}-${last}`).toBe(true);
      expect(isCalendarDate(`${month}-${last + 1}`), `${month}-${last + 1}`).toBe(false);
    });
  });

  it.each([
    ['2028-02-29', true], // every 4 years
    ['2026-02-29', false],
    ['2000-02-29', true], // a century divisible by 400
    ['2100-02-29', false], // a century that is not
  ])('follows the leap-year rule: %s → %s', (v, expected) => {
    expect(isCalendarDate(v)).toBe(expected);
  });

  it.each(['2026-00-10', '2026-13-01', '2026-01-00', '2026-01-32', '2026-99-99', '0000-00-00'])(
    'refuses a month or day out of range: %s',
    (v) => {
      expect(isCalendarDate(v)).toBe(false);
    },
  );

  it.each([
    '',
    '2026-1-1',
    '26-01-01',
    '12026-01-01',
    '-2026-01-01',
    '2026/01/01',
    '20260101',
    '01-01-2026',
    '2026-01',
    '2026-01-01T00:00:00Z',
    ' 2026-01-01',
    '2026-01-01 ',
    '2026-01-01\n',
    '2026-01-01\n2026-01-02',
    '٢٠٢٦-٠١-٠١', // Arabic-Indic digits
    'today',
  ])('refuses anything not exactly YYYY-MM-DD: %j', (v) => {
    expect(isCalendarDate(v)).toBe(false);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 20260101],
    ['a boolean', true],
    ['a Date', new Date('2026-01-01T00:00:00Z')],
    ['an array holding a valid date', ['2026-01-01']],
    ['an object that stringifies to a valid date', { toString: () => '2026-01-01' }],
  ])('refuses a non-string: %s', (_label, v) => {
    expect(isCalendarDate(v)).toBe(false);
  });
});
