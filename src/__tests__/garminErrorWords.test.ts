import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { garminErrorKey } from '@/lib/garmin/error-words';
import he from '../../messages/he.json';
import en from '../../messages/en.json';

const server = readFileSync('src/lib/garmin/auth-mfa.ts', 'utf8');
const said = [...server.matchAll(/(?:error: |_ERROR = )'([^']+)'/g)].map((m) => m[1]);

describe('garminErrorKey', () => {
  it('knows every sentence the sign-in can answer with, but "it failed, try again"', () => {
    expect(said.length).toBeGreaterThan(8);
    const general = said.filter((s) => garminErrorKey(401, { error: s }) === 'garminFailed');
    expect([...new Set(general)].every((s) => s.endsWith('נכשלה. נסו שוב.') || s.endsWith('נכשל. נסו שוב.'))).toBe(true);
  });
  it('a rate limit is not a wrong password, and unexpected text is never shown', () => {
    expect(garminErrorKey(429, {})).toBe('garminRateLimited');
    expect(garminErrorKey(500, { error: 'Failed to save connection' })).toBe('garminFailed');
    expect(garminErrorKey(502, null)).toBe('garminFailed');
  });
  it('has words in both languages', () => {
    for (const s of [...said, 'Failed to save connection']) {
      const key = garminErrorKey(401, { error: s });
      expect((he.profile as Record<string, unknown>)[key]).toBeTruthy();
      expect((en.profile as Record<string, unknown>)[key]).toBeTruthy();
    }
  });
});
