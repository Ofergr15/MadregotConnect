import { afterEach, describe, expect, it } from 'vitest';
import {
  activityWeekOfPlanWeek, activityWeekStart, addDaysToDateStr, planWeekStartOf, SUNDAY_WEEK,
} from '@/lib/utils';

/**
 * The exact edges of the two week anchors: the last and first millisecond of a week, on both
 * sides of both Israel DST switches, in every process timezone the code can run in.
 *
 * Israel DST 2026: starts Fri 2026-03-27 02:00 (+2 -> +3), ends Sun 2026-10-25 02:00 (+3 -> +2),
 * so the autumn switch falls two hours into a new plan week.
 */
const originalTZ = process.env.TZ;
// Assigning undefined would store the string "undefined", so an unset TZ has to be deleted.
const restoreTZ = () => {
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
};
afterEach(restoreTZ);

const ZONES = ['UTC', 'Asia/Jerusalem', 'America/Los_Angeles', 'Pacific/Kiritimati'];
function inEveryZone(check: (tz: string) => void) {
  for (const tz of ZONES) {
    process.env.TZ = tz;
    check(tz);
  }
}

const DAY = 86_400_000;
const utcKey = (t: number) => new Date(t).toISOString().slice(0, 10);
/** Every date of 2026–2028: six Israel DST switches, two year ends and a leap day. */
const everyDay = Array.from(
  { length: (Date.UTC(2029, 0, 1) - Date.UTC(2026, 0, 1)) / DAY },
  (_, i) => Date.UTC(2026, 0, 1) + i * DAY,
);

it('switching process.env.TZ really moves Date (or the zone loops below prove nothing)', () => {
  const offsets = new Set<number>();
  inEveryZone(() => offsets.add(new Date('2026-08-30T12:00:00Z').getTimezoneOffset()));
  expect(offsets.size).toBe(ZONES.length);
});

describe('planWeekStartOf at Saturday midnight in Israel', () => {
  // [name, first instant of the new week, the Sunday it opens, the Sunday it closes]
  const rollovers: Array<[string, string, string, string]> = [
    ['summer time', '2026-08-29T21:00:00.000Z', '2026-08-30', '2026-08-23'],
    ['winter time', '2026-11-21T22:00:00.000Z', '2026-11-22', '2026-11-15'],
    ['the last Saturday before the spring switch', '2026-03-21T22:00:00.000Z', '2026-03-22', '2026-03-15'],
    ['the Saturday after the spring switch', '2026-03-28T21:00:00.000Z', '2026-03-29', '2026-03-22'],
    ['the night of the autumn switch', '2026-10-24T21:00:00.000Z', '2026-10-25', '2026-10-18'],
    ['the Saturday after the autumn switch', '2026-10-31T22:00:00.000Z', '2026-11-01', '2026-10-25'],
    ['a week that straddles the year end', '2027-01-02T22:00:00.000Z', '2027-01-03', '2026-12-27'],
  ];

  it.each(rollovers)('rolls over on the millisecond: %s', (_name, iso, opens, closes) => {
    const midnight = new Date(iso);
    const justBefore = new Date(midnight.getTime() - 1);
    inEveryZone((tz) => {
      expect(planWeekStartOf(midnight), tz).toBe(opens);
      expect(planWeekStartOf(justBefore), tz).toBe(closes);
      // An ISO string is the same instant as the Date.
      expect(planWeekStartOf(iso), tz).toBe(opens);
      expect(planWeekStartOf(justBefore.toISOString()), tz).toBe(closes);
    });
  });

  it('does not roll forward at Saturday 20:00 — only the dashboard preview does', () => {
    expect(planWeekStartOf('2026-08-29T20:00:00+03:00')).toBe('2026-08-23');
    expect(planWeekStartOf('2026-08-29T23:59:59+03:00')).toBe('2026-08-23');
  });

  it('keeps both passes of the repeated autumn hour in the new week', () => {
    inEveryZone((tz) => {
      expect(planWeekStartOf('2026-10-25T01:30:00+03:00'), tz).toBe('2026-10-25');
      expect(planWeekStartOf('2026-10-25T01:30:00+02:00'), tz).toBe('2026-10-25');
    });
  });

  it('keeps both sides of the skipped spring hour in the same week', () => {
    const jump = Date.parse('2026-03-27T00:00:00Z'); // 02:00 IST becomes 03:00 IDT
    inEveryZone((tz) => {
      expect(planWeekStartOf(new Date(jump - 1)), tz).toBe('2026-03-22');
      expect(planWeekStartOf(new Date(jump)), tz).toBe('2026-03-22');
    });
  });

  it('names the Sunday of every bare date, in any zone', () => {
    inEveryZone((tz) => {
      const wrong = everyDay.filter(
        (t) => planWeekStartOf(utcKey(t)) !== utcKey(t - new Date(t).getUTCDay() * DAY),
      );
      expect(wrong.map(utcKey), tz).toEqual([]);
    });
  });

  it('does not mutate the Date it is given', () => {
    const d = new Date('2026-10-24T21:30:00Z');
    planWeekStartOf(d);
    expect(d.toISOString()).toBe('2026-10-24T21:30:00.000Z');
  });
});

