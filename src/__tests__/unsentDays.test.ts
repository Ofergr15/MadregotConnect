import { describe, expect, it } from 'vitest';
import { unsentDays } from '@/lib/academy/unsent-days';

// Sunday 2026-12-20; today is Tuesday the 22nd.
const run = (over: Partial<Parameters<typeof unsentDays>[0]> = {}, days: unknown[] = [0, 1, 2, 4]) => unsentDays({
  weekStart: '2026-12-20', today: '2026-12-22', savedOn: '2026-12-18',
  sendable: days.map((dayOfWeek) => ({ dayOfWeek })), recorded: new Set(), held: new Set(), ...over,
});

describe('unsentDays', () => {
  it('today and later are unsent; a passed day only was not checked', () => {
    expect(run()).toEqual({ unsentDays: ['2026-12-22', '2026-12-24'], uncheckedDays: ['2026-12-20', '2026-12-21'] });
  });

  it('a day that had passed before the week was saved is neither', () => {
    expect(run({ savedOn: '2026-12-21' })).toEqual({ unsentDays: ['2026-12-22', '2026-12-24'], uncheckedDays: ['2026-12-21'] });
    expect(run({ savedOn: '2026-12-22' }).uncheckedDays).toEqual([]);
  });

  it('no save time: a passed day stays not checked', () => {
    expect(run({ savedOn: null }).uncheckedDays).toEqual(['2026-12-20', '2026-12-21']);
  });

  it('a recorded day and a day held by hand are out', () => {
    expect(run({ recorded: new Set(['2026-12-20', '2026-12-22']), held: new Set(['2026-12-21', '2026-12-24']) }))
      .toEqual({ unsentDays: [], uncheckedDays: [] });
  });

  it('two workouts on one day are one day, in order', () => {
    expect(run({}, [4, 3, 4]).unsentDays).toEqual(['2026-12-23', '2026-12-24']);
  });

  it.each([[undefined], ['2'], [7], [1.5]])('a workout on no known day (%j): not decided', (bad) => {
    expect(run({}, [4, bad])).toEqual({ unsentDays: null, uncheckedDays: [] });
  });

  it('nothing to send: nothing is unsent', () => {
    expect(run({}, [])).toEqual({ unsentDays: [], uncheckedDays: [] });
  });

  it.each<[string, Array<string | null> | undefined, string[]]>([
    ['one of two has a record', ['a'], ['2026-12-24']],
    ['both have', ['a', 'b'], []],
    ['both have, under other keys', ['x', 'y'], []],
    ['a record of the whole day', [null], []],
    ['keys not asked for', undefined, []],
  ])('two workouts on one day, %s', (_n, keys, unsent) => {
    expect(run({ recorded: new Set(['2026-12-24']), ...(keys ? { keysOn: new Map([['2026-12-24', new Set(keys)]]) } : {}) }, [4, 4]).unsentDays).toEqual(unsent);
  });
});
