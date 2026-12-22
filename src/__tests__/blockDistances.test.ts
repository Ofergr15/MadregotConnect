import { describe, expect, it } from 'vitest';
import { blockDistances } from '@/lib/activities/block-distances';

describe('blockDistances', () => {
  it('splits a block title into its distances', () => {
    expect(blockDistances('14 + 7 + 7 ק״מ')).toEqual(['14', '7', '7']);
    expect(blockDistances('2.5 + 10 ק״מ')).toEqual(['2.5', '10']);
  });

  it('returns null for titles that are not a sum of blocks', () => {
    expect(blockDistances('20 ק״מ')).toBeNull();
    expect(blockDistances('8 × 400 מ׳')).toBeNull();
    expect(blockDistances('14 + 7 + 7')).toBeNull();
    expect(blockDistances('')).toBeNull();
  });
});
