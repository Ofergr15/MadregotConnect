import { describe, expect, it } from 'vitest';
import { countsFromHidden, visibleCount } from '@/lib/feed/visible-count';

describe('visibleCount', () => {
  it('subtracts the hidden rows from the stored total', () => {
    expect(visibleCount(10, 3)).toBe(7);
  });

  it('treats a missing total or missing hidden count as zero', () => {
    expect(visibleCount(null, undefined)).toBe(0);
    expect(visibleCount(undefined, undefined)).toBe(0);
    expect(visibleCount(4, undefined)).toBe(4);
    expect(visibleCount(undefined, 2)).toBe(0);
  });

  it('never goes below zero when the trigger total lags the hidden rows', () => {
    expect(visibleCount(2, 9)).toBe(0);
  });
});

describe('countsFromHidden', () => {
  const row = { id: 'a', like_count: 5, comment_count: 3 };

  it('returns the stored counts when nothing is hidden', () => {
    expect(countsFromHidden(row)).toEqual({ likes: 5, comments: 3 });
  });

  it('subtracts likes and comments independently, per row id', () => {
    const likes = new Map([['a', 2], ['b', 99]]);
    const comments = new Map([['a', 1]]);
    expect(countsFromHidden(row, likes, comments)).toEqual({ likes: 3, comments: 2 });
  });

  it('ignores hidden counts that belong to another row', () => {
    expect(countsFromHidden(row, new Map([['b', 4]]), new Map([['c', 4]]))).toEqual({ likes: 5, comments: 3 });
  });

  it('copes with null counts on the row', () => {
    expect(countsFromHidden({ id: 'z', like_count: null, comment_count: null }, new Map([['z', 1]]))).toEqual({
      likes: 0,
      comments: 0,
    });
  });
});
