import { describe, expect, it } from 'vitest';
import { fmtDuration } from '@/lib/week-story/model';

/**
 * The week story's "h:mm" rounded the minutes, so 1h59m30s+ printed "1:60" (and 59m45s
 * "0:60"). It floors them now, the way the app's WeekStoryView.duration does in Int.
 */
describe('week story fmtDuration', () => {
  it('never prints ":60"', () => {
    expect(fmtDuration(7185)).toBe('1:59'); // 1:59:45
    expect(fmtDuration(3599)).toBe('0:59');
    expect(fmtDuration(3570)).toBe('0:59');
    for (let s = 0; s < 4 * 3600; s += 7) expect(fmtDuration(s)).not.toMatch(/:60$/);
  });

  it('matches the app (integer division) to the minute', () => {
    const app = (s: number) => `${Math.trunc(s / 3600)}:${String(Math.trunc((s % 3600) / 60)).padStart(2, '0')}`;
    for (const s of [0, 59, 60, 3599, 3600, 3659, 5400, 7199, 36000, 12345]) expect(fmtDuration(s)).toBe(app(s));
  });

  it('takes fractional seconds as their whole part', () => {
    expect(fmtDuration(3599.9)).toBe('0:59');
    expect(fmtDuration(5400.4)).toBe('1:30');
  });
});
