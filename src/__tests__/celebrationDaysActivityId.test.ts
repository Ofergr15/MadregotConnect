import { describe, expect, it } from 'vitest';
import { DAY_CHOICES, readBirthdayDays, untilAfter } from '@/lib/feed/celebration-days';
import { UUID_RE, activityCacheControl } from '@/lib/activities/activity-id';

describe('celebration days', () => {
  it('keeps an allowed choice and falls back to one day otherwise', () => {
    for (const n of DAY_CHOICES) expect(readBirthdayDays(String(n))).toBe(n);
    for (const bad of [null, undefined, '', 'x', '0', '4', '-1', '2.5']) expect(readBirthdayDays(bad)).toBe(1);
  });

  it('untilAfter is inclusive: one day is the day itself', () => {
    expect(untilAfter('2026-12-17', 1)).toBe('2026-12-17');
    expect(untilAfter('2026-12-17', 3)).toBe('2026-12-19');
    expect(untilAfter('2026-12-30', 7)).toBe('2027-01-05');
  });

  it('never goes before the day itself for zero, negative or fractional input', () => {
    expect(untilAfter('2026-12-17', 0)).toBe('2026-12-17');
    expect(untilAfter('2026-12-17', -4)).toBe('2026-12-17');
    expect(untilAfter('2026-12-17', 2.4)).toBe('2026-12-18');
  });
});

describe('activity id', () => {
  it('accepts a canonical uuid only', () => {
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(UUID_RE.test('123E4567-E89B-12D3-A456-426614174000')).toBe(true);
    expect(UUID_RE.test('-'.repeat(36))).toBe(false);
    expect(UUID_RE.test('123e4567e89b12d3a456426614174000')).toBe(false);
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-42661417400g')).toBe(false);
    expect(UUID_RE.test('123e4567-e89b-12d3-a456-426614174000\n')).toBe(false);
  });

  it('only the runner and staff may cache the run page', () => {
    expect(activityCacheControl(true)).toBe('private, max-age=300');
    expect(activityCacheControl(false)).toBe('private, max-age=0');
  });
});
