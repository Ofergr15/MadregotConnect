import { describe, expect, it } from 'vitest';
import { goalRaceBlock, lastWeekWindow, weekWatchBlock, type WatchBody } from '@/lib/feed/top';
import { GOAL_RACE } from '@/lib/goal-race';

// The server-side twins of the PWA feed's top cards (GET /api/feed/top). Synthetic data only.

const NOW = Date.parse('2026-03-10T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

const watch = (over: Partial<WatchBody> = {}, missing: Partial<NonNullable<WatchBody['missing']>> | null = {}): WatchBody => ({
  garminConnected: true,
  weekStartDate: '2026-03-08',
  onWatch: ['2026-03-09'],
  days: { '2026-03-09': { sentAt: hoursAgo(2) } },
  missing: missing === null ? null : { expected: ['2026-03-09'], missing: [], reason: null, fixable: false, ...missing },
  ...over,
});

describe('weekWatchBlock', () => {
  it('draws nothing without a watch body, on Apple, or when the server sent no "missing" block', () => {
    expect(weekWatchBlock(null, NOW)).toBeNull();
    expect(weekWatchBlock(watch({ provider: 'apple' }), NOW)).toBeNull();
    expect(weekWatchBlock(watch({}, null), NOW)).toBeNull();
  });

  it('draws nothing when no session was expected on the watch', () => {
    expect(weekWatchBlock(watch({}, { expected: [] }), NOW)).toBeNull();
  });

  it('is the red card whenever a day is missing, with the reason and the fix flag', () => {
    const b = weekWatchBlock(watch({}, { expected: ['a', 'b'], missing: ['b'], reason: 'failed', fixable: true }), NOW);
    expect(b).toMatchObject({ status: 'missing', missing: ['b'], reason: 'failed', fixable: true, latestSentAt: null, weekStartDate: '2026-03-08' });
  });

  it('is the green card for a fully delivered send made under 36 h ago, carrying the newest send', () => {
    const days = { x: { sentAt: hoursAgo(30) }, y: { sentAt: hoursAgo(3) } };
    const b = weekWatchBlock(watch({ days }), NOW);
    expect(b?.status).toBe('allSent');
    expect(b?.latestSentAt).toBe(days.y.sentAt);
  });

  it('lets a stale green card go at exactly 36 h, and has none without any send', () => {
    expect(weekWatchBlock(watch({ days: { x: { sentAt: hoursAgo(36) } } }), NOW)).toBeNull();
    expect(weekWatchBlock(watch({ days: { x: { sentAt: hoursAgo(35) } } }), NOW)?.status).toBe('allSent');
    expect(weekWatchBlock(watch({ days: {} }), NOW)).toBeNull();
    expect(weekWatchBlock(watch({ days: undefined }), NOW)).toBeNull();
  });
});

describe('lastWeekWindow', () => {
  it('opens Saturday 18:00 and names that Saturday', () => {
    expect(lastWeekWindow('2026-03-14', 6, 17)).toBeNull();
    expect(lastWeekWindow('2026-03-14', 6, 18)).toBe('2026-03-14');
  });

  it('stays open until Sunday 10:00, still naming the Saturday before', () => {
    expect(lastWeekWindow('2026-03-15', 0, 9)).toBe('2026-03-14');
    expect(lastWeekWindow('2026-03-15', 0, 10)).toBeNull();
  });

  it('is closed on the other days', () => {
    expect(lastWeekWindow('2026-03-11', 3, 20)).toBeNull();
  });
});

describe('goalRaceBlock', () => {
  const race = GOAL_RACE.date.getTime();

  it('counts whole days down to race day, with the date as a local YYYY-MM-DD', () => {
    const b = goalRaceBlock(race - 3.5 * 86_400_000);
    expect(b).toMatchObject({ nameKey: GOAL_RACE.nameKey, days: 3, totalWeeks: GOAL_RACE.totalWeeks });
    expect(b?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('keeps the banner through race day and drops it once the next day has begun', () => {
    expect(goalRaceBlock(race + 86_400_000)).not.toBeNull();
    expect(goalRaceBlock(race + 86_400_000 + 1)).toBeNull();
  });

  it('reports week 0 before the block starts and caps the week at the block length', () => {
    expect(goalRaceBlock(GOAL_RACE.blockStart.getTime() - 86_400_000)?.week).toBe(0);
    expect(goalRaceBlock(race)?.week).toBeLessThanOrEqual(GOAL_RACE.totalWeeks);
  });
});
