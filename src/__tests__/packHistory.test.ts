import { describe, it, expect } from 'vitest';
import { noClubWeek, packOn, laneOfName, PACK_HISTORY_EPOCH, type PackHistoryRow, calledPack } from '@/lib/groups/pack-history';
import { daysWithDifferentShape } from '@/lib/groups/pack-move';
import { packMovedCopy } from '@/lib/notifications/copy';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * A member who changes pack keeps their past (plan: ~/.cache/madregot/pack-change).
 * Before migration 145 every grader read the pack TODAY, so a move from ❸ to ❷
 * re-scored every run the member ever did against ❷'s paces.
 */

const row = (group_id: string, from_date: string, created_at = `${from_date}T08:00:00Z`): PackHistoryRow =>
  ({ athlete_id: 'a', group_id, from_date, created_at });

describe('packOn', () => {
  // ❸ until Wednesday 14.10, then ❷ — the moved-mid-week case.
  const history = [row('g3', PACK_HISTORY_EPOCH), row('g2', '2026-10-14')];

  it('keeps the old pack for every day before the move', () => {
    expect(packOn(history, 'g2', '2026-10-11')).toBe('g3');
    expect(packOn(history, 'g2', '2026-09-01')).toBe('g3');
  });

  it('is the new pack from the day of the move on', () => {
    expect(packOn(history, 'g2', '2026-10-14')).toBe('g2');
    expect(packOn(history, 'g2', '2026-10-17')).toBe('g2');
  });

  it('a member who never moved reads their current pack, exactly as before', () => {
    expect(packOn([], 'g1', '2026-10-17')).toBe('g1');
  });

  it('two moves on one day: the later write wins', () => {
    const twice = [row('g3', PACK_HISTORY_EPOCH), row('g1', '2026-10-14', '2026-10-14T08:00:00Z'), row('g2', '2026-10-14', '2026-10-14T09:00:00Z')];
    expect(packOn(twice, 'g2', '2026-10-15')).toBe('g2');
  });
});

describe('laneOfName', () => {
  it('unknown or missing pack is lane 2, the old default', () => {
    expect(laneOfName(null)).toBe(2);
    expect(laneOfName('something else')).toBe(2);
  });
});

const w = (dayOfWeek: number, steps: unknown[], key = `day-${dayOfWeek}-0`): ParsedWorkout =>
  ({ dayOfWeek, workoutKey: key, name: 'x', steps } as unknown as ParsedWorkout);
const run = (min: number, pace: number, notes?: string) =>
  ({ type: 'active', durationType: 'time', durationValue: min * 60, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace, notes });

describe('daysWithDifferentShape — does the watch need a re-send?', () => {
  it('other paces only: nothing to re-send (every week checked on prod looks like this)', () => {
    const p3 = [w(0, [run(40, 275, '4:35')]), w(3, [run(20, 280)])];
    const p2 = [w(0, [run(40, 265, '4:25')]), w(3, [run(20, 270)])];
    expect(daysWithDifferentShape(p3, p2, 0)).toEqual([]);
  });

  it('a different workout ahead of the move day is caught', () => {
    const p3 = [w(4, [{ type: 'repeat', repeatCount: 3, repeatSteps: [run(4, 250)] }])];
    const p2 = [w(4, [{ type: 'repeat', repeatCount: 4, repeatSteps: [run(4, 240)] }])];
    expect(daysWithDifferentShape(p3, p2, 3)).toEqual([4]);
  });

  it('days before the move are never re-sent', () => {
    const p3 = [w(1, [run(30, 275)])];
    const p2 = [w(1, [run(45, 265)])];
    expect(daysWithDifferentShape(p3, p2, 3)).toEqual([]);
  });
});

describe('packMovedCopy', () => {
  it('the fourth pack is called by its own number', () => {
    expect(['דבוקה 4', 'Group 4', 'SUB 2:45', 'Group 1', null].map(calledPack)).toEqual([4, 4, 3, 1, 2]);
  });
  it('tells the member the watch stays as it is, in their language', () => {
    expect(packMovedCopy('he', { lane: 2, resent: false })).toEqual({
      title: '👟 עברת לדבוקה 2',
      body: 'האימונים בשעון לא משתנים — יש בהם את הקצבים של כל הדבוקות.',
    });
    expect(packMovedCopy('he', { lane: 2, resent: false, personal: true }).body).toBe('האימונים בשעון לא משתנים.');
    expect(packMovedCopy('en', { lane: 2, resent: true }).body).toMatch(/updated on your watch/);
  });
});

