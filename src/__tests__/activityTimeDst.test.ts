import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activityLocalDateStr, formatActivityTime } from '@/lib/utils';

// `athlete_activities.start_time` is the athlete's wall clock stored as if it were UTC, so both
// helpers must hand the stored parts back untouched: in any viewer's timezone, and on the two
// nights a year when Israel's own clock jumps. Setting process.env.TZ puts this file in the
// forked pool (vitest.pools.ts), which is what makes the zone real.
const ZONES = ['UTC', 'Asia/Jerusalem', 'America/Los_Angeles', 'Pacific/Kiritimati'];

/** Every shape the column arrives in: PostgREST, ISO Z, and Garmin's two offsetless forms. */
const shapes = (day: string, time: string) => [
  `${day}T${time}+00:00`,
  `${day}T${time}Z`,
  `${day}T${time}`,
  `${day} ${time}`,
];

const CASES: Array<[name: string, day: string, time: string, shown: string]> = [
  ['a morning run', '2026-07-12', '06:01:40', '6:01'],
  ['a late run, already tomorrow if shifted by +3', '2026-07-12', '22:30:00', '22:30'],
  ['a run just after midnight, still yesterday if shifted west', '2026-07-12', '00:05:00', '0:05'],
  ['the last second of a year', '2026-12-31', '23:59:59', '23:59'],
  // Spring forward: Friday 27 March 2026, 02:00 -> 03:00.
  ['the evening before spring forward', '2026-03-26', '23:30:00', '23:30'],
  ['the last minute before spring forward', '2026-03-27', '01:59:00', '1:59'],
  ['the hour spring forward skips', '2026-03-27', '02:30:00', '2:30'],
  ['the first minute after spring forward', '2026-03-27', '03:00:00', '3:00'],
  ['the evening after spring forward', '2026-03-27', '23:30:00', '23:30'],
  // Fall back: Sunday 25 October 2026, 02:00 -> 01:00.
  ['the evening before fall back', '2026-10-24', '23:30:00', '23:30'],
  ['the hour fall back repeats', '2026-10-25', '01:30:00', '1:30'],
  ['the first minute after the repeated hour', '2026-10-25', '02:00:00', '2:00'],
  ['the evening after fall back', '2026-10-25', '23:30:00', '23:30'],
];

const originalTz = process.env.TZ;
const restoreTz = () => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
};

describe.each(ZONES)('activity wall clock viewed from %s', (zone) => {
  beforeAll(() => { process.env.TZ = zone; });
  afterAll(restoreTz);

  it.each(CASES)('keeps %s', (_name, day, time, shown) => {
    for (const form of shapes(day, time)) {
      expect(formatActivityTime(form), form).toBe(shown);
      expect(activityLocalDateStr(form), form).toBe(day);
    }
  });
});

describe('the DST nights the cases above rely on', () => {
  beforeAll(() => { process.env.TZ = 'Asia/Jerusalem'; });
  afterAll(restoreTz);

  // If the zone did not take, or the dates were wrong, the cases above would prove nothing.
  it('really are the nights Israel changes its clock', () => {
    const offsetHours = (iso: string) => -new Date(iso).getTimezoneOffset() / 60;
    expect(offsetHours('2026-03-26T23:59:00Z')).toBe(2);
    expect(offsetHours('2026-03-27T00:00:00Z')).toBe(3);
    expect(offsetHours('2026-10-24T22:59:00Z')).toBe(3);
    expect(offsetHours('2026-10-24T23:00:00Z')).toBe(2);
  });

  it('would move the hour, or the day, if read through local getters', () => {
    // The skipped hour has no local reading at all: an offsetless parse lands on 03:30.
    expect(new Date('2026-03-27T02:30:00').getHours()).toBe(3);
    expect(formatActivityTime('2026-03-27T02:30:00')).toBe('2:30');

    const lateRun = '2026-10-24T23:30:00+00:00';
    expect(new Date(lateRun).getDate()).toBe(25);
    expect(activityLocalDateStr(lateRun)).toBe('2026-10-24');
  });
});
