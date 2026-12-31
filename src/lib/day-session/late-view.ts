import { israelNow, israelToday } from '@/lib/utils';
import { LATE_NOTE_MAX, type LateForClient } from '@/lib/day-session/model';

// The web "coach is late" (coach_late), WEB-GAPS #5: the pure half of the coach's control on
// the day-session list and of the runners' feed banner. Mirrors native CoachLate/CoachLateModel
// (CoachLateMath): five chips, 10 by default, the new start is ALWAYS the session's own start
// plus the delay, and the banner shows only for today's notice until that new start.

export const LATE_CHIPS = [5, 10, 15, 20, 30] as const;
export const LATE_DEFAULT = 10;

/** "18:30" → 1110; null when not HH:MM. */
export function clockMinutes(hhmm: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '');
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function clockText(total: number): string {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** The new start: original + minutes; null when unreadable or past midnight. */
export function lateStartsAt(original: string | null | undefined, minutes: number): string | null {
  const o = clockMinutes(original);
  if (o === null || minutes < 0) return null;
  const t = o + minutes;
  return t < 24 * 60 ? clockText(t) : null;
}

/** The runner's banner: today's notice only, and only until the session's delayed start. */
export function lateBannerVisible(
  late: Pick<LateForClient, 'date' | 'minutes' | 'originalStartsAt'> | null | undefined,
  today: string,
  nowMinutes: number,
): boolean {
  if (!late || late.date !== today || !(late.minutes > 0)) return false;
  const start = clockMinutes(lateStartsAt(late.originalStartsAt, late.minutes));
  return start !== null && nowMinutes < start;
}

/** Israel's today and wall-clock minutes, for the banner rule. */
export function israelClock(now: Date = new Date()): { today: string; minutes: number } {
  const { hour, minute } = israelNow(now);
  return { today: israelToday(now), minutes: hour * 60 + minute };
}

/** POST /api/day-session/late's body (the route validates it again, readLateInput). */
export function lateBody(date: string, minutes: number, note: string): { date: string; minutes: number; note: string | null } {
  const n = note.trim().slice(0, LATE_NOTE_MAX);
  return { date, minutes, note: n || null };
}

/**
 * Show the coach's control on this session box? Today's, published, with a start time — the
 * route stores a notice on any session from today on, but the push and banner only make sense
 * for a session on the feed today, which is where native draws it too.
 */
export function lateControlFor(s: { date: string; publishedAt: string | null; startTime: string | null }, today: string): boolean {
  return s.date === today && !!s.publishedAt && clockMinutes(s.startTime) !== null;
}
