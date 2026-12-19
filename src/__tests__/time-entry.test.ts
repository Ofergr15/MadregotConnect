import { describe, expect, it } from 'vitest';
import { typeClock } from '@/lib/time-entry';

// The basic layout, colons and the cap are in timeEntry.test.ts. This file covers the field as it
// is really used: a controlled input that feeds typeClock its own output on every key.

/** Every value the field shows while `keys` are pressed one at a time. */
function typeKeys(keys: string, maxDigits?: number): string[] {
  let value = '';
  return [...keys].map((key) => (value = typeClock(value + key, maxDigits)));
}

/** Every value the field shows while backspace is pressed until it is empty. */
function backspaceAll(start: string): string[] {
  const seen: string[] = [];
  let value = start;
  while (value !== '' && seen.length < 20) {
    value = typeClock(value.slice(0, -1));
    seen.push(value);
  }
  return seen;
}

describe('typeClock — typing key by key', () => {
  it('moves the colons as the digits arrive', () => {
    expect(typeKeys('23400')).toEqual(['2', '23', '2:34', '23:40', '2:34:00']);
    expect(typeKeys('3655')).toEqual(['3', '36', '3:65', '36:55']);
  });

  it('ignores a key past the cap instead of shifting the time', () => {
    expect(typeKeys('1234567').slice(-2)).toEqual(['12:34:56', '12:34:56']);
    expect(typeKeys('44530', 4).slice(-2)).toEqual(['44:53', '44:53']);
  });

  it('lets a time start with a zero', () => {
    expect(typeKeys('0730')).toEqual(['0', '07', '0:73', '7:30']);
    expect(typeKeys('0045')).toEqual(['0', '00', '0:04', '0:45']);
  });

  it('gives a leading zero back to the cap, so six real digits still fit', () => {
    expect(typeKeys('0123456').at(-1)).toBe('12:34:56');
  });
});

describe('typeClock — deleting', () => {
  it('lays the remaining digits out again and can always reach empty', () => {
    expect(backspaceAll('2:34:00')).toEqual(['23:40', '2:34', '23', '2', '']);
    expect(backspaceAll('0:45')).toEqual(['04', '0', '']);
  });
});

describe('typeClock — edge input', () => {
  it('is empty when there are no digits', () => {
    for (const raw of ['', '   ', ':', '::', 'abc', 'שעה']) expect(typeClock(raw)).toBe('');
  });

  it('keeps one or two digits as typed', () => {
    for (const raw of ['0', '00', '07', '59']) expect(typeClock(raw)).toBe(raw);
  });

  it('collapses all-zero input to 0:00', () => {
    for (const raw of ['000', '0000', '00:00:00']) expect(typeClock(raw)).toBe('0:00');
  });

  it('drops zero hours but keeps zeros inside the time', () => {
    expect(typeClock('00:36:55')).toBe('36:55');
    expect(typeClock('00:00:45')).toBe('0:45');
    expect(typeClock('1:00:05')).toBe('1:00:05');
    expect(typeClock('10:00:00')).toBe('10:00:00');
  });

  it('keeps only the digits of pasted text', () => {
    expect(typeClock('\u200f2:34:00\n')).toBe('2:34:00');
    expect(typeClock('1h18m40s')).toBe('1:18:40');
    expect(typeClock('-7.30')).toBe('7:30');
  });

  it('formats only: an impossible minute or second is left for the caller to reject', () => {
    expect(typeClock('9999')).toBe('99:99');
    expect(typeClock('17599')).toBe('1:75:99');
  });

  it('does not change its own output', () => {
    for (const raw of ['', '7', '42', '730', '3655', '23400', '241200', '000']) {
      const once = typeClock(raw);
      expect(typeClock(once)).toBe(once);
    }
  });
});
