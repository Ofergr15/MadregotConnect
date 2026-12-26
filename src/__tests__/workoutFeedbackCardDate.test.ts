import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { feedbackCardDate, runDate, sentDate } from '@/app/(app)/dashboard/workout-feedback/feedback-dates';

// The coach's workout-feedback card printed a run's date with
// `new Date(startTime).toLocaleDateString('he-IL', ...)`. start_time is the athlete's wall clock
// stored as UTC parts (CLAUDE.md), so in an Israel browser a 22:30 run moved to the next day, and
// Garmin's offsetless form was read as local time as well. Setting process.env.TZ puts this file
// in the forked pool (vitest.pools.ts), which makes the viewer's zone real.
const ZONES = ['UTC', 'Asia/Jerusalem', 'America/Los_Angeles', 'Pacific/Kiritimati'];

/** The day + short month in Hebrew for a calendar day, built without any timezone in play. */
const heDay = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const shapes = (day: string, time: string) => [
  `${day}T${time}+00:00`,
  `${day}T${time}Z`,
  `${day}T${time}`,
  `${day} ${time}`,
];

const originalTz = process.env.TZ;
const restoreTz = () => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
};

describe.each(ZONES)('feedback card date viewed from %s', (zone) => {
  beforeAll(() => { process.env.TZ = zone; });
  afterAll(restoreTz);

  it('a 22:30 run stays on its own day, in every shape start_time arrives in', () => {
    for (const form of shapes('2026-11-27', '22:30:00')) {
      expect(runDate(form), form).toBe(heDay(2026, 11, 27));
      expect(feedbackCardDate({ startTime: form, createdAt: '2026-11-28T08:00:00Z' }), form).toBe(heDay(2026, 11, 27));
    }
  });

  it('a run just after midnight is not pulled back to yesterday', () => {
    for (const form of shapes('2026-11-27', '00:05:00')) {
      expect(runDate(form), form).toBe(heDay(2026, 11, 27));
    }
  });

  it('with no run, the card falls back to when it was sent, on Israel\'s clock', () => {
    // 22:30 UTC on the 27th is already 00:30 on the 28th in Israel.
    expect(feedbackCardDate({ startTime: null, createdAt: '2026-11-27T22:30:00Z' })).toBe(heDay(2026, 11, 28));
    expect(sentDate('2026-11-27T22:30:00Z')).toBe(heDay(2026, 11, 28));
    expect(feedbackCardDate({ startTime: null, createdAt: null })).toBe('');
  });
});

describe('workout-feedback page dates', () => {
  const src = readFileSync('src/app/(app)/dashboard/workout-feedback/page.tsx', 'utf8');

  it('never reads a date with new Date() itself', () => {
    expect(src).not.toMatch(/new Date\(/);
    expect(src).not.toMatch(/toLocaleDateString/);
  });

  it('prints every date through the one shape', () => {
    expect(src).toMatch(/feedbackCardDate\(it\)/);
    expect(src).toMatch(/runDate\(m\.startTime\)/);
    expect(runDate('2026-11-27T10:00:00Z')).toBe(sentDate('2026-11-27T10:00:00Z'));
  });
});
