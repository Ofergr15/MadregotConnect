import { describe, expect, it } from 'vitest';
import {
  DOUBLE_EVENING_HOUR, EVENING_LOOKAHEAD_HOUR, pickNextSession,
} from '@/lib/plans/next-session';
import { addDaysToDateStr, israelNow } from '@/lib/utils';

/**
 * The edges of the feed box's clock that nextSession.test.ts does not walk:
 * the exact 20:00 line on Israel time (from a real instant, in both IST and IDT),
 * a viewer with no plan at all, and the Saturday-night rollover into the new
 * plan week (Sunday), where tomorrow's key crosses a week, a month and a year.
 */

type Sess = { kmMin: number; id: string };
const S = (id: string, kmMin = 10): Sess => ({ id, kmMin });

const pickAt = (
  plan: Record<string, Sess[]>,
  todayKey: string,
  hour: number,
  runsKmByDate: Record<string, number[]> = {},
) => pickNextSession({
  sessionsFor: (key) => plan[key] || [],
  todayKey,
  // The caller's own derivation (NextSessionCard): tomorrow is today + 1.
  tomorrowKey: addDaysToDateStr(todayKey, 1),
  hour,
  runsKmByDate,
});

describe('the 20:00 line, on Israel time', () => {
  const TODAY = '2026-12-16'; // a Wednesday, IST (UTC+2)
  const TOMORROW = '2026-12-17';
  const plan = { [TODAY]: [S('wed')], [TOMORROW]: [S('thu')] };

  it('19:59 Israel still names today', () => {
    const hour = israelNow(new Date('2026-12-16T17:59:00Z')).hour;
    expect(hour).toBe(19);
    const next = pickAt(plan, TODAY, hour);
    expect(next?.session.id).toBe('wed');
    expect(next?.isToday).toBe(true);
  });

  it('20:00 Israel names tomorrow', () => {
    const hour = israelNow(new Date('2026-12-16T18:00:00Z')).hour;
    expect(hour).toBe(EVENING_LOOKAHEAD_HOUR);
    const next = pickAt(plan, TODAY, hour);
    expect(next?.session.id).toBe('thu');
    expect(next?.date).toBe(TOMORROW);
    expect(next?.isToday).toBe(false);
  });

  it('uses Israel summer time too (IDT, UTC+3)', () => {
    // 17:00Z is 20:00 in Tel Aviv in September, but only 19:00 in winter.
    expect(israelNow(new Date('2026-09-15T17:00:00Z')).hour).toBe(20);
    expect(israelNow(new Date('2026-12-16T17:00:00Z')).hour).toBe(19);
  });

  it('23:59 is still "tomorrow"; just after midnight the same session is "today"', () => {
    expect(pickAt(plan, TODAY, 23)?.session.id).toBe('thu');
    // 00:30 Israel = 22:30Z the previous UTC day; hour must read 0, not 24.
    const hour = israelNow(new Date('2026-12-16T22:30:00Z')).hour;
    expect(hour).toBe(0);
    const next = pickAt(plan, TOMORROW, hour);
    expect(next?.session.id).toBe('thu');
    expect(next?.isToday).toBe(true);
  });

  it('a run logged before 20:00 does not change what 20:00 shows', () => {
    const runs = { [TODAY]: [10.4] };
    expect(pickAt(plan, TODAY, 19, runs)).toBeNull();
    expect(pickAt(plan, TODAY, 20, runs)?.session.id).toBe('thu');
  });

  it('a double day before 20:00 shows the evening half, from 20:00 tomorrow with no chip', () => {
    const dbl = { [TODAY]: [S('am'), S('pm', 8)], [TOMORROW]: [S('thu')] };
    const before = pickAt(dbl, TODAY, EVENING_LOOKAHEAD_HOUR - 1);
    expect(before?.session.id).toBe('pm');
    expect(before?.tomorrow?.session.id).toBe('thu');
    const after = pickAt(dbl, TODAY, EVENING_LOOKAHEAD_HOUR);
    expect(after?.session.id).toBe('thu');
    expect(after?.tomorrow).toBeUndefined();
  });
});

