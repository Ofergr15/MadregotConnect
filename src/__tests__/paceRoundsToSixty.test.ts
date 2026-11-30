import { describe, expect, it } from 'vitest';
import { statValue, type StoryFacts } from '@/lib/week-story/card';
import { clockPace } from '@/lib/plans/session-profile';
import { reminderLines } from '@/lib/academy/morning-reminder';
import { fmtPace } from '@/lib/pack-stories/model';
import { goalTimeText } from '@/lib/academy/goal';
import { draftSummary, type TestAnalysis } from '@/lib/academy/testAnalysis';
import { plannedWorkoutFromActivity } from '@/lib/run-chat/activity-workout';
import { groupRunCard } from '@/lib/runs/together';

// The bug: `${Math.floor(s / 60)}:${Math.round(s % 60)}` rounds only the remainder, so any
// pace within half a second under a whole minute (299.6 s/km) prints as "4:60". The variant
// that clamps the remainder with `% 60` printed "4:00" instead — a minute fast.
// Every formatter must round the total first and then split it.

const facts = (km: number, seconds: number): StoryFacts => ({
  km, seconds, runs: 3, planShare: null, daysActive: 3, lastWeekKm: null, streak: null,
  long: { km: 12, fastest: 239.7 }, set: null, fastestRep: 179.8, rank: null, clubKm: null,
  record: null, quality: null,
});

describe('m:ss never reads :60', () => {
  it('week-story card: average pace, fastest rep, fastest km of the long run', () => {
    const f = facts(10, 2996); // 299.6 s/km
    expect(statValue('pace', f)?.value).toBe('5:00');
    expect(statValue('rep', f)?.value).toBe('3:00');
    expect(statValue('moment', f)?.value).toBe('4:00');
    expect(statValue('pace', facts(10, 2994))?.value).toBe('4:59');
  });

  it('plan session pace', () => {
    expect(clockPace(299.6)).toBe('5:00');
    expect(clockPace(299.4)).toBe('4:59');
  });

  it('morning reminder title pace', () => {
    const lines = reminderLines({
      card: { title: 'סף', distanceM: 8000, durationSec: null, paceSec: 299.6, paceOf: null, kind: 'quality', onWatch: false } as never,
      when: 'today', body: null, form: null,
    });
    expect(lines.title.params.pace).toBe('5:00');
  });

  it('pack story pace', () => {
    expect(fmtPace(359.5)).toBe('6:00');
  });

  it('academy goal time', () => {
    expect(goalTimeText(2999.6)).toBe('50:00');
    expect(goalTimeText(3599.7)).toBe('1:00:00');
    expect(goalTimeText(12599.5)).toBe('3:30:00');
  });

  it('test analysis summary paces', () => {
    const analysis: TestAnalysis = {
      thresholdPaceSec: 239.6, thresholdAdjusted: false, avgHrBpm: null,
      easyPaceSec: 329.5, intervalPaceSec: 209.8, predictions: [], implausible: false,
    };
    const text = draftSummary({ durationSec: 1800, distanceM: 7500, avgHr: null }, analysis);
    expect(text).not.toMatch(/:60/);
    expect(text).toContain('סף 4:00');
    expect(text).toContain('ריצה קלה 5:30');
    expect(text).toContain('אינטרוולים 3:30');
  });

  it('run-chat workout from an activity: duration', () => {
    const w = plannedWorkoutFromActivity({ distance: 6000, duration: 1799.6, average_pace: 300 });
    expect(JSON.stringify(w)).toContain('30:00');
    expect(JSON.stringify(w)).not.toMatch(/29:60/);
  });

  it('group run card pace is not a minute fast', () => {
    const card = groupRunCard({
      meetup: { id: 'm', date: '2026-11-27', startTime: '05:30', areaLabel: null, planLinked: false },
      runs: [
        { activityId: 'a1', athleteId: 'x', distanceM: 10_000, durationS: 2996, paceHidden: false }, // 299.6 s/km
        { activityId: 'a2', athleteId: 'y', distanceM: 10_000, durationS: 2700, paceHidden: false },
      ],
      people: new Map([['x', { name: 'X', avatarUrl: null }], ['y', { name: 'Y', avatarUrl: null }]]),
      viewerId: null,
    });
    const x = card?.runners.find((r) => r.athleteId === 'x');
    expect(x?.pace).toBe('5:00');
  });
});
