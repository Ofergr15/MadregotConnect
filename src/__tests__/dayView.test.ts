import { describe, it, expect } from 'vitest';
import { shiftDate, rowState, confirmAllBody, markBody, hhmm, type DayView } from '@/lib/attendance/day-view';
import type { CheckinRowOut } from '@/lib/attendance/checkin';

const row = (o: Partial<CheckinRowOut>): CheckinRowOut => ({
  athleteId: 'a1', name: 'Test', groupId: null, selfCheckedInAt: null, coachMark: null, needsConfirm: false, ...o,
});

describe('attendance day-view', () => {
  it('shiftDate steps back and forward but never past today', () => {
    expect(shiftDate('2026-12-10', -1, '2026-12-15')).toBe('2026-12-09');
    expect(shiftDate('2026-12-10', 1, '2026-12-15')).toBe('2026-12-11');
    expect(shiftDate('2026-12-15', 1, '2026-12-15')).toBe('2026-12-15');
  });

  it('rowState covers the four states', () => {
    expect(rowState(row({ coachMark: true }))).toBe('present');
    expect(rowState(row({ coachMark: false }))).toBe('absent');
    expect(rowState(row({ coachMark: false, selfCheckedInAt: '2026-12-15T05:00:00Z' }))).toBe('selfAbsent');
    expect(rowState(row({}))).toBe('toConfirm');
  });

  it('confirmAllBody only marks waiting check-ins, and is null when none wait', () => {
    const v: DayView = {
      date: '2026-12-15', weekStart: '2026-12-13', day: 2, checkedIn: 2, needsConfirm: 1,
      rows: [row({ athleteId: 'a', needsConfirm: true }), row({ athleteId: 'b', needsConfirm: true, coachMark: false }), row({ athleteId: 'c', coachMark: true })],
    };
    expect(confirmAllBody(v)).toEqual({ weekStart: '2026-12-13', day: 2, marks: [{ athleteId: 'a', present: true }] });
    expect(confirmAllBody({ ...v, rows: [row({ coachMark: true })] })).toBeNull();
  });

  it('markBody carries the day and the tri-state mark', () => {
    expect(markBody({ weekStart: '2026-12-13', day: 2 }, 'a1', null)).toEqual({ athleteId: 'a1', weekStart: '2026-12-13', day: 2, present: null });
  });

  it('hhmm renders Israel time', () => {
    expect(hhmm('2026-12-15T05:12:00Z')).toBe('07:12');
    expect(hhmm('2026-07-15T05:12:00Z')).toBe('08:12');
  });
});
