import { describe, expect, it } from 'vitest';
import { kindFromName, readKind, readTags, writeTags, tagColor, SUGGESTED_TAGS } from '@/lib/photos/folder-kind';

describe('photo folder kind', () => {
  it('infers the kind from the folder name', () => {
    expect(kindFromName('אימון איכות שלישי')).toBe('quality');
    expect(kindFromName('ארוכה בשרון')).toBe('long');
    expect(kindFromName('מרוץ תל אביב')).toBe('race');
    expect(kindFromName('Berlin Marathon')).toBe('race');
    expect(kindFromName('מפגש חברים')).toBe('event');
  });

  it('prefers a valid stored kind, ignores an invalid one', () => {
    expect(readKind('long', 'מרוץ')).toBe('long');
    expect(readKind('bogus', 'מרוץ')).toBe('race');
    expect(readKind(undefined, 'x')).toBe('event');
    expect(readKind(5, 'ארוכה')).toBe('long');
  });
});

describe('photo folder tags', () => {
  it('reads tags, trimming, dropping blanks and capping at 8', () => {
    expect(readTags(' a | |b ')).toEqual(['a', 'b']);
    expect(readTags(null)).toEqual([]);
    expect(readTags('1|2|3|4|5|6|7|8|9|10')).toHaveLength(8);
  });

  it('writes de-duplicated tags without the separator inside a tag', () => {
    expect(writeTags(['a', 'a', ' b|c '])).toBe('a|b c');
    expect(writeTags([])).toBe('');
  });

  it('stops before the stored value exceeds 120 bytes', () => {
    const out = writeTags(['א'.repeat(29), 'ב'.repeat(29), 'ג'.repeat(29)]);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(120);
    expect(out.split('|')).toHaveLength(2);
  });

  it('colours suggested tags fixed and others deterministically', () => {
    expect(tagColor(SUGGESTED_TAGS[0])).toBe('#2563eb');
    expect(tagColor('custom')).toBe(tagColor('custom'));
    expect(tagColor('custom')).toMatch(/^#[0-9a-f]{6}$/);
  });
});
