import { describe, expect, it } from 'vitest';
import { bestIn, recordOn, repOfBest, RECORD_BUCKETS, PLAUSIBLE_PACE_FLOOR_S } from '../records';

const K1 = RECORD_BUCKETS.find(b => b.key === '1k')!;

const lap = (sec: number, m = 1000, extra: Record<string, unknown> = {}) => ({ distance: m, duration: sec, ...extra });
const run = (id: string, start: string, laps: ReturnType<typeof lap>[]) => ({
  id,
  start_time: start,
  activity_type: 'running',
  distance: laps.reduce((a, l) => a + l.distance, 0),
  duration: laps.reduce((a, l) => a + l.duration, 0),
  laps,
});

describe('bestIn', () => {
  it('finds the fastest kilometre in a run', () => {
    const r = run('a', '2026-01-01T07:00:00Z', [lap(300), lap(240), lap(280)]);
    expect(bestIn(r, K1)).toBe(240);
  });

  it('never lets a GPS-spike lap set a record', () => {
    const r = run('a', '2026-01-01T07:00:00Z', [lap(300), lap(100), lap(300)]);
    expect(100).toBeLessThan(PLAUSIBLE_PACE_FLOOR_S);
    expect(bestIn(r, K1)).toBe(300);
  });

  it('does not run a window through a spike', () => {
    // 2 x 500 m either side of a spike must not be glued into one "kilometre".
    const r = run('a', '2026-01-01T07:00:00Z', [lap(100, 500), lap(10, 500), lap(100, 500)]);
    expect(bestIn(r, K1)).toBeNull();
  });

  it('returns null for a run with no laps in the 1 km bucket', () => {
    const r = { ...run('a', '2026-01-01T07:00:00Z', [lap(300)]), laps: null };
    expect(bestIn(r, K1)).toBeNull();
  });
});

describe('repOfBest', () => {
  it('numbers the rep that holds the best kilometre', () => {
    expect(repOfBest([lap(300), lap(290), lap(240), lap(260)], 240)).toBe(3);
  });

  it('does not count warm-up or recovery laps as reps', () => {
    const laps = [
      lap(360, 1000, { intensityType: 'WARMUP' }),
      lap(240),
      lap(400, 1000, { intensityType: 'recovery' }),
      lap(250),
    ];
    expect(repOfBest(laps, 250)).toBe(2);
  });

  it('is null when no kilometre lap matches (steady run) or there are no laps', () => {
    expect(repOfBest([lap(1500, 5000)], 300)).toBeNull();
    expect(repOfBest(null, 300)).toBeNull();
    expect(repOfBest(undefined, 300)).toBeNull();
  });
});

describe('recordOn', () => {
  const earlier = run('e', '2026-01-01T07:00:00Z', [lap(300), lap(290), lap(300)]);

  it('reports a new 1 km record with the previous best and the rep number', () => {
    const now = run('n', '2026-02-01T07:00:00Z', [lap(300), lap(250), lap(260)]);
    expect(recordOn(now, [earlier, now])).toEqual({
      bucket: '1k', meters: 1000, value: 250, previous: 290, previousDate: '2026-01-01', rep: 2,
    });
  });

  it('is null for a first run (nothing earlier to beat)', () => {
    const now = run('n', '2026-02-01T07:00:00Z', [lap(250)]);
    expect(recordOn(now, [now])).toBeNull();
  });

  it('is null when a later run has since beaten it', () => {
    const now = run('n', '2026-02-01T07:00:00Z', [lap(260)]);
    const later = run('l', '2026-03-01T07:00:00Z', [lap(240)]);
    expect(recordOn(now, [earlier, now, later])).toBeNull();
  });

  it('is null when the run is slower than an earlier one', () => {
    const now = run('n', '2026-02-01T07:00:00Z', [lap(295)]);
    expect(recordOn(now, [earlier, now])).toBeNull();
  });

  it('ignores non-run activity types', () => {
    const now = { ...run('n', '2026-02-01T07:00:00Z', [lap(250)]), activity_type: 'cycling' };
    expect(recordOn(now, [earlier, now])).toBeNull();
  });
});
