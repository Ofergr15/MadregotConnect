import { addDaysToDateStr, planWeekStartOf } from '@/lib/utils';

/**
 * Member self check-in (task 189, migration 352). Pure helpers for the routes
 * /api/attendance/checkin (member) and /api/attendance/checkins (staff).
 */

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(v: unknown): v is string {
  return typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
}

/** A calendar date → practice_presence's key (the Sunday plan week + day 0..6). */
export function presenceKeyOf(date: string): { weekStart: string; day: number } {
  const weekStart = planWeekStartOf(date);
  for (let day = 0; day < 7; day += 1) if (addDaysToDateStr(weekStart, day) === date) return { weekStart, day };
  return { weekStart, day: 0 };
}

export interface CheckinIn { athlete_id: string; group_id: string | null; checked_in_at: string }
export interface PresenceIn { athlete_id: string; present: boolean; group_label: string | null; marked_at: string }

export interface CheckinRowOut {
  athleteId: string;
  name: string | null;
  groupId: string | null;
  /** When the member checked themselves in; null when only the coach marked them. */
  selfCheckedInAt: string | null;
  /** The coach's mark for that day: true/false, or null when not marked yet. */
  coachMark: boolean | null;
  /** Checked in but the coach has not confirmed (or marked absent): the coach's to-do. */
  needsConfirm: boolean;
}

/** Self check-ins and coach marks for one day, merged per athlete, unconfirmed first. */
export function mergeDay(checkins: CheckinIn[], presence: PresenceIn[], names: Map<string, string>): CheckinRowOut[] {
  const out = new Map<string, CheckinRowOut>();
  for (const c of checkins) {
    out.set(c.athlete_id, { athleteId: c.athlete_id, name: names.get(c.athlete_id) ?? null, groupId: c.group_id, selfCheckedInAt: c.checked_in_at, coachMark: null, needsConfirm: true });
  }
  for (const p of presence) {
    const row = out.get(p.athlete_id) ?? { athleteId: p.athlete_id, name: names.get(p.athlete_id) ?? null, groupId: null, selfCheckedInAt: null, coachMark: null, needsConfirm: false };
    row.coachMark = p.present;
    row.needsConfirm = !!row.selfCheckedInAt && p.present !== true;
    out.set(p.athlete_id, row);
  }
  return [...out.values()].sort((a, b) => Number(b.needsConfirm) - Number(a.needsConfirm) || (a.name ?? '').localeCompare(b.name ?? '', 'he'));
}
