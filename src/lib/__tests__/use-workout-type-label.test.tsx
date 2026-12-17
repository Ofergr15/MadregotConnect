// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../../messages/he.json';
import en from '../../../messages/en.json';
import { useWorkoutTypeLabel } from '@/lib/plans/use-workout-type-label';

const TYPES = ['easy', 'tempo', 'intervals', 'long_run', 'fartlek', 'progressive', 'rest'];

const label = (locale: 'he' | 'en') =>
  renderHook(() => useWorkoutTypeLabel(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
        {children}
      </NextIntlClientProvider>
    ),
  }).result.current;

describe('useWorkoutTypeLabel', () => {
  it('names all seven plan types in both locales, differently per locale', () => {
    const inHe = label('he');
    const inEn = label('en');
    for (const type of TYPES) {
      expect(inHe(type)).not.toBe('');
      expect(inHe(type)).not.toBe(`runType_${type}`);
      expect(inEn(type)).not.toBe('');
      expect(inEn(type)).not.toBe(`runType_${type}`);
      expect(inEn(type)).not.toMatch(/[\u05d0-\u05ea]/);
      expect(inHe(type)).not.toBe(inEn(type));
    }
  });

  it('falls back to the raw slug for a type it does not know', () => {
    expect(label('en')('hill_repeats')).toBe('hill_repeats');
  });

  it('returns an empty string for a missing type', () => {
    const fn = label('he');
    expect(fn(null)).toBe('');
    expect(fn(undefined)).toBe('');
    expect(fn('')).toBe('');
  });
});
