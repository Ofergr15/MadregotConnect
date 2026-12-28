import { describe, it, expect } from 'vitest';
import { parseTime, formatTime } from '../lib/academy/benchmark';
import { proposedZones, repaceOffset } from '../lib/academy/benchmark-zones';
import { benchmarkBests } from '../lib/records/server';

describe('parseTime', () => {
  it('parses M:SS.ss', () => {
    expect(parseTime('5:46.96')).toBeCloseTo(346.96);
  });
  it('parses M:SS.s', () => {
    expect(parseTime('5:49.0')).toBeCloseTo(349.0);
  });
  it('parses M:SS with no decimals', () => {
    expect(parseTime('5:54')).toBe(354);
    expect(parseTime('6:03')).toBe(363);
  });
  it('parses bare seconds', () => {
    expect(parseTime('346.96')).toBeCloseTo(346.96);
  });
  it('parses H:MM:SS', () => {
    expect(parseTime('1:02:30')).toBe(3750);
  });
  it('trims whitespace', () => {
    expect(parseTime('  6:10.03 ')).toBeCloseTo(370.03);
  });
  it('returns null for junk', () => {
    expect(parseTime('')).toBeNull();
    expect(parseTime('abc')).toBeNull();
    expect(parseTime('5:xx')).toBeNull();
  });
});

describe('formatTime', () => {
  it('formats with two fractional digits', () => {
    expect(formatTime(346.96)).toBe('5:46.96');
  });
  it('trims trailing zero in fraction', () => {
    expect(formatTime(349.0)).toBe('5:49');
    expect(formatTime(349.1)).toBe('5:49.1');
    expect(formatTime(349.10)).toBe('5:49.1');
  });
  it('pads seconds', () => {
    expect(formatTime(363)).toBe('6:03');
    expect(formatTime(354)).toBe('5:54');
  });
  it('formats hours', () => {
    expect(formatTime(3750)).toBe('1:02:30');
  });
  it('round-trips parse→format for the sheet values', () => {
    for (const t of ['5:46.96', '5:49', '5:54', '6:03', '6:10.03', '7:13.8']) {
      expect(formatTime(parseTime(t)!)).toBe(t);
    }
  });
  it('handles invalid input', () => {
    expect(formatTime(NaN)).toBe('');
    expect(formatTime(-5)).toBe('');
  });
});

describe('round-7 bug hunt (task 205)', () => {
  it('formatTime carries a rounded fraction into the seconds', () => {
    expect(formatTime(59.996)).toBe('1:00');
    expect(formatTime(359.999)).toBe('6:00');
    expect(formatTime(3599.996)).toBe('1:00:00');
    expect(formatTime(346.964)).toBe('5:46.96');
  });
  it('parseTime rejects a prefix-only number, a sign, and clock digits past 59', () => {
    expect(parseTime('5x:30')).toBeNull();
    expect(parseTime('-0:30')).toBeNull();
    expect(parseTime('5:46.96abc')).toBeNull();
    expect(parseTime('5:75')).toBeNull();
    expect(parseTime('1:60:00')).toBeNull();
    expect(parseTime('75')).toBe(75); // bare seconds stay unbounded
    expect(parseTime('65:00')).toBe(3900); // the leading unit is unbounded too
    expect(parseTime('5:46,96')).toBeCloseTo(346.96); // a decimal comma, which parseFloat used to cut to 5:46
  });
});

// benchmark_results as benchmarkBests reads it: one chained select, answered with `result`.
const bestsOf = (result: { data: unknown; error: unknown }) => {
  const q: Record<string, unknown> = {};
  for (const k of ['select', 'eq', 'not']) q[k] = () => q;
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
  return benchmarkBests({ from: () => q } as never);
};
const row = (time_seconds: number | string | null, recorded_on: string | null = '2026-04-01') =>
  ({ athlete_id: 'a1', test_name: '2000m', time_seconds, recorded_on });

describe('missing PR', () => {
  it('a time that was never set parses to null and prints as blank, not 0:00', () => {
    expect(parseTime(null as unknown as string)).toBeNull();
    expect(parseTime(undefined as unknown as string)).toBeNull();
    expect(parseTime('   ')).toBeNull();
    expect(formatTime(null as unknown as number)).toBe('');
    expect(formatTime(undefined as unknown as number)).toBe('');
  });
  it('no usable previous result gives no offset', () => {
    expect(repaceOffset(null, 461)).toBeNull();
    expect(repaceOffset(0, 461)).toBeNull();
    expect(repaceOffset(-1, 461)).toBeNull();
  });
  it('no usable time proposes no zones', () => {
    expect(proposedZones(0)).toBeNull();
    expect(proposedZones(-461)).toBeNull();
    expect(proposedZones(NaN)).toBeNull();
    expect(proposedZones(Infinity)).toBeNull();
  });
  it('no rows, or a failed read, is an empty list', async () => {
    expect(await bestsOf({ data: [], error: null })).toEqual([]);
    expect(await bestsOf({ data: null, error: null })).toEqual([]);
    expect(await bestsOf({ data: null, error: { message: 'x' } })).toEqual([]);
  });
  it('an athlete whose only row holds no time has no best', async () => {
    for (const t of [null, 0, 'abc']) {
      expect(await bestsOf({ data: [row(t)], error: null })).toEqual([]);
    }
  });
});

describe('single run', () => {
  it('the only result is the best, rounded to the second, with its date', async () => {
    // Postgres numeric can arrive as a string.
    expect(await bestsOf({ data: [row('460.6')], error: null }))
      .toEqual([{ athleteId: 'a1', seconds: 461, date: '2026-04-01' }]);
  });
  it('an undated only result still counts', async () => {
    expect(await bestsOf({ data: [row(461, null)], error: null }))
      .toEqual([{ athleteId: 'a1', seconds: 461, date: null }]);
  });
  it('a first 2000 m proposes all four zones without needing a previous one', () => {
    // 7:40 → 230 s/km base
    expect(proposedZones(460)).toEqual([
      { name: 'rep', fromSec: 225, toSec: 235 },
      { name: 'interval', fromSec: 235, toSec: 245 },
      { name: 'tempo', fromSec: 275, toSec: 290 },
      { name: 'easy', fromSec: 330, toSec: 360 },
    ]);
  });
  it('repeating the same time shifts nothing; a slower one shifts the plan slower', () => {
    expect(repaceOffset(460, 460)).toBe(0);
    expect(repaceOffset(460, 480)).toBe(10);
  });
});

describe('benchmarkBests leaves a rejected result out', () => {
  it('a rejected result is no best; a pending one still is (the runner\'s own screen), and no status reads as approved', async () => {
    const out = await bestsOf({ data: [
      { ...row(300), status: 'rejected' },
      { ...row(320), status: 'pending' },
      { ...row(360), status: 'approved' },
      { ...row(370) },
    ], error: null });
    expect(out).toEqual([{ athleteId: 'a1', seconds: 320, date: '2026-04-01' }]);
  });
});
