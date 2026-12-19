import { describe, expect, it } from 'vitest';
import { connectPromptVariant, type ConnectPromptVariant } from '@/lib/connect-prompt';

/**
 * Edge cases for `connectPromptVariant` (src/lib/connect-prompt.ts). The core
 * behaviour is pinned in connectPrompt.test.ts; this file covers the shapes the
 * athlete record actually arrives in from the API: `null` for "not read", missing
 * keys, and the full truth table, so the one rule — a Garmin is never nudged —
 * holds whatever the other field says.
 */
type Flag = boolean | null | undefined;
const FLAGS: Flag[] = [true, false, null, undefined];

describe('connectPromptVariant — full truth table', () => {
  for (const hasGarmin of FLAGS) {
    for (const hasStrava of FLAGS) {
      const expected: ConnectPromptVariant = hasGarmin ? 'none' : hasStrava ? 'garmin' : 'any';
      it(`hasGarmin=${String(hasGarmin)}, hasStrava=${String(hasStrava)} → ${expected}`, () => {
        expect(connectPromptVariant({ hasGarmin, hasStrava })).toBe(expected);
      });
    }
  }
});

describe('connectPromptVariant — edge cases', () => {
  it('treats null on both fields as no data source (asks for either)', () => {
    expect(connectPromptVariant({ hasGarmin: null, hasStrava: null })).toBe('any');
  });

  it('treats a missing Garmin key as not connected', () => {
    expect(connectPromptVariant({ hasStrava: true })).toBe('garmin');
  });

  it('never nudges a Garmin athlete even when Strava is unknown', () => {
    expect(connectPromptVariant({ hasGarmin: true })).toBe('none');
    expect(connectPromptVariant({ hasGarmin: true, hasStrava: null })).toBe('none');
  });

  it('ignores unrelated fields on the athlete record', () => {
    const athlete = {
      id: 'athlete-synthetic-1',
      name: 'Test Runner',
      hasGarmin: false,
      hasStrava: true,
    };
    expect(connectPromptVariant(athlete)).toBe('garmin');
  });

  it('does not mutate its input', () => {
    const athlete = Object.freeze({ hasGarmin: false, hasStrava: false });
    expect(connectPromptVariant(athlete)).toBe('any');
    expect(athlete).toEqual({ hasGarmin: false, hasStrava: false });
  });

  it('is deterministic across repeated calls', () => {
    const athlete = { hasGarmin: false, hasStrava: true };
    const results = new Set(Array.from({ length: 5 }, () => connectPromptVariant(athlete)));
    expect([...results]).toEqual(['garmin']);
  });

  it('only ever returns one of the three declared variants', () => {
    const allowed: ConnectPromptVariant[] = ['none', 'any', 'garmin'];
    for (const hasGarmin of FLAGS) {
      for (const hasStrava of FLAGS) {
        expect(allowed).toContain(connectPromptVariant({ hasGarmin, hasStrava }));
      }
    }
  });
});
