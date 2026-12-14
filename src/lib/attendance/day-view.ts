/**
 * The coaches' attendance day view (task 255) over GET /api/attendance/checkins (#301):
 * who checked themselves in, beside the coach's own mark, for one day. Marking goes to the
 * existing PUT /api/attendance/presence. Pure.
 */
import { addDaysToDateStr } from '@/lib/utils';
import type { CheckinRowOut } from './checkin';

export interface DayView {
  date: string; weekStart: string; day: number; rows: CheckinRowOut[];
  checkedIn: number; needsConfirm: number; migrationPending?: boolean;
}

/** One step back / forward; never past today (a day that hasn't happened has nothing to mark). */
export function shiftDate(date: string, by: number, today: string): string {
  const next = addDaysToDateStr(date, by);
  return next > today ? today : next;
}

export type RowState = 'toConfirm' | 'present' | 'absent' | 'selfAbsent';

/** What the row says: checked in and not confirmed / confirmed / marked absent / marked absent though they checked in. */
export function rowState(r: CheckinRowOut): RowState {
  if (r.coachMark === true) return 'present';
  if (r.coachMark === false) return r.selfCheckedInAt ? 'selfAbsent' : 'absent';
  return 'toConfirm';
}

/** The bulk PUT that confirms every self check-in still waiting. Null when none waits. */
export function confirmAllBody(v: DayView): { weekStart: string; day: number; marks: Array<{ athleteId: string; present: true }> } | null {
  const marks = v.rows.filter((r) => r.needsConfirm && r.coachMark !== false).map((r) => ({ athleteId: r.athleteId, present: true as const }));
  return marks.length ? { weekStart: v.weekStart, day: v.day, marks } : null;
}

export function markBody(v: Pick<DayView, 'weekStart' | 'day'>, athleteId: string, present: boolean | null) {
  return { athleteId, weekStart: v.weekStart, day: v.day, present };
}

/** "07:12" Israel time of a check-in. */
export function hhmm(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}
