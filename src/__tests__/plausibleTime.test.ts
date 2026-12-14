// d0112 item 4 — ONE rule for hand-entered times (lib/prs/plausible-time.ts): faster than the
// world record for the distance, or slower than a walk, is left out — by the entry form, the
// podium, the profile records (recordBests) and the club table alike. Synced runs keep their own
// rules (pr-buckets). Synthetic names and times only.
import { describe, expect, it } from 'vitest';
import {
  handEnteredTimeProblem, isPlausibleRecord, plausibleTimeBounds, SLOWEST_PLAUSIBLE_SPEED_MPS, WORLD_RECORD_SEC,
} from '@/lib/prs/plausible-time';
import { prBucket, prSecondsBounds, prSecondsProblem, type PrOverride } from '@/lib/prs/overrides';
import { isBelievableOverride, recordBests } from '@/lib/prs/record-bests';
import { computeClubRecords, plausibleBuckets } from '@/lib/prs/club-records';
import { podium } from '@/lib/records/podium';
import { PR_BUCKETS, type RunActivityRow } from '@/lib/prs/pr-buckets';

const DIST = { '2000m': 2000, '5k': 5000, '10k': 10000, hm: 21097, fm: 42195 } as const;

describe('handEnteredTimeProblem — the world-record floor and the walking ceiling', () => {
  it.each(Object.entries(DIST))('%s: exactly the world record is allowed, 1 s faster is too fast', (_k, m) => {
    const wr = WORLD_RECORD_SEC[m];
    expect(wr).toBeGreaterThan(0);
    expect(handEnteredTimeProblem(m, wr)).toBeNull();
    expect(handEnteredTimeProblem(m, wr - 1)).toBe('too-fast');
  });

  it.each(Object.entries(DIST))('%s: exactly the ceiling is allowed, 1 s slower is too slow', (_k, m) => {
    const max = Math.floor(m / SLOWEST_PLAUSIBLE_SPEED_MPS);
    expect(plausibleTimeBounds(m)).toEqual({ min: WORLD_RECORD_SEC[m], max });
    expect(handEnteredTimeProblem(m, max)).toBeNull();
    expect(handEnteredTimeProblem(m, max + 1)).toBe('too-slow');
  });

  it('the record values (whole seconds, rounded down)', () => {
    expect(WORLD_RECORD_SEC).toEqual({ 2000: 284, 5000: 755, 10000: 1571, 21097: 3402, 42195: 7170 });
  });

  it('real club times pass at every distance', () => {
    expect(handEnteredTimeProblem(2000, 7 * 60 + 30)).toBeNull();
    expect(handEnteredTimeProblem(5000, 19 * 60 + 30)).toBeNull();
    expect(handEnteredTimeProblem(10000, 41 * 60 + 58)).toBeNull();
    expect(handEnteredTimeProblem(21097, 99 * 60)).toBeNull();
    expect(handEnteredTimeProblem(42195, 3 * 3600 + 33 * 60)).toBeNull();
    expect(handEnteredTimeProblem(42195, 8 * 3600)).toBeNull(); // a walked marathon
  });

  it('typos: a 10K in 4:12, a 5K typed as hours, a 1:50 marathon', () => {
    expect(handEnteredTimeProblem(10000, 252)).toBe('too-fast');
    expect(handEnteredTimeProblem(5000, 1206 * 60)).toBe('too-slow');
    expect(handEnteredTimeProblem(42195, 6600)).toBe('too-fast'); // passed the old 6.5 m/s cap
  });

  it('missing / unknown distance is a problem, never guessed', () => {
    expect(handEnteredTimeProblem(null, 1200)).toBe('unknown-distance');
    expect(handEnteredTimeProblem(undefined, 1200)).toBe('unknown-distance');
    expect(handEnteredTimeProblem(3000, 600)).toBe('unknown-distance');
    expect(handEnteredTimeProblem(Number.NaN, 600)).toBe('unknown-distance');
    expect(plausibleTimeBounds(null)).toBeNull();
  });

  it('a broken time (0, negative, NaN, Infinity) is too fast', () => {
    for (const s of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(handEnteredTimeProblem(5000, s)).toBe('too-fast');
  });
});

describe('manual vs synced', () => {
  it('a synced (auto / no source) record is never second-guessed, even faster than the WR', () => {
    expect(isPlausibleRecord({ seconds: 600, source: 'auto' }, 5000)).toBe(true);
    expect(isPlausibleRecord({ seconds: 600 }, 5000)).toBe(true);
    expect(isPlausibleRecord({ seconds: 600, source: 'auto' }, null)).toBe(true);
  });
  it('a manual record must pass; a manual one with no distance is out', () => {
    expect(isPlausibleRecord({ seconds: 755, source: 'manual' }, 5000)).toBe(true);
    expect(isPlausibleRecord({ seconds: 754, source: 'manual' }, 5000)).toBe(false);
    expect(isPlausibleRecord({ seconds: 1200, source: 'manual' }, null)).toBe(false);
  });
});

describe('the entry form (prSecondsProblem) is the same rule', () => {
  it('agrees with handEnteredTimeProblem on every bucket at the edges', () => {
    for (const b of PR_BUCKETS) {
      const { min, max } = prSecondsBounds(b.meters);
      for (const s of [min - 1, min, max, max + 1]) expect(prSecondsProblem(b.key, s)).toBe(handEnteredTimeProblem(b.meters, s));
    }
  });
  it('an unknown bucket stays "unknown-bucket"; a fractional second is refused', () => {
    expect(prSecondsProblem('3k', 600)).toBe('unknown-bucket');
    expect(prSecondsProblem('5k', 1230.5)).toBe('too-fast');
  });
});

const run = (id: string, start: string, km: number, sec: number): RunActivityRow & { id: string } => ({
  id, activity_name: id, activity_type: 'running', start_time: start, distance: km * 1000, duration: sec,
});
const stated = (bucketKey: string, seconds: number | null, hidden = false): PrOverride => ({ bucketKey, seconds, achievedOn: '2026-04-04', note: null, hidden });

describe('profile records (recordBests)', () => {
  const runs = [run('r5', '2026-09-01T07:00:00', 5, 1300)];
  it('a stated time faster than the WR is ignored: the derived best shows', () => {
    const b = recordBests(runs, { overrides: [stated('5k', 754)] }).find((x) => x.key === '5k')!;
    expect(b).toMatchObject({ seconds: 1300, source: 'auto', activityId: 'r5' });
  });
  it('exactly the WR is kept as stated', () => {
    expect(recordBests(runs, { overrides: [stated('5k', 755)] }).find((x) => x.key === '5k')).toMatchObject({ seconds: 755, source: 'manual' });
  });
  it('too slow is ignored; with no run behind it the bucket is just empty', () => {
    const b = recordBests([], { overrides: [stated('fm', 40_000)] }).find((x) => x.key === 'fm')!;
    expect(b.seconds).toBeNull();
    expect(b.source).toBe('auto');
  });
  it('a hidden bucket is not a time and is always honoured', () => {
    expect(isBelievableOverride(stated('5k', null, true))).toBe(true);
    expect(recordBests(runs, { overrides: [stated('5k', null, true)] }).find((x) => x.key === '5k')).toMatchObject({ seconds: null, source: 'manual' });
  });
  it('an override for a bucket this build does not know is not believable (missing distance)', () => {
    expect(isBelievableOverride(stated('3k', 600))).toBe(false);
  });
});

describe('club table and podium', () => {
  const athletes = [
    { id: 'a1', name: 'Runner A', gender: 'female' as const, groupId: 'g1' },
    { id: 'a2', name: 'Runner B', gender: 'male' as const, groupId: 'g1' },
  ];
  it('computeClubRecords: the same stated typo is out of the club table, the real run is in', () => {
    const buckets = computeClubRecords({
      athletes,
      runsByAthlete: new Map<string, RunActivityRow[]>([['a1', [run('a1-10k', '2026-09-01T07:00:00', 10, 2700)]], ['a2', []]]),
      overridesByAthlete: new Map([['a1', [stated('10k', 252)]], ['a2', [stated('10k', 2600)]]]),
    });
    const tenK = buckets.find((b) => b.key === '10k')!;
    expect(tenK.entries.map((e) => [e.athleteId, e.seconds, e.source])).toEqual([['a2', 2600, 'manual'], ['a1', 2700, 'auto']]);
  });

  it('plausibleBuckets drops a stored manual typo, keeps synced rows (even an absurd one)', () => {
    const out = plausibleBuckets([{ key: '5k', entries: [
      { athleteId: 'x', seconds: 700, source: 'manual' as const },
      { athleteId: 'y', seconds: 700, source: 'auto' as const },
      { athleteId: 'z', seconds: 1200, source: 'manual' as const },
    ] }, { key: 'unknown', entries: [{ athleteId: 'w', seconds: 1200, source: 'manual' as const }] }]);
    expect(out[0].entries.map((e) => e.athleteId)).toEqual(['y', 'z']);
    expect(out[1].entries).toEqual([]);
  });

  it('podium: 1 s faster than the WR (manual) is excluded, exactly the WR stays; synced is untouched', () => {
    const e = (athleteId: string, seconds: number, source: 'auto' | 'manual') => ({ athleteId, name: athleteId, seconds, date: '2026-01-01', source });
    const wr = WORLD_RECORD_SEC[prBucket('hm')!.meters];
    const out = podium('hm', [e('typo', wr - 1, 'manual'), e('edge', wr, 'manual'), e('gps', wr - 100, 'auto'), e('real', 5400, 'auto')]);
    expect(out.excluded).toBe(1);
    expect(out.rows.map((r) => r.entry.athleteId)).toEqual(['gps', 'edge', 'real']);
  });

  it('podium: a manual row on a bucket with no distance is excluded', () => {
    expect(podium('3k', [{ athleteId: 'm', name: 'm', seconds: 600, date: null, source: 'manual' as const }]).excluded).toBe(1);
  });
});

describe('2000 m benchmark table (benchmarkBests)', () => {
  it('a typed benchmark faster than the WR or slower than a walk is skipped; the real best counts', async () => {
    const { benchmarkBests } = await import('@/lib/records/server');
    const rows = [
      { athlete_id: 'b1', time_seconds: 200, test_name: '2000m', recorded_on: '2026-05-01' },  // typo (3:20)
      { athlete_id: 'b1', time_seconds: 455, test_name: '2000m', recorded_on: '2026-04-01' },
      { athlete_id: 'b2', time_seconds: 284, test_name: '2000m', recorded_on: '2026-04-01' },  // exactly the WR
      { athlete_id: 'b3', time_seconds: 4000, test_name: '2000m', recorded_on: '2026-04-01' }, // slower than a walk
    ];
    const q: Record<string, unknown> = {};
    for (const k of ['select', 'eq', 'not']) q[k] = () => q;
    q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(res);
    const out = await benchmarkBests({ from: () => q } as never);
    expect(out.sort((a, b) => a.athleteId.localeCompare(b.athleteId))).toEqual([
      { athleteId: 'b1', seconds: 455, date: '2026-04-01' },
      { athleteId: 'b2', seconds: 284, date: '2026-04-01' },
    ]);
  });
});
