import { describe, it, expect } from 'vitest';
import { googleCalendarUrl } from '@/lib/calendar-link';

function stamp(d: Date) {
  return d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

function parse(url: string) {
  const u = new URL(url);
  return { u, p: u.searchParams };
}

describe('googleCalendarUrl', () => {
  it('builds a Google Calendar TEMPLATE link with title, details and location', () => {
    const { u, p } = parse(
      googleCalendarUrl({ title: 'Tempo & strides', description: 'Bring water', location: 'Park', date: new Date(2026, 11, 20) }),
    );
    expect(u.origin + u.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(p.get('action')).toBe('TEMPLATE');
    expect(p.get('text')).toBe('Tempo & strides');
    expect(p.get('details')).toBe('Bring water');
    expect(p.get('location')).toBe('Park');
  });

  it('defaults to 18:00 local and a 90-minute session', () => {
    const date = new Date(2026, 11, 20, 3, 17, 45);
    const start = new Date(2026, 11, 20, 18, 0, 0, 0);
    const end = new Date(start.getTime() + 90 * 60000);
    const { p } = parse(googleCalendarUrl({ title: 'x', date }));
    expect(p.get('dates')).toBe(`${stamp(start)}/${stamp(end)}`);
  });

  it('honours hour, minute and duration, and does not mutate the input date', () => {
    const date = new Date(2026, 11, 20, 9, 30);
    const before = date.getTime();
    const start = new Date(2026, 11, 20, 6, 15, 0, 0);
    const end = new Date(start.getTime() + 45 * 60000);
    const { p } = parse(googleCalendarUrl({ title: 'x', date, hour: 6, minute: 15, durationMinutes: 45 }));
    expect(p.get('dates')).toBe(`${stamp(start)}/${stamp(end)}`);
    expect(date.getTime()).toBe(before);
  });

  it('emits empty details/location when omitted and UTC stamps in YYYYMMDDTHHMMSSZ form', () => {
    const { p } = parse(googleCalendarUrl({ title: 'x', date: new Date(2026, 0, 5) }));
    expect(p.get('details')).toBe('');
    expect(p.get('location')).toBe('');
    expect(p.get('dates')).toMatch(/^\d{8}T\d{6}Z\/\d{8}T\d{6}Z$/);
  });
});
