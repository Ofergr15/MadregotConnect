import { describe, it, expect } from 'vitest';
import { AWAY_MS, START_WINDOW_MS, canApplyUpdate, type UpdateMoment } from '@/lib/update-timing';

// The basic stories live in updateTiming.test.ts. This file pins the exact edges of
// the two safe moments and what happens when the conditions combine.

/** Mid-session: open for a minute, in use, on screen, never left. No update here. */
const IN_USE: UpdateMoment = { sinceLoadMs: 60_000, interacted: true, visible: true, awayMs: 0 };
const at = (m: Partial<UpdateMoment>) => canApplyUpdate({ ...IN_USE, ...m });

describe('the update windows', () => {
  it('a start is 8 seconds and an absence is 10 minutes', () => {
    expect(START_WINDOW_MS).toBe(8_000);
    expect(AWAY_MS).toBe(600_000);
  });
});

describe('canApplyUpdate: START', () => {
  it.each([
    ['the instant of load', 0, true],
    ['just inside the window', START_WINDOW_MS - 1, true],
    ['exactly at the window', START_WINDOW_MS, true],
    ['just past the window', START_WINDOW_MS + 1, false],
  ])('untouched, %s', (_name, sinceLoadMs, expected) => {
    expect(at({ sinceLoadMs, interacted: false })).toBe(expected);
  });

  it('one tap ends the start, even at the instant of load', () => {
    expect(at({ sinceLoadMs: 0, interacted: true })).toBe(false);
  });

  it('a short absence does not cancel a start nobody has touched', () => {
    expect(at({ sinceLoadMs: 5_000, interacted: false, awayMs: 2_000 })).toBe(true);
  });
});

describe('canApplyUpdate: RETURN', () => {
  it.each([
    ['never left', 0, false],
    ['just short of long enough', AWAY_MS - 1, false],
    ['exactly long enough', AWAY_MS, true],
    ['overnight', 8 * 60 * 60_000, true],
  ])('%s', (_name, awayMs, expected) => {
    expect(at({ awayMs })).toBe(expected);
  });

  it('a long absence applies whether or not the page was touched before it', () => {
    const sinceLoadMs = AWAY_MS + 60_000;
    expect(at({ sinceLoadMs, awayMs: AWAY_MS, interacted: true })).toBe(true);
    expect(at({ sinceLoadMs, awayMs: AWAY_MS, interacted: false })).toBe(true);
  });

  it('a quick switch away does not apply on an idle page past its start', () => {
    expect(at({ interacted: false, awayMs: 30_000 })).toBe(false);
  });
});

describe('canApplyUpdate: hidden', () => {
  it('a hidden page waits, even when both safe moments hold', () => {
    const both = { sinceLoadMs: 0, interacted: false, awayMs: AWAY_MS };
    expect(at({ ...both, visible: false })).toBe(false);
    expect(at({ ...both, visible: true })).toBe(true);
  });

  it('a long absence applies only once the page is back on screen', () => {
    expect(at({ awayMs: AWAY_MS, visible: false })).toBe(false);
    expect(at({ awayMs: AWAY_MS, visible: true })).toBe(true);
  });
});
