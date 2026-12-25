import { describe, it, expect } from 'vitest';
import { shortDay, filterChips, dryRunErrorKey, dryRunBody } from '@/lib/admin/not-run-view';
import type { NotRunResult } from '@/lib/admin/not-run';

describe('not-run view', () => {
  it('shortDay drops leading zeros and keeps null', () => {
    expect(shortDay('2026-11-03')).toBe('3.11');
    expect(shortDay('2026-12-23')).toBe('23.12');
    expect(shortDay(null)).toBeNull();
    expect(shortDay('')).toBeNull();
  });

  it('filterChips starts with "all" and then one chip per pack, no pack as "none"', () => {
    expect(filterChips(undefined)).toEqual([{ value: 'all', name: null, all: true, count: 0 }]);
    const list = {
      total: { members: 10, notRun: 4 },
      groups: [
        { groupId: 'g1', name: 'Pack A', notRun: 3, people: [] },
        { groupId: null, name: null, notRun: 1, people: [] },
      ],
    } as unknown as NotRunResult;
    expect(filterChips(list)).toEqual([
      { value: 'all', name: null, all: true, count: 4 },
      { value: 'g1', name: 'Pack A', all: false, count: 3 },
      { value: 'none', name: null, all: false, count: 1 },
    ]);
  });

  it('dryRunErrorKey maps the refusal statuses', () => {
    expect(dryRunErrorKey(409)).toBe('migration');
    expect(dryRunErrorKey(429)).toBe('limit');
    expect(dryRunErrorKey(401)).toBe('staffOnly');
    expect(dryRunErrorKey(403)).toBe('staffOnly');
    expect(dryRunErrorKey(400)).toBe('invalid');
    expect(dryRunErrorKey(500)).toBe('failed');
  });

  it('dryRunBody is always a dry run and treats "all" as no group', () => {
    expect(dryRunBody('hi', 'all')).toEqual({ text: 'hi', dryRun: true });
    expect(dryRunBody('hi', 'g1')).toEqual({ text: 'hi', group: 'g1', dryRun: true });
  });
});
