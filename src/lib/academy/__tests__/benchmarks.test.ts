// Edge cases for the academy benchmark helpers (benchmark.ts + benchmark-zones.ts): empty
// data, a single athlete, and a week with no plan to re-pace. The happy paths live in
// src/__tests__/benchmark.test.ts; this file covers the edges around them.
import { describe, expect, it } from 'vitest';
import { formatTime, parseTime } from '../benchmark';
import { pacePerKmFrom2000, proposedZones, repaceOffset, ZONE_OFFSETS } from '../benchmark-zones';
import { MAX_PACE_SEC_PER_KM, MIN_PACE_SEC_PER_KM, repaceWeek } from '../repace';
import type { ParsedWorkout } from '@/lib/ai/types';

const day = (dayOfWeek: number, steps: ParsedWorkout['steps'] = []): ParsedWorkout =>
  ({ dayOfWeek, name: `d${dayOfWeek}`, steps } as ParsedWorkout);

describe('empty data', () => {
  it('parseTime: empty and separator-only strings are not a time', () => {
    for (const s of ['', ' ', '\t\n', ':', '::', '1:', ':30', '.', ',', '5.', '.5']) {
      expect(parseTime(s)).toBeNull();
    }
  });
  it('parseTime: more than three parts is not a time', () => {
    expect(parseTime('1:02:03:04')).toBeNull();
  });
  it('parseTime: a zero time parses to 0, not null', () => {
    expect(parseTime('0')).toBe(0);
    expect(parseTime('0:00')).toBe(0);
    expect(parseTime('0:00:00')).toBe(0);
  });
  it('formatTime: zero is 0:00 and the sub-centisecond rounds away', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(0.004)).toBe('0:00');
    expect(formatTime(0.005)).toBe('0:00.01');
  });
  it('a zero or missing result proposes no zones', () => {
    expect(proposedZones(0)).toBeNull();
    expect(proposedZones(parseTime('0:00')!)).toBeNull();
    expect(proposedZones(Number(undefined))).toBeNull();
  });
  it('no previous result gives no offset, whatever the new one is', () => {
    expect(repaceOffset(null, 0)).toBeNull();
    expect(repaceOffset(null, 460)).toBeNull();
    expect(repaceOffset(0, 460)).toBeNull();
  });

  // Fixed (O-31): formatTime used to guard NaN and negatives but not Infinity, so an overflowed
  // or divided-by-zero time printed "Infinity:NaN:NaN". Now any non-finite time is blank.
  it('formatTime: Infinity prints blank like NaN does', () => {
    expect(formatTime(Infinity)).toBe('');
    expect(formatTime(-Infinity)).toBe('');
    expect(formatTime(NaN)).toBe('');
    expect(formatTime(Number.MAX_VALUE * 10)).toBe('');
  });

  // Fixed (O-31): repaceOffset used to validate only the previous time, so a NaN new time
  // returned NaN.
  it('repaceOffset: an unusable new time gives no offset (null), not NaN', () => {
    expect(repaceOffset(460, NaN)).toBeNull();
    expect(repaceOffset(460, Infinity)).toBeNull();
    expect(repaceOffset(460, -Infinity)).toBeNull();
    expect(repaceOffset(460, 0)).toBeNull();
    expect(repaceOffset(460, -1)).toBeNull();
  });

  // Fixed (O-31): the previous-time guard was `<= 0` only, so an infinite previous time
  // returned -Infinity as the shift.
  it('repaceOffset: an infinite previous time gives no offset (null)', () => {
    expect(repaceOffset(Infinity, 460)).toBeNull();
    expect(repaceOffset(-Infinity, 460)).toBeNull();
    expect(repaceOffset(NaN, 460)).toBeNull();
  });

  it('repaceOffset: finite times still give the usual shift', () => {
    expect(repaceOffset(460, 480)).toBe(10);
    expect(repaceOffset(480, 460)).toBe(-10);
  });

  it('repaceWeek: a non-finite shift leaves the week untouched (same array), never NaN paces', () => {
    const week = [day(1)];
    expect(repaceWeek(week, NaN)).toBe(week);
    expect(repaceWeek(week, Infinity)).toBe(week);
    expect(repaceWeek(week, -Infinity)).toBe(week);
  });
});

describe('a single athlete', () => {
  it('one 2000 m result runs the whole path: parse, zones, no offset yet', () => {
    const t = parseTime('7:40')!;
    expect(t).toBe(460);
    expect(pacePerKmFrom2000(t)).toBe(230);
    const zones = proposedZones(t)!;
    expect(zones.map(z => z.name)).toEqual(Object.keys(ZONE_OFFSETS));
    for (const z of zones) expect(z.fromSec).toBeLessThanOrEqual(z.toSec);
    expect(repaceOffset(null, t)).toBeNull();
  });
  it('zones keep the offsets order: rep is fastest, easy is slowest', () => {
    const zones = proposedZones(461)!;
    for (let i = 1; i < zones.length; i++) {
      expect(zones[i].fromSec).toBeGreaterThanOrEqual(zones[i - 1].fromSec);
    }
  });
  it('zones round a half-second base to whole seconds', () => {
    // 7:41 → 230.5 s/km
    expect(proposedZones(461)).toEqual([
      { name: 'rep', fromSec: 226, toSec: 236 },
      { name: 'interval', fromSec: 236, toSec: 246 },
      { name: 'tempo', fromSec: 276, toSec: 291 },
      { name: 'easy', fromSec: 331, toSec: 361 },
    ]);
  });
  it('plausibility bounds are inclusive at repace limits', () => {
    expect(proposedZones(MIN_PACE_SEC_PER_KM * 2)).not.toBeNull();
    expect(proposedZones(MIN_PACE_SEC_PER_KM * 2 - 1)).toBeNull();
    expect(proposedZones(MAX_PACE_SEC_PER_KM * 2)).not.toBeNull();
    expect(proposedZones(MAX_PACE_SEC_PER_KM * 2 + 1)).toBeNull();
  });
  it('a faster second result shifts the plan faster (negative), rounded', () => {
    // 7:58 → 7:41: 239 → 230.5 s/km
    expect(repaceOffset(parseTime('7:58'), parseTime('7:41')!)).toBe(-8);
    expect(repaceOffset(478, 461)).toBe(-8);
  });
  it('formatTime round-trips a single athlete\'s centisecond result', () => {
    expect(formatTime(parseTime('7:41.05')!)).toBe('7:41.05');
    expect(formatTime(parseTime('7:41,5')!)).toBe('7:41.5');
  });
});

describe('a week with no plan', () => {
  it('an empty week stays the same empty array for any offset', () => {
    const week: ParsedWorkout[] = [];
    expect(repaceWeek(week, -8)).toEqual([]);
    expect(repaceWeek(week, null)).toBe(week);
    expect(repaceWeek(week, 0)).toBe(week);
  });
  it('a first benchmark (no previous) leaves the week untouched, same identity', () => {
    const week = [day(0), day(3)];
    expect(repaceWeek(week, repaceOffset(null, 460))).toBe(week);
  });
  it('the same time again leaves the week untouched, same identity', () => {
    const week = [day(1)];
    expect(repaceWeek(week, repaceOffset(460, 460))).toBe(week);
  });
  it('days with no steps survive a real shift as days with no steps', () => {
    const week = [day(0), day(6)];
    const out = repaceWeek(week, repaceOffset(478, 461));
    expect(out).toHaveLength(2);
    expect(out.map(w => w.steps)).toEqual([[], []]);
    expect(out.map(w => w.dayOfWeek)).toEqual([0, 6]);
  });
});
