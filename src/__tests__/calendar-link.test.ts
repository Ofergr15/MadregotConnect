// Edge cases for googleCalendarUrl (src/lib/calendar-link.ts), pinned to the club's
// timezone so the UTC stamps can be asserted literally. calendarLink.test.ts covers the
// timezone-agnostic basics; this file covers what only shows up with a real offset:
// winter vs summer time, a DST night, events that cross midnight / the year in UTC, and
// URL encoding of Hebrew and reserved characters. Synthetic data only.
process.env.TZ = 'Asia/Jerusalem';

import { describe, it, expect } from 'vitest';
import { googleCalendarUrl, type CalendarEventInput } from '@/lib/calendar-link';

function params(input: CalendarEventInput) {
  return new URL(googleCalendarUrl(input)).searchParams;
}
function dates(input: CalendarEventInput) {
  return params(input).get('dates');
}

describe('googleCalendarUrl — Israel time to UTC stamps', () => {
  it('winter (UTC+2): default 18:00 for 90 minutes', () => {
    expect(dates({ title: 'x', date: new Date(2026, 11, 20) })).toBe('20261220T160000Z/20261220T173000Z');
  });

  it('summer (UTC+3): default 18:00 for 90 minutes', () => {
    expect(dates({ title: 'x', date: new Date(2026, 6, 1) })).toBe('20260701T150000Z/20260701T163000Z');
  });

  it('uses only the Y/M/D of the input date, ignoring its time of day', () => {
    const lateNight = new Date(2026, 11, 20, 23, 59, 59, 999);
    const earlyMorning = new Date(2026, 11, 20, 0, 0, 1);
    expect(dates({ title: 'x', date: lateNight })).toBe('20261220T160000Z/20261220T173000Z');
    expect(dates({ title: 'x', date: earlyMorning })).toBe('20261220T160000Z/20261220T173000Z');
  });

  it('a midnight start lands on the previous UTC day', () => {
    expect(dates({ title: 'x', date: new Date(2027, 0, 1), hour: 0 })).toBe('20261231T220000Z/20261231T233000Z');
  });

  it('a late event that runs past midnight ends in the next UTC year', () => {
    expect(dates({ title: 'x', date: new Date(2026, 11, 31), hour: 23, minute: 30, durationMinutes: 180 }))
      .toBe('20261231T213000Z/20270101T003000Z');
  });

  it('duration is absolute time across the DST change (25.10.2026, 02:00 IDT → 01:00 IST)', () => {
    // 01:00 IDT = 22:00Z the day before; 120 real minutes later is 00:00Z.
    expect(dates({ title: 'x', date: new Date(2026, 9, 25), hour: 1, durationMinutes: 120 }))
      .toBe('20261024T220000Z/20261025T000000Z');
  });

  it('minute 0 and hour 0 are honoured, not replaced by the defaults', () => {
    expect(dates({ title: 'x', date: new Date(2026, 11, 20), hour: 0, minute: 0 })).toBe('20261219T220000Z/20261219T233000Z');
  });

  it('a zero-minute event starts and ends at the same instant', () => {
    expect(dates({ title: 'x', date: new Date(2026, 11, 20), hour: 6, minute: 15, durationMinutes: 0 }))
      .toBe('20261220T041500Z/20261220T041500Z');
  });

  it('drops seconds and milliseconds from the stamps', () => {
    const d = dates({ title: 'x', date: new Date(2026, 11, 20), hour: 7, minute: 5, durationMinutes: 1 });
    expect(d).toBe('20261220T050500Z/20261220T050600Z');
  });

  it('rejects an invalid date rather than emitting a broken link', () => {
    expect(() => googleCalendarUrl({ title: 'x', date: new Date('not a date') })).toThrow(RangeError);
  });
});

describe('googleCalendarUrl — encoding', () => {
  it('round-trips Hebrew and reserved URL characters in every text field', () => {
    const input = {
      title: 'אימון טמפו · 8×400 & שחרור',
      description: 'קצב 3:30 (3:40) ((3:50))\nשורה שנייה #?=+/',
      location: 'פארק הירקון, ת"א',
      date: new Date(2026, 11, 20),
    };
    const url = googleCalendarUrl(input);
    // Nothing raw that would split the query string.
    const query = url.split('?')[1];
    expect(query.split('&').every((kv) => kv.includes('='))).toBe(true);
    expect(query).not.toMatch(/[\s#]/);

    const p = new URL(url).searchParams;
    expect(p.get('text')).toBe(input.title);
    expect(p.get('details')).toBe(input.description);
    expect(p.get('location')).toBe(input.location);
  });

  it('emits exactly the five expected params, in order', () => {
    const p = params({ title: 'x', date: new Date(2026, 11, 20) });
    expect([...p.keys()]).toEqual(['action', 'text', 'dates', 'details', 'location']);
  });

  it('keeps an empty title as an empty text param', () => {
    expect(params({ title: '', date: new Date(2026, 11, 20) }).get('text')).toBe('');
  });
});
