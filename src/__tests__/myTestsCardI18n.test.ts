import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { nextLabel } from '@/components/academy/MyTestsCard';
import type { TestInvitation } from '@/lib/academy/testInvite';

const now = new Date('2026-12-10T08:00:00Z');

function inv(over: Partial<TestInvitation>): TestInvitation {
  return { confirmedSlot: null, proposedSlots: [], ...over } as unknown as TestInvitation;
}

function tFor(locale: 'he' | 'en') {
  const t = createTranslator({ locale, messages: locale === 'he' ? he : en, namespace: 'myTestsCard' });
  return (key: string, values?: Record<string, string | number>) =>
    (t as unknown as (k: string, v?: Record<string, string | number>) => string)(key, values);
}

describe('MyTestsCard copy', () => {
  it('has the same keys in both locales, in alphabetical order', () => {
    const heKeys = Object.keys(he.myTestsCard);
    expect(Object.keys(en.myTestsCard)).toEqual(heKeys);
    expect(heKeys).toEqual([...heKeys].sort());
  });

  it('counts the days in Israel: at 00:30 on 1.1 a test of that morning is today', () => {
    const t = tFor('he'), night = new Date('2027-01-01T00:30:00+02:00');
    expect(nextLabel(inv({ confirmedSlot: '2027-01-01T05:00:00Z' }), night, t).big).toBe('היום');
    expect(nextLabel(inv({ confirmedSlot: '2027-01-02T07:00:00+02:00' }), night, t).big).toBe('מחר');
    expect(nextLabel(inv({ confirmedSlot: '2027-01-01T05:00:00Z' }), new Date('2026-12-31T23:30:00+02:00'), t).big).toBe('מחר');
  });

  it('keeps the Hebrew labels it had before', () => {
    const t = tFor('he');
    expect(nextLabel(inv({}), now, t)).toEqual({ big: 'בתיאום', small: 'עם המאמן' });
    expect(nextLabel(inv({ confirmedSlot: '2026-12-10T18:00' }), now, t)).toEqual({ big: 'היום', small: 'מאושר' });
    expect(nextLabel(inv({ proposedSlots: ['2026-12-11T18:00'] }), now, t)).toEqual({ big: 'מחר', small: 'מוצע' });
    expect(nextLabel(inv({ confirmedSlot: '2026-12-15T18:00' }), now, t)).toEqual({ big: 'בעוד 5 ימים', small: 'מאושר' });
    expect(nextLabel(inv({ confirmedSlot: '2027-01-02T18:00' }), now, t)).toEqual({ big: '2.1', small: 'מאושר' });
  });

  it('reads in English', () => {
    const t = tFor('en');
    expect(nextLabel(inv({}), now, t)).toEqual({ big: 'To be arranged', small: 'with the coach' });
    expect(nextLabel(inv({ proposedSlots: ['2026-12-15T18:00'] }), now, t)).toEqual({ big: 'In 5 days', small: 'Proposed' });
    expect(t('title')).toBe('My tests');
  });
});
