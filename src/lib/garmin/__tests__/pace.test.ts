import { describe, expect, it } from 'vitest';
import {
  formatPace,
  formatPaceRange,
  getDefaultPaceProfile,
  getPaceForZone,
  groupPaceTokens,
  joinGroupPaces,
  paceToMetersPerSecond,
  hasTooManySeconds,
  parsePaceString,
  stepPaceTokens,
} from '@/lib/garmin/pace';
import { formatPace as coreFormatPace } from '@/lib/pace/format';

// Edge cases for the garmin pace helpers that the existing suites
// (groupPaces, converter, watchPaces, pace/format) don't reach: sub-minute
// paces, the 59.5 s carry, bracket notation with gaps, and the loose parser.

describe('paceToMetersPerSecond', () => {
  it.each([
    [200, 5],
    [250, 4],
    [1000, 1],
    [400, 2.5],
  ])('%s s/km → %s m/s', (sec, mps) => expect(paceToMetersPerSecond(sec)).toBe(mps));

  it('a sub-minute pace is faster than 16 m/s', () => {
    expect(paceToMetersPerSecond(59.5)).toBeCloseTo(16.807, 3);
  });

  it('round-trips back to seconds per km', () => {
    for (const sec of [180, 237, 299.5, 330]) {
      expect(1000 / paceToMetersPerSecond(sec)).toBeCloseTo(sec, 10);
    }
  });

  it('zero is Infinity (callers must guard), never a throw', () => {
    expect(paceToMetersPerSecond(0)).toBe(Infinity);
  });
});

describe('parsePaceString', () => {
  it.each([
    ['4:05', 245],
    ['3:30', 210],
    ['0:45', 45],
    ['0:59', 59],
    ['10:00', 600],
    [' 4:05', 245],
  ])('%j → %s', (text, sec) => expect(parsePaceString(text)).toBe(sec));

  it('treats a bare number as seconds', () => {
    expect(parsePaceString('245')).toBe(245);
    expect(parsePaceString('59')).toBe(59);
  });

  it('a single-digit seconds field still reads as seconds ("4:5" = 4:05)', () => {
    expect(parsePaceString('4:5')).toBe(245);
  });

  it('round-trips formatPace output, including sub-minute and carried paces', () => {
    for (const sec of [30, 59, 60, 61, 245, 599, 600]) {
      expect(parsePaceString(formatPace(sec))).toBe(sec);
    }
    // 59.5 s rounds up to "1:00", so it comes back as a whole 60.
    expect(parsePaceString(formatPace(59.5))).toBe(60);
  });

  it('returns NaN for blank or non-numeric input (ZoneRows disables Save on NaN)', () => {
    expect(parsePaceString('')).toBeNaN();
    expect(parsePaceString('abc')).toBeNaN();
    expect(parsePaceString('4:')).toBeNaN();
    expect(parsePaceString(':30')).toBeNaN();
  });

  it('three-part input is not h:mm:ss: it falls to parseInt and keeps only the first number', () => {
    expect(parsePaceString('1:02:03')).toBe(1);
  });

  it('rejects a seconds field of 60 or more, and says that is why', () => {
    for (const text of ['4:75', '4:60', '0:99', '4:100']) {
      expect(parsePaceString(text)).toBeNaN();
      expect(hasTooManySeconds(text)).toBe(true);
    }
    for (const text of ['4:59', '4:05', '4:5', '4:', '', 'abc', ':75', '245', '1:02:03']) expect(hasTooManySeconds(text)).toBe(false);
  });
});

describe('formatPace (re-export)', () => {
  it('is the same function as @/lib/pace/format', () => {
    expect(formatPace).toBe(coreFormatPace);
  });

  it.each([
    [0, '0:00'],
    [1, '0:01'],
    [45, '0:45'],
    [59, '0:59'],
    [59.4, '0:59'],
    [59.5, '1:00'],
    [119.5, '2:00'],
  ])('sub-minute / carry: %s → %s', (sec, out) => expect(formatPace(sec)).toBe(out));
});

describe('formatPaceRange: sub-minute and rounding', () => {
  it('formats sub-minute paces with a 0: prefix', () => {
    expect(formatPaceRange(45)).toBe('0:45');
    expect(formatPaceRange(45, 55)).toBe('0:45–0:55');
  });

  it('carries 59.5 s to 1:00 on both ends', () => {
    expect(formatPaceRange(59.5)).toBe('1:00');
    expect(formatPaceRange(50, 59.5)).toBe('0:50–1:00');
    expect(formatPaceRange(59.5, 70)).toBe('1:00–1:10');
  });

  it('a zero or missing max means a single pace', () => {
    expect(formatPaceRange(245, 0)).toBe('4:05');
    expect(formatPaceRange(245, null)).toBe('4:05');
    expect(formatPaceRange(245, undefined)).toBe('4:05');
  });

  it('no min means no pace even when a max is given', () => {
    expect(formatPaceRange(undefined, 300)).toBe('');
    expect(formatPaceRange(null, 300)).toBe('');
    expect(formatPaceRange(0, 300)).toBe('');
  });

  it('NaN min is no pace', () => {
    expect(formatPaceRange(NaN)).toBe('');
  });

  // Bug: min !== max is compared on raw seconds, before rounding, so a range
  // whose two ends round to the same second prints as "1:00–1:00" instead of
  // the single "1:00" the doc comment promises.
  it.fails('collapses a range whose ends round to the same display', () => {
    expect(formatPaceRange(59.5, 60)).toBe('1:00');
  });
});

