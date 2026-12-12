import { describe, expect, it } from 'vitest';
import { mergeMatches, raceDayMatches } from '@/lib/champions/server';

/**
 * Valencia '26 (2026-12-06): 21 club marathons synced, but race_matches is filled only when
 * someone opens a runner's race history, so 2 were matched and 19 never reached staff —
 * the champions card showed no marathon. Suggestions now also come off the race calendar.
 */
const valencia = { id: 'ev1', name: "מרתון ולנסיה '26", date: '2026-12-06', location: 'Valencia' };
const run = (id: string, start: string, distance = 42450) => ({ id, athlete_id: `a-${id}`, distance, duration: 9000, start_time: start });

describe('race-day suggestions without a race_matches row', () => {
  it('a run on the race day is a candidate; other days are not', () => {
    const out = raceDayMatches([valencia], [run('r1', '2026-12-06T08:15:12+00:00'), run('r2', '2026-12-05T08:00:00+00:00'), run('r3', '2026-12-07T07:00:00+00:00')], new Set());
    expect(out.map((m) => m.activity_id)).toEqual(['r1']);
    expect(out[0].events?.name).toBe(valencia.name);
    expect(out[0].athlete_activities?.distance).toBe(42450);
  });

  it('a run someone marked "not a race" is never suggested', () => {
    expect(raceDayMatches([valencia], [run('r1', '2026-12-06T08:15:12+00:00')], new Set(['r1']))).toEqual([]);
  });

  it('an existing race_matches row wins over the derived one, no duplicates', () => {
    const derived = raceDayMatches([valencia], [run('r1', '2026-12-06T08:15:12+00:00'), run('r2', '2026-12-06T08:15:14+00:00')], new Set());
    const matched = [{ ...derived[0], evidence: { eventName: 'tagged' } }];
    const merged = mergeMatches(matched, derived);
    expect(merged.map((m) => m.activity_id)).toEqual(['r1', 'r2']);
    expect(merged[0].evidence?.eventName).toBe('tagged');
  });
});
