import { describe, expect, it } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { alreadyTold, countStreak, dataSince, isRequiredRun, streakTag, toldDays, type StreakInput } from '@/lib/academy/missed-streak';
import { DEFAULT_ACADEMY_SETTINGS, normalizeSettings } from '@/lib/academy/settings';
import { missedStreakCopy } from '@/lib/notifications/copy';

/** Row 40: planned runs missed in a row. Thursday 2026-12-24; the plan week began on Sunday the 20th. */
const TODAY = '2026-12-24';
const miss = (...days: string[]) => days.map((d) => ({ date: `2026-12-${d}`, completed: false }));
const count = (o: Partial<StreakInput>) => countStreak({ today: TODAY, planned: [], runDays: [], ...o });
const w = (name: string, more: object = {}) => ({ dayOfWeek: 1, name, description: '', steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 1800 }], ...more }) as unknown as ParsedWorkout;

describe('what is counted', () => {
  it('three required runs whose day has ended', () => {
    expect(count({ planned: miss('20', '22', '23') })).toEqual({ count: 3, first: '2026-12-20', last: '2026-12-23', lastRun: null });
  });
  it("today's workout is not missed yet, and tomorrow's neither", () => {
    expect(count({ planned: miss('22', '24', '25') }).count).toBe(1);
  });
  it('two runs on one day are one, and one of them done is a day that was run', () => {
    expect(count({ planned: miss('22', '22', '23') }).count).toBe(2);
    expect(count({ planned: [...miss('22', '23'), { date: '2026-12-22', completed: true }] }).count).toBe(1);
  });
  it('any run closes the streak: another day, unplanned, today', () => {
    expect(count({ planned: miss('20', '22', '23'), runDays: ['2026-12-21'] })).toMatchObject({ count: 2, first: '2026-12-22', lastRun: '2026-12-21' });
    expect(count({ planned: miss('20', '22', '23'), runDays: [TODAY] }).count).toBe(0);
  });
  it('a workout done by a run of an earlier day is not missed', () => {
    expect(count({ planned: [...miss('22'), { date: '2026-12-23', completed: true }], runDays: ['2026-12-21'] }).count).toBe(1);
  });
  it('nothing before the day of return', () => {
    expect(count({ planned: miss('14', '16', '20', '22', '23'), since: '2026-12-22' }).count).toBe(2);
  });
  it('a race week and the week after it stop the count and do not reset it', () => {
    const planned = miss('01', '08', '15', '22');
    expect(count({ planned, races: ['2026-12-11'] })).toMatchObject({ count: 2, first: '2026-12-01', last: '2026-12-22' });
  });
  it('a week with no plan only stops the count', () => {
    expect(count({ planned: miss('01', '03', '22') }).count).toBe(3);
  });
});

describe('what the plan required', () => {
  it.each<[string, ParsedWorkout, boolean]>([
    ['a run', w('ריצה קלה'), true],
    ['a session with no sport in its name', w('אינטרוולים'), true],
    ['optional', w('ריצה קלה', { optional: true }), false],
    ['strength', w('אימון כוח'), false],
    ['rest', w('מנוחה', { steps: [] }), false],
    ['a ride', w('רכיבה על אופניים'), false],
    ['a swim', w('שחייה'), false],
    ['a run beside strength', w('ריצה + כוח'), true],
  ])('%s', (_n, workout, required) => expect(isRequiredRun(workout)).toBe(required));
});

