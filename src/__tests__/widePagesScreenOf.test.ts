import { describe, it, expect } from 'vitest';
import { isWidePath, WIDE_PREFIXES, NARROW_PREFIXES } from '@/lib/wide-pages';
import { screenOf } from '@/lib/screen-keys';

describe('isWidePath', () => {
  it('is false for empty input', () => {
    expect(isWidePath(null)).toBe(false);
    expect(isWidePath(undefined)).toBe(false);
    expect(isWidePath('')).toBe(false);
  });

  it('matches a wide prefix, its sub-paths, and ignores query, hash and trailing slash', () => {
    expect(isWidePath('/dashboard/athletes')).toBe(true);
    expect(isWidePath('/dashboard/athletes/')).toBe(true);
    expect(isWidePath('/dashboard/athletes/123')).toBe(true);
    expect(isWidePath('/dashboard/athletes?tab=x')).toBe(true);
    expect(isWidePath('/dashboard/athletes#top')).toBe(true);
  });

  it('does not match a sibling that merely shares the prefix text', () => {
    expect(isWidePath('/dashboard/athletes-old')).toBe(false);
    expect(isWidePath('/dashboard/groupsX')).toBe(false);
  });

  it('keeps narrow runner screens narrow', () => {
    expect(isWidePath('/dashboard/profile')).toBe(false);
    expect(isWidePath('/feed')).toBe(false);
    expect(isWidePath('/dashboard/week/2026-12-13')).toBe(false);
  });

  it('has no prefix in both lists', () => {
    for (const p of WIDE_PREFIXES) expect((NARROW_PREFIXES as readonly string[]).includes(p)).toBe(false);
  });
});

describe('screenOf', () => {
  it('folds uuid segments into :id', () => {
    expect(screenOf('/dashboard/teammate/123e4567-e89b-12d3-a456-426614174000')).toBe('/dashboard/teammate/:id');
  });

  it('drops the query and trailing slash, and keeps root as /', () => {
    expect(screenOf('/dashboard/week/?x=1')).toBe('/dashboard/week');
    expect(screenOf('/')).toBe('/');
    expect(screenOf('?a=1')).toBe('/');
  });

  it('leaves non-uuid segments alone', () => {
    expect(screenOf('/dashboard/athletes/42')).toBe('/dashboard/athletes/42');
  });
});