describe('no plan', () => {
  const TODAY = '2026-12-16';
  const none = () => [] as Sess[];

  it.each([0, 6, DOUBLE_EVENING_HOUR, 19, EVENING_LOOKAHEAD_HOUR, 23])(
    'renders nothing at %i:00',
    (hour) => {
      expect(pickNextSession({
        sessionsFor: none, todayKey: TODAY, tomorrowKey: addDaysToDateStr(TODAY, 1),
        hour, runsKmByDate: {},
      })).toBeNull();
    },
  );

  it('renders nothing even with runs logged (an athlete running off-plan)', () => {
    expect(pickAt({}, TODAY, 9, { [TODAY]: [12] })).toBeNull();
    expect(pickAt({}, TODAY, 21, { [TODAY]: [12] })).toBeNull();
  });

  it('only asks the lookup for today and tomorrow', () => {
    const asked = new Set<string>();
    for (const hour of [9, 13, 21]) {
      pickNextSession({
        sessionsFor: (k) => { asked.add(k); return []; },
        todayKey: TODAY, tomorrowKey: addDaysToDateStr(TODAY, 1), hour, runsKmByDate: {},
      });
    }
    expect([...asked].sort()).toEqual([TODAY, '2026-12-17']);
  });
});

describe('Saturday rollover into the new plan week', () => {
  const FRI = '2026-12-18';
  const SAT = '2026-12-19';
  const SUN = '2026-12-20'; // plan weeks start on Sunday

  it('the caller derives Sunday as tomorrow from Saturday', () => {
    expect(addDaysToDateStr(SAT, 1)).toBe(SUN);
    expect(new Date(`${SAT}T12:00:00`).getDay()).toBe(6);
    expect(new Date(`${SUN}T12:00:00`).getDay()).toBe(0);
  });

  it("Saturday 20:00 names Sunday's first session — the new week's opener", () => {
    const plan = { [SAT]: [S('long', 20)], [SUN]: [S('sun-am'), S('sun-pm', 6)] };
    const next = pickAt(plan, SAT, EVENING_LOOKAHEAD_HOUR);
    expect(next?.date).toBe(SUN);
    expect(next?.session.id).toBe('sun-am');
    expect(next?.index).toBe(1);
    expect(next?.total).toBe(2);
  });

  it('Saturday before 20:00 with the long run done shows nothing (not Sunday yet)', () => {
    const plan = { [SAT]: [S('long', 20)], [SUN]: [S('sun')] };
    expect(pickAt(plan, SAT, 19, { [SAT]: [21.3] })).toBeNull();
  });

  it('Saturday rest after 20:00 with nothing in the new week yet: nothing', () => {
    // The new week not yet published looks exactly like a rest Sunday.
    expect(pickAt({ [FRI]: [S('fri')] }, SAT, 21)).toBeNull();
  });

  it('Friday 20:00 into a rest Saturday falls back to a Friday session still owed', () => {
    const next = pickAt({ [FRI]: [S('fri')], [SUN]: [S('sun')] }, FRI, 21);
    expect(next?.date).toBe(FRI);
    expect(next?.isToday).toBe(true);
  });

  it('Friday 20:00 with Friday done and Saturday rest does not skip ahead to Sunday', () => {
    const plan = { [FRI]: [S('fri')], [SUN]: [S('sun')] };
    expect(pickAt(plan, FRI, 21, { [FRI]: [10.2] })).toBeNull();
  });

  it('a Saturday double past noon carries Sunday as the tomorrow chip', () => {
    const plan = { [SAT]: [S('am'), S('pm', 8)], [SUN]: [S('sun')] };
    const next = pickAt(plan, SAT, 13);
    expect(next?.session.id).toBe('pm');
    expect(next?.tomorrow).toEqual({ date: SUN, session: S('sun') });
  });

  it('rolls over a month and a year end the same way', () => {
    const NYE = '2026-12-31';
    const JAN1 = '2027-01-01';
    expect(addDaysToDateStr(NYE, 1)).toBe(JAN1);
    const next = pickAt({ [JAN1]: [S('ny')] }, NYE, 20);
    expect(next?.date).toBe(JAN1);
    expect(next?.session.id).toBe('ny');
  });

  it("hands back the caller's own session object, not a copy", () => {
    const sun = S('sun');
    const next = pickAt({ [SUN]: [sun] }, SAT, 20);
    expect(next?.session).toBe(sun);
  });
});
