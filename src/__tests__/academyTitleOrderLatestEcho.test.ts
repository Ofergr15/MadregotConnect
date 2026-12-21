import { describe, expect, it } from 'vitest';
import { nameHasKm, wordFirstTitle } from '@/lib/academy/title-order';
import { latestEcho } from '@/lib/academy/latest-echo';

describe('wordFirstTitle', () => {
  it('moves the one-word run type before the distance', () => {
    expect(wordFirstTitle('6 ק״מ קל')).toBe('קל 6 ק״מ');
    expect(wordFirstTitle('16 ק״מ ארוכה')).toBe('ארוכה 16 ק״מ');
    expect(wordFirstTitle('12.5 ק״מ טמפו')).toBe('טמפו 12.5 ק״מ');
  });

  it('trims surrounding whitespace before matching', () => {
    expect(wordFirstTitle('  6 ק״מ קל  ')).toBe('קל 6 ק״מ');
  });

  it('is idempotent', () => {
    const once = wordFirstTitle('16 ק״מ ארוכה');
    expect(wordFirstTitle(once)).toBe(once);
  });

  it('leaves reps, multi-word names and plain text untouched', () => {
    expect(wordFirstTitle('3 × 2 ק״מ טמפו')).toBe('3 × 2 ק״מ טמפו');
    expect(wordFirstTitle('6 ק״מ ריצה קלה')).toBe('6 ק״מ ריצה קלה');
    expect(wordFirstTitle('Easy run')).toBe('Easy run');
    expect(wordFirstTitle('')).toBe('');
  });
});

describe('nameHasKm', () => {
  it('finds the km in either word order', () => {
    expect(nameHasKm('ארוכה 16 ק״מ', '16')).toBe(true);
    expect(nameHasKm('16 ק״מ ארוכה', '16')).toBe(true);
    expect(nameHasKm('ארוכה 12.5 ק״מ', '12.5')).toBe(true);
  });

  it('does not match a number that is only the tail of a bigger one', () => {
    expect(nameHasKm('ארוכה 116 ק״מ', '16')).toBe(false);
    expect(nameHasKm('ארוכה 2.5 ק״מ', '5')).toBe(false);
  });

  it('treats the dot literally and needs the unit', () => {
    expect(nameHasKm('ארוכה 1x5 ק״מ', '1.5')).toBe(false);
    expect(nameHasKm('ארוכה 16', '16')).toBe(false);
  });
});

describe('latestEcho', () => {
  it('only the most recently begun save may apply its echo', () => {
    const e = latestEcho();
    const first = e.begin();
    const second = e.begin();
    expect(e.isLatest(first)).toBe(false);
    expect(e.isLatest(second)).toBe(true);
  });

  it('a lone save is latest, and a new save supersedes it', () => {
    const e = latestEcho();
    const t = e.begin();
    expect(e.isLatest(t)).toBe(true);
    e.begin();
    expect(e.isLatest(t)).toBe(false);
  });

  it('keeps independent counters per instance', () => {
    const a = latestEcho();
    const b = latestEcho();
    const ta = a.begin();
    b.begin();
    b.begin();
    expect(a.isLatest(ta)).toBe(true);
  });
});