describe('groupPaceTokens: gaps and rounding', () => {
  it('all missing → three empty tokens', () => {
    expect(groupPaceTokens()).toEqual(['', '', '']);
    expect(groupPaceTokens(null, undefined, null)).toEqual(['', '', '']);
  });

  it('keeps the group slot of a missing middle group', () => {
    expect(groupPaceTokens({ min: 230, max: 230 }, null, { min: 250, max: 260 }))
      .toEqual(['3:50', '', '4:10–4:20']);
  });

  it('a group with min 0 is empty', () => {
    expect(groupPaceTokens({ min: 0, max: 0 }, { min: 240, max: 240 })).toEqual(['', '4:00', '']);
  });

  it('sub-minute and 59.5 s paces per group', () => {
    expect(groupPaceTokens({ min: 45, max: 45 }, { min: 59.5, max: 59.5 }, { min: 50, max: 59.5 }))
      .toEqual(['0:45', '1:00', '0:50–1:00']);
  });
});

describe('joinGroupPaces: bracket notation', () => {
  it('empty tokens → empty string', () => {
    expect(joinGroupPaces(['', '', ''])).toBe('');
  });

  it('group 2 alone keeps its single brackets', () => {
    expect(joinGroupPaces(['', '4:00', ''])).toBe('(4:00)');
  });

  it('group 3 alone keeps its double brackets', () => {
    expect(joinGroupPaces(['', '', '4:10'])).toBe('((4:10))');
  });

  it('groups 1 and 3 without 2', () => {
    expect(joinGroupPaces(['3:50', '', '4:10'])).toBe('3:50 ((4:10))');
  });

  it('groups 2 and 3 without 1', () => {
    expect(joinGroupPaces(['', '4:00', '4:10'])).toBe('(4:00) ((4:10))');
  });

  it('only writes once when all three match; two matching are still written out', () => {
    expect(joinGroupPaces(['5:00', '5:00', '5:00'])).toBe('5:00');
    expect(joinGroupPaces(['5:00', '5:00', '5:10'])).toBe('5:00 (5:00) ((5:10))');
    expect(joinGroupPaces(['5:00', '5:00', ''])).toBe('5:00 (5:00)');
  });

  it('a shared sub-minute pace collapses too', () => {
    const tokens = groupPaceTokens({ min: 59.5, max: 59.5 }, { min: 60, max: 60 }, { min: 60, max: 60 });
    expect(tokens).toEqual(['1:00', '1:00', '1:00']);
    expect(joinGroupPaces(tokens)).toBe('1:00');
  });
});

describe('stepPaceTokens: edge cases', () => {
  it('a null max is a single pace', () => {
    expect(stepPaceTokens({ targetType: 'pace', targetPaceMinPerKm: 245, targetPaceMaxPerKm: null }))
      .toEqual(['4:05', '', '']);
  });

  it('no ❶ pace hides ❷ and ❸ too', () => {
    expect(stepPaceTokens({
      targetType: 'pace',
      targetPaceMinPerKm: null,
      group2Pace: { min: 240, max: 240 },
      group3Pace: { min: 250, max: 250 },
    })).toEqual(['', '', '']);
  });

  it('no_target hides group paces as well', () => {
    expect(stepPaceTokens({
      targetType: 'no_target',
      targetPaceMinPerKm: 230,
      group2Pace: { min: 240, max: 240 },
    })).toEqual(['', '', '']);
  });

  it('works without a targetType', () => {
    expect(stepPaceTokens({ targetPaceMinPerKm: 59.5, group3Pace: { min: 45, max: 55 } }))
      .toEqual(['1:00', '', '0:45–0:55']);
  });
});

describe('getDefaultPaceProfile', () => {
  it('has the six zones with min ≤ max', () => {
    const p = getDefaultPaceProfile();
    expect(Object.keys(p).sort()).toEqual(
      ['easy', 'interval', 'marathon_pace', 'sprint', 'tempo', 'threshold'],
    );
    for (const range of Object.values(p)) expect(range.min).toBeLessThanOrEqual(range.max);
  });

  it('matches the documented m:ss values', () => {
    const p = getDefaultPaceProfile();
    expect(formatPaceRange(p.easy.min, p.easy.max)).toBe('5:30–6:30');
    expect(formatPaceRange(p.sprint.min, p.sprint.max)).toBe('3:20–3:50');
    expect(formatPaceRange(p.marathon_pace.min, p.marathon_pace.max)).toBe('4:50–5:10');
  });

  it('returns a fresh object each call', () => {
    const a = getDefaultPaceProfile();
    a.easy.min = 1;
    expect(getDefaultPaceProfile().easy.min).toBe(330);
  });
});

describe('getPaceForZone: malformed tables', () => {
  it('undefined and non-object profiles are null', () => {
    expect(getPaceForZone('easy', undefined)).toBeNull();
    expect(getPaceForZone('easy', 'x' as never)).toBeNull();
  });

  it('a zone with non-number bounds falls back to easy', () => {
    const profile = { easy: { min: 330, max: 390 }, tempo: { min: '4:40', max: '5:00' } };
    expect(getPaceForZone('tempo', profile as never)).toEqual({ min: 330, max: 390 });
  });

  it('a zone with non-number bounds and no easy is null', () => {
    expect(getPaceForZone('tempo', { tempo: { min: '4:40', max: 300 } } as never)).toBeNull();
  });

  it('returns the stored range itself', () => {
    const profile = getDefaultPaceProfile();
    expect(getPaceForZone('sprint', profile)).toBe(profile.sprint);
  });
});
