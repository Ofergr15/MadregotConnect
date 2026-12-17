import { afterEach, describe, expect, it, vi } from 'vitest';
import { dayKeyRelation, dayKeyToDate, feedDayKey, isRecentlyPublished, slugify } from '@/lib/utils';

describe('dayKeyRelation', () => {
  // 2026-06-10 12:00 UTC is midday in Israel, so the Israeli date is the 10th.
  const now = new Date('2026-06-10T12:00:00Z');

  it('names today, yesterday and older', () => {
    expect(dayKeyRelation('2026-06-10', now)).toBe('today');
    expect(dayKeyRelation('2026-06-09', now)).toBe('yesterday');
    expect(dayKeyRelation('2026-06-08', now)).toBe('older');
    expect(dayKeyRelation('2026-06-11', now)).toBe('older');
  });

  it('crosses a month boundary', () => {
    expect(dayKeyRelation('2026-05-31', new Date('2026-06-01T09:00:00Z'))).toBe('yesterday');
  });

  it('uses the Israeli calendar day, not the UTC one', () => {
    // 22:30 UTC on the 9th is already 01:30 on the 10th in Israel (summer, UTC+3).
    const lateEvening = new Date('2026-06-09T22:30:00Z');
    expect(dayKeyRelation('2026-06-10', lateEvening)).toBe('today');
    expect(dayKeyRelation('2026-06-09', lateEvening)).toBe('yesterday');
  });
});

describe('feedDayKey', () => {
  it('reads a post as a real instant, in Israel time', () => {
    expect(feedDayKey('2026-06-09T22:30:00Z')).toBe('2026-06-10');
    expect(feedDayKey('2026-06-09T22:30:00Z', null)).toBe('2026-06-10');
  });

  it('reads an activity by its stored wall clock, ignoring occurred_at', () => {
    // start_time holds the athlete's local clock as if UTC: 23:30 on the 9th stays the 9th.
    expect(feedDayKey('2026-06-10T05:00:00Z', '2026-06-09T23:30:00Z')).toBe('2026-06-09');
  });
});

describe('dayKeyToDate', () => {
  it('anchors at noon UTC so any formatter timezone shows the same day', () => {
    expect(dayKeyToDate('2026-06-10').toISOString()).toBe('2026-06-10T12:00:00.000Z');
  });
});

describe('slugify', () => {
  it('lowercases, strips accents and joins words with underscores', () => {
    expect(slugify('Café Crème Run')).toBe('cafe_creme_run');
    expect(slugify('  10K -- Club  Record!! ')).toBe('10k_club_record');
  });

  it('gives an empty string for non-Latin input so callers can fall back', () => {
    expect(slugify('מקצה ראשון')).toBe('');
    expect(slugify('')).toBe('');
  });
});

describe('isRecentlyPublished', () => {
  afterEach(() => vi.useRealTimers());

  it('is true inside 48 hours and false after', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-10T12:00:00Z'));
    expect(isRecentlyPublished('2026-06-09T12:00:00Z')).toBe(true);
    expect(isRecentlyPublished('2026-06-08T12:00:01Z')).toBe(true);
    expect(isRecentlyPublished('2026-06-08T11:59:00Z')).toBe(false);
  });

  it('is false for a missing date', () => {
    expect(isRecentlyPublished(null)).toBe(false);
    expect(isRecentlyPublished(undefined)).toBe(false);
    expect(isRecentlyPublished('')).toBe(false);
  });
});
