import { describe, it, expect } from 'vitest';
import { groupTag, GROUP_DISPLAY, GROUP_TINT } from '@/lib/academy/intake-display';

describe('intake-display groupTag', () => {
  it('formats a known stored option', () => {
    expect(groupTag('דבוקה 7 הכנה לחצי מרתון')).toBe('דבוקה 7 · חצי מרתון');
    expect(groupTag('  דבוקה 9 אימון למתחילים מ-0 ')).toBe('דבוקה 9 · מתחילים');
  });
  it('returns an unknown answer as stored (trimmed)', () => {
    expect(groupTag(' משהו אחר ')).toBe('משהו אחר');
  });
  it('returns empty for blank or non-string input', () => {
    expect(groupTag('')).toBe('');
    expect(groupTag('   ')).toBe('');
    expect(groupTag(null)).toBe('');
    expect(groupTag(42)).toBe('');
  });
  it('has a tint for every displayed pack', () => {
    for (const d of Object.values(GROUP_DISPLAY)) expect(GROUP_TINT[d.n]).toHaveLength(3);
  });
});
