import { describe, it, expect } from 'vitest';
import { isSilent, SILENT_DAYS, type Person } from '@/lib/admin/people';
import { daysUntil } from '@/lib/admin/content';
import { parseMuteDuration, muteUntil } from '@/lib/group-chat/mutes';

const person = (lastRunDay: string | null): Person => ({ id: 'p1', name: 'Test Runner', role: 'runner', lastRunDay } as unknown as Person);

describe('isSilent', () => {
  it('is silent when the member has never run', () => {
    expect(isSilent(person(null), '2026-12-16')).toBe(true);
  });
  it('turns silent exactly at SILENT_DAYS days since the last run', () => {
    expect(SILENT_DAYS).toBe(7);
    expect(isSilent(person('2026-12-10'), '2026-12-16')).toBe(false); // 6 days
    expect(isSilent(person('2026-12-09'), '2026-12-16')).toBe(true); // 7 days
  });
  it('counts across a month boundary', () => {
    expect(isSilent(person('2026-11-28'), '2026-12-03')).toBe(false); // 5 days
  });
});

describe('daysUntil', () => {
  it('is 0 for the same day, positive for the future, negative for the past', () => {
    expect(daysUntil('2026-12-16', '2026-12-16')).toBe(0);
    expect(daysUntil('2026-12-20', '2026-12-16')).toBe(4);
    expect(daysUntil('2026-12-10', '2026-12-16')).toBe(-6);
  });
  it('is not thrown off by a DST change', () => {
    expect(daysUntil('2027-03-29', '2027-03-26')).toBe(3);
    expect(daysUntil('2027-01-01', '2026-12-31')).toBe(1);
  });
});

describe('parseMuteDuration', () => {
  it('accepts only the three known durations', () => {
    expect(parseMuteDuration('8h')).toBe('8h');
    expect(parseMuteDuration('1w')).toBe('1w');
    expect(parseMuteDuration('always')).toBe('always');
  });
  it('rejects anything else, including non-strings', () => {
    for (const v of ['', '2h', 'ALWAYS', null, undefined, 8, {}, ['8h']]) expect(parseMuteDuration(v)).toBeNull();
  });
  it('muteUntil: 8h and 1w end later, always never ends', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    expect(muteUntil('8h', now)).toBe('2026-12-16T18:00:00.000Z');
    expect(muteUntil('1w', now)).toBe('2026-12-23T10:00:00.000Z');
    expect(muteUntil('always', now)).toBeNull();
  });
});
