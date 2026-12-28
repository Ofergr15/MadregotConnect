import { describe, it, expect } from 'vitest';
import { normalizePublicStats } from '@/lib/public-stats';

// Edge cases for lib/public-stats; the `{}` body and the page that renders it are in
// emptyApiBodyPages.test.tsx.

const result = (name: string, timeSeconds: number) => ({ name, timeSeconds, test: '2000m' });
const full = () => ({
  since: '2026-06-01',
  athletes: 24,
  totalKm: 5120,
  workouts: 610,
  totalHours: 433,
  topResults: [result('Runner A', 372), result('Runner B', 381.5), result('Runner C', 390)],
  testDate: '2026-11-03',
});

describe('normalizePublicStats: a usable body', () => {
  it('keeps every field of a full body and the order of the results', () => {
    expect(normalizePublicStats(full())).toEqual(full());
  });

  it('drops keys the page does not know', () => {
    expect(normalizePublicStats({ ...full(), error: 'x', email: 'a@example.com' })).toEqual(full());
  });

  it('does not change its input', () => {
    const body = { ...full(), topResults: [null, result('Runner A', 372)] };
    const before = structuredClone(body);
    normalizePublicStats(body);
    expect(body).toEqual(before);
  });

  it('reads an error body as an empty band, not as null', () => {
    expect(normalizePublicStats({ error: 'boom' })).toEqual({
      since: undefined, athletes: 0, totalKm: 0, workouts: 0, totalHours: 0, topResults: [], testDate: null,
    });
  });
});

describe('normalizePublicStats: not an object', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'Internal Server Error'],
    ['an empty string', ''],
    ['a number', 7],
    ['a boolean', true],
    ['a filled array', [full()]],
  ])('%s → null', (_label, body) => {
    expect(normalizePublicStats(body)).toBeNull();
  });
});

describe('normalizePublicStats: the numbers', () => {
  const KEYS = ['athletes', 'totalKm', 'workouts', 'totalHours'] as const;

  it.each(KEYS)('a bad %s is 0 and leaves the other fields alone', (key) => {
    for (const bad of [undefined, null, '12', NaN, Infinity, -Infinity, {}, [5], true]) {
      expect(normalizePublicStats({ ...full(), [key]: bad })).toEqual({ ...full(), [key]: 0 });
    }
  });

  it('keeps a real 0 and a fraction', () => {
    expect(normalizePublicStats({ ...full(), athletes: 0, totalKm: 12.5 })).toMatchObject({ athletes: 0, totalKm: 12.5 });
  });
});

describe('normalizePublicStats: the dates', () => {
  it.each([undefined, null, 20260601, {}])('a non-string date (%j) → since undefined, testDate null', (bad) => {
    const s = normalizePublicStats({ ...full(), since: bad, testDate: bad });
    expect(s).not.toBeNull();
    expect(s?.since).toBeUndefined();
    expect(s?.testDate).toBeNull();
  });
});

describe('normalizePublicStats: the top results', () => {
  it.each([
    ['null', null],
    ['an object', { 0: result('Runner A', 372), length: 1 }],
    ['a string', 'Runner A'],
  ])('%s instead of a list → []', (_label, topResults) => {
    expect(normalizePublicStats({ ...full(), topResults })?.topResults).toEqual([]);
  });

  it('keeps a result with an empty name: the public podium names nobody', () => {
    const topResults = [{ name: '', timeSeconds: 372, test: '2000m' }];
    expect(normalizePublicStats({ ...full(), topResults })?.topResults).toEqual(topResults);
  });

  it('drops only the rows the podium cannot draw, keeping the order', () => {
    const topResults = [
      null,
      result('Runner A', 372),
      undefined,
      'Runner X',
      5,
      {},
      { name: null, timeSeconds: 375, test: '2000m' }, // a result row with no athlete name
      { name: 'Runner Y', test: '2000m' },
      { name: 'Runner Z', timeSeconds: '380', test: '2000m' },
      result('Runner B', 381.5),
    ];
    expect(normalizePublicStats({ ...full(), topResults })?.topResults)
      .toEqual([result('Runner A', 372), result('Runner B', 381.5)]);
  });
});