describe('activityWeekStart at the week edges', () => {
  it('rolls over at Sunday midnight, not Saturday midnight', () => {
    inEveryZone((tz) => {
      expect(activityWeekStart('2026-08-29T23:59:59+00:00'), tz).toBe('2026-08-24'); // Sat night
      expect(activityWeekStart('2026-08-30T00:00:00+00:00'), tz).toBe('2026-08-24'); // Sun
      expect(activityWeekStart('2026-08-30T23:59:59+00:00'), tz).toBe('2026-08-24'); // Sun night
      expect(activityWeekStart('2026-08-31T00:00:00+00:00'), tz).toBe('2026-08-31'); // Mon
    });
  });

  it('rolls over at Saturday midnight for a member who picked a Sunday week', () => {
    inEveryZone((tz) => {
      expect(activityWeekStart('2026-08-29T23:59:59+00:00', SUNDAY_WEEK), tz).toBe('2026-08-23');
      expect(activityWeekStart('2026-08-30T00:00:00+00:00', SUNDAY_WEEK), tz).toBe('2026-08-30');
    });
  });

  it("reads Garmin's raw local string as a wall clock on the DST dates too", () => {
    // 02:30 on 27.3 never happens on an Israeli clock and 01:30 on 25.10 happens twice. A wall
    // clock stored as UTC has neither problem, as long as nothing parses it in the local zone.
    inEveryZone((tz) => {
      expect(activityWeekStart('2026-03-27 02:30:00'), tz).toBe('2026-03-23');
      expect(activityWeekStart('2026-10-25 01:30:00'), tz).toBe('2026-10-19');
      expect(activityWeekStart('2026-10-25 23:59:59'), tz).toBe('2026-10-19');
      expect(activityWeekStart('2026-10-26 00:00:00'), tz).toBe('2026-10-26');
    });
  });

  it('crosses the year end and a leap day', () => {
    expect(activityWeekStart('2027-01-03T23:30:00+00:00')).toBe('2026-12-28'); // Sunday
    expect(activityWeekStart('2027-01-04T00:30:00+00:00')).toBe('2027-01-04'); // Monday
    expect(activityWeekStart('2028-03-01T06:00:00+00:00')).toBe('2028-02-28'); // over 29.2
  });

  it('names the Monday for the first and last second of every date, in any zone', () => {
    inEveryZone((tz) => {
      const wrong = everyDay.filter((t) => {
        const monday = utcKey(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY);
        return activityWeekStart(`${utcKey(t)} 00:00:00`) !== monday
          || activityWeekStart(`${utcKey(t)}T23:59:59+00:00`) !== monday;
      });
      expect(wrong.map(utcKey), tz).toEqual([]);
    });
  });
});

describe('activityWeekOfPlanWeek', () => {
  it('is the Monday inside the plan week across DST, the year end and a leap day', () => {
    inEveryZone((tz) => {
      expect(activityWeekOfPlanWeek('2026-03-22'), tz).toBe('2026-03-23'); // spring switch inside
      expect(activityWeekOfPlanWeek('2026-10-25'), tz).toBe('2026-10-26'); // autumn switch on its Sunday
      expect(activityWeekOfPlanWeek('2026-12-27'), tz).toBe('2026-12-28');
      expect(activityWeekOfPlanWeek('2028-02-27'), tz).toBe('2028-02-28');
    });
  });

  it('is the day after every Sunday, in any zone', () => {
    const sundays = everyDay.filter((t) => new Date(t).getUTCDay() === 0);
    inEveryZone((tz) => {
      const wrong = sundays.filter((t) => activityWeekOfPlanWeek(utcKey(t)) !== utcKey(t + DAY));
      expect(wrong.map(utcKey), tz).toEqual([]);
    });
  });

  it('ignores a time appended to the week start', () => {
    inEveryZone((tz) => {
      expect(activityWeekOfPlanWeek('2026-10-25T00:00:00+00:00'), tz).toBe('2026-10-26');
    });
  });

  it.each(['2026-03-22', '2026-08-23', '2026-10-25', '2026-12-27'])(
    'matches the runs of plan week %s from Monday to the Sunday after it',
    (planWeek) => {
      const kmWeek = activityWeekOfPlanWeek(planWeek);
      const matches = (offset: number) =>
        activityWeekStart(`${addDaysToDateStr(planWeek, offset)} 23:30:00`) === kmWeek;
      // The plan week's own Sunday is the one day that counts toward the week before.
      expect([0, 1, 2, 3, 4, 5, 6, 7, 8].filter(matches)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    },
  );

  it('splits on a Saturday night run: the plan week closes, the activity week runs one more day', () => {
    const saturdayNight = new Date('2026-10-24T23:30:00+03:00');
    const anHourLater = new Date('2026-10-25T00:30:00+03:00');
    const kmWeek = activityWeekOfPlanWeek(planWeekStartOf(saturdayNight));
    expect(kmWeek).toBe('2026-10-19');
    expect(activityWeekStart('2026-10-24 23:30:00')).toBe(kmWeek);
    // After midnight the plan side has moved on, while the run still belongs to the old km week.
    expect(activityWeekOfPlanWeek(planWeekStartOf(anHourLater))).toBe('2026-10-26');
    expect(activityWeekStart('2026-10-25 00:30:00')).toBe(kmWeek);
  });
});