describe('pack switch helpers', async () => {
  const { orderedPacks, laneOf, dayMonth } = await import('@/components/packs/PackSwitch');

  it('orders the tiles ❶❷❸ by the name rule, whatever order the groups come in', () => {
    const groups = [{ id: 'c', name: 'Group C' }, { id: 'a', name: 'Group A - SUB 2:30' }, { id: 'b', name: 'Group B' }];
    expect(orderedPacks(groups).map((g) => g.id)).toEqual(['a', 'b', 'c']);
    expect(laneOf('Group B')).toBe(2);
  });

  it('writes the Saturday as 18.10, no leading zeros', () => {
    expect(dayMonth('2026-10-18')).toBe('18.10');
    expect(dayMonth('2026-11-07')).toBe('7.11');
  });

  it('a coach "from Saturday" tells the member the day, and that nothing changes until then', () => {
    expect(packMovedCopy('he', { lane: 2, resent: false, from: '18.10' })).toEqual({
      title: '👟 משבת 18.10 עוברים לדבוקה 2',
      body: 'עד אז ממשיכים כרגיל. האימונים בשעון לא משתנים.',
    });
  });
});

describe('laneKeysLikeTheWatch', () => {
  it('ranks the club packs by marathon goal, whatever they are named', async () => {
    const { laneKeysLikeTheWatch } = await import('@/lib/groups/pack-history');
    const { COACH_ID } = await import('@/lib/constants');
    const keys = laneKeysLikeTheWatch([
      { id: 'slow', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:50' } },
      { id: 'fast', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' } },
      { id: 'mid', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:35' } },
    ]);
    expect(keys).toEqual({ fast: 'group1', mid: 'group2', slow: 'group3' });
    // The bug: a third pack named anything but "SUB 2:45"/"Group 3" was graded as lane 2.
    // A name the rule can't read still is; a Hebrew "דבוקה 3" now reads (native#313).
    expect(laneOfName('Sunday pack')).toBe(2);
    expect(laneOfName('דבוקה 3')).toBe(3);
  });

  it('ignores another coach’s groups, as the watch push does', async () => {
    const { laneKeysLikeTheWatch } = await import('@/lib/groups/pack-history');
    const { COACH_ID } = await import('@/lib/constants');
    const keys = laneKeysLikeTheWatch([
      { id: 'other', coach_id: 'someone-else', pace_profile: { marathonGoal: 'SUB 2:10' } },
      { id: 'a', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' } },
    ]);
    expect(keys).toEqual({ a: 'group1' });
  });
});

describe('laneKeysLikeTheWatch without goals', () => {
  it('leaves the name rule in charge when a pack has no marathon goal', async () => {
    const { laneKeysLikeTheWatch } = await import('@/lib/groups/pack-history');
    expect(laneKeysLikeTheWatch([{ id: 'g1' }, { id: 'g3' }])).toEqual({});
  });
});

describe('packOn: no pack when the week began', () => {
  // Weeks: Sunday 2026-12-20 and Sunday 2026-12-27.
  const row = (group_id: string | null, from_date: string, at = '07'): PackHistoryRow => ({ athlete_id: 'a', group_id, from_date, created_at: `${from_date}T${at}:00:00Z` });
  const left = [row('g2', PACK_HISTORY_EPOCH), row(null, '2026-11-01')];
  it('placed during it: the first pack of that week, for the days before it; never another week', () => {
    const rows = [...left, row('g1', '2026-12-28'), row('g3', '2026-12-30')];
    expect(['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2027-01-03'].map((d) => packOn(rows, 'g3', d))).toEqual([null, 'g1', 'g1', 'g1', 'g3', 'g3']);
  });
  it('their first pack ever, then moved in the same week, or in a later one: the first', () => {
    expect(packOn([row('g1', '2026-12-28'), row('g3', '2026-12-30')], 'g3', '2026-12-27')).toBe('g1');
    expect(packOn([row('g1', '2026-12-21'), row('g3', '2026-12-30')], 'g3', '2026-12-20')).toBe('g1');
  });
  it('put right on the day itself: the pack that day ended with', () => {
    expect(packOn([...left, row('g1', '2026-12-28', '07'), row('g3', '2026-12-28', '08')], 'g3', '2026-12-27')).toBe('g3');
  });
  it('had a pack when the week began: no day of it changes', () => {
    const rows = [row('g2', PACK_HISTORY_EPOCH), row(null, '2026-12-28'), row('g1', '2026-12-30')];
    expect(['2026-12-20', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'].map((d) => packOn(rows, 'g1', d))).toEqual(['g2', 'g2', null, null, 'g1']);
  });
  it('whose week the club\'s is keeps its own rule: no pack when it began', () => {
    expect(noClubWeek({ is_academy: true, group_id: 'g1' }, [...left, row('g1', '2026-12-28')], '2026-12-27')).toBe(true);
  });
});