describe('do we know', () => {
  const garmin = (at: string | null) => ({ has_garmin: true, has_strava: false, garmin_last_sync_at: at });
  it('a sync after the last missed day ended', () => {
    expect(dataSince(garmin('2026-12-24T06:12:00Z'), false, '2026-12-23')).toEqual({ known: true, lastSyncAt: '2026-12-24T06:12:00Z' });
  });
  it('a sync on the missed day itself is not enough, by the Israel date', () => {
    expect(dataSince(garmin('2026-12-23T21:30:00Z'), false, '2026-12-23')).toEqual({ known: false, why: { kind: 'stopped', since: '2026-12-23' } });
    expect(dataSince(garmin('2026-12-23T22:30:00Z'), false, '2026-12-23').known).toBe(true);
  });
  it('a fresh Garmin beside an old Strava is enough', () => {
    expect(dataSince({ has_garmin: true, has_strava: true, garmin_last_sync_at: '2026-12-24T08:00:00Z', strava_last_sync_at: '2026-12-10T08:00:00Z' }, false, '2026-12-23').known).toBe(true);
  });
  it('a Garmin that stopped, or never answered, beside a fresh Strava: not known', () => {
    const both = (garmin_last_sync_at: string | null) => dataSince({ has_garmin: true, has_strava: true, garmin_last_sync_at, strava_last_sync_at: '2026-12-24T08:00:00Z' }, false, '2026-12-23');
    expect(both('2026-12-19T08:00:00Z')).toEqual({ known: false, why: { kind: 'stopped', since: '2026-12-19' } });
    expect(both(null)).toEqual({ known: false, why: { kind: 'unknown' } });
  });
  it('an Apple Watch beside an old Garmin account that still answers: not known', () => {
    expect(dataSince(garmin('2026-12-24T06:12:00Z'), true, '2026-12-23')).toEqual({ known: false, why: { kind: 'unknown' } });
  });
  it('a time left from a source that is not connected any more says nothing', () => {
    expect(dataSince({ has_garmin: false, has_strava: false, garmin_last_sync_at: '2026-12-24T08:00:00Z' }, false, '2026-12-23')).toEqual({ known: false, why: { kind: 'notConnected' } });
  });
  it('Apple Watch alone, or never stamped: not known, and never "no watch"', () => {
    expect(dataSince({}, true, '2026-12-23')).toEqual({ known: false, why: { kind: 'unknown' } });
    expect(dataSince(garmin(null), false, '2026-12-23')).toEqual({ known: false, why: { kind: 'unknown' } });
  });
});

describe('each streak is told once', () => {
  it('the last day a coach was told, out of the ledger', () => {
    const tags = [streakTag('c', 'a', '2026-12-01', '2026-12-08'), streakTag('c', 'a', '2026-12-15', '2026-12-20'), 'bday:x'].map((t) => `#ledger:${t}`);
    expect([...toldDays(tags)]).toEqual([['c:a', '2026-12-20']]);
  });
  it('a late sync, an edited plan or the window moving on is the same streak', () => {
    expect(alreadyTold('2026-12-20', { lastRun: '2026-12-17', since: null })).toBe(true);
    expect(alreadyTold('2026-11-10', { lastRun: null, since: null })).toBe(true);
  });
  it('a run or a return after it was told begins a new one', () => {
    expect(alreadyTold('2026-12-10', { lastRun: '2026-12-10', since: null })).toBe(false);
    expect(alreadyTold('2026-12-10', { lastRun: '2026-12-01', since: '2026-12-12' })).toBe(false);
    expect(alreadyTold(undefined, { lastRun: null, since: null })).toBe(false);
  });
});

describe('the setting', () => {
  it('is off, at 3, until somebody chose', () => {
    expect(DEFAULT_ACADEMY_SETTINGS.missedStreak).toEqual({ on: false, count: 3 });
    expect(normalizeSettings({}).missedStreak).toEqual({ on: false, count: 3 });
    expect(normalizeSettings({ missedStreak: { on: 'true', count: 9 } }).missedStreak).toEqual({ on: false, count: 3 });
    expect(normalizeSettings({ missedStreak: { on: true, count: 2 } }).missedStreak).toEqual({ on: true, count: 2 });
  });
  it('the message has a count and no name', () => {
    expect(missedStreakCopy('he', { threshold: 3, added: 2 })).toEqual({ title: 'אימונים ברצף שלא בוצעו', body: '3 או יותר ברצף · מתאמנים שנוספו היום: 2' });
    expect(missedStreakCopy('en', { threshold: 3, added: 1 }).body).toBe('3 or more in a row · New today: 1');
  });
});
