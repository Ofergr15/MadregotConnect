import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { basisLine, zoneLabel } from '@/components/academy/ZoneRows';

type T = Parameters<typeof zoneLabel>[0];

function tFor(locale: 'he' | 'en'): T {
  return createTranslator({ locale, messages: locale === 'he' ? he : en, namespace: 'zoneRows' }) as unknown as T;
}

function sortedKeys(o: object): void {
  const keys = Object.keys(o);
  expect(keys).toEqual([...keys].sort());
  for (const v of Object.values(o)) if (v && typeof v === 'object') sortedKeys(v);
}

describe('ZoneRows copy', () => {
  it('has the same keys in both locales, in alphabetical order', () => {
    expect(JSON.stringify(Object.keys(en.zoneRows))).toBe(JSON.stringify(Object.keys(he.zoneRows)));
    expect(Object.keys(en.zoneRows.basis)).toEqual(Object.keys(he.zoneRows.basis));
    expect(Object.keys(en.zoneRows.zone)).toEqual(Object.keys(he.zoneRows.zone));
    sortedKeys(he.zoneRows);
  });

  it('keeps the Hebrew it had before', () => {
    const t = tFor('he');
    expect(zoneLabel(t, 'easy')).toBe('קל');
    expect(zoneLabel(t, 'marathon_pace')).toBe('קצב מרתון');
    expect(zoneLabel(t, 'threshold')).toBe('סף');
    expect(zoneLabel(t, 'interval')).toBe('אינטרוולים');
    expect(zoneLabel(t, 'unknown_zone')).toBe('unknown_zone');
    expect(basisLine(t, 'test')).toBe('מוצע לפי הטסט');
    expect(basisLine(t, 'coach')).toBe('מוצע לפי בסיס הקצב');
    expect(basisLine(t, 'band')).toBe('מוצע לפי הדבוקה');
    expect(basisLine(t, null)).toBe('');
    expect(t('editZone', { zone: 'קל' })).toBe('עריכת קל');
    expect(t('editedMany', { count: 3 })).toBe('3 אזורים נקבעו ביד');
    expect(t('saveFailed')).toBe('לא נשמר — נסו שוב');
  });

  it('reads in English', () => {
    const t = tFor('en');
    expect(zoneLabel(t, 'tempo')).toBe('Tempo');
    expect(basisLine(t, 'band')).toBe('Suggested from the pack');
    expect(t('title')).toBe('Paces');
  });
});
