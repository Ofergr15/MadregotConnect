import { describe, it, expect } from 'vitest';
import { hintActivityAthlete, takeActivityAthlete, runRecordsKey } from '@/lib/activity/open-hint';

describe('open-hint', () => {
  it('hands the athlete over once, then forgets it', () => {
    hintActivityAthlete('run-1', 'ath-1');
    expect(takeActivityAthlete('run-1')).toBe('ath-1');
    expect(takeActivityAthlete('run-1')).toBeNull();
  });
  it('ignores a hint with a missing id', () => {
    hintActivityAthlete('run-2', null);
    hintActivityAthlete('run-2', undefined);
    hintActivityAthlete('', 'ath-1');
    expect(takeActivityAthlete('run-2')).toBeNull();
    expect(takeActivityAthlete('')).toBeNull();
  });
  it('a later hint for the same run wins', () => {
    hintActivityAthlete('run-3', 'a');
    hintActivityAthlete('run-3', 'b');
    expect(takeActivityAthlete('run-3')).toBe('b');
  });
  it('builds the records key', () => {
    expect(runRecordsKey('ath-1', 'run-1')).toBe('/api/athletes/ath-1/records/run/run-1');
  });
});
