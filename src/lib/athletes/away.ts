import { normalizeAvailability, normalizeSetBy, type Availability } from '@/lib/coach/attention';
import { isCalendarDate } from '@/lib/calendar-date';
import { addDaysToDateStr } from '@/lib/utils';

/**
 * A BREAK WITH DATES (Ofer, 25.12): a runner says they are away (a trip, a light illness, a holiday), from when and
 * until when, and it ends by itself. An injury is not a break: only staff mark one and clear it.
 *
 * Kept with no new column: `availability` is 'paused' for the whole of it, and what kind and which days are in
 * `academy_pause_reason` (188), as one short JSON. That column was only ever read, by the academy hub. One row and one
 * write, so a break cannot be half saved. `availability` itself therefore says 'paused' also before the first day and
 * after the last one, and NOBODY READS IT STRAIGHT: `settled` below gives the row as it is today.
 *
 * The kind may say something about somebody's health. It goes to the runner, and to the staff who may see their pain
 * (lib/feedback/pain-server); everybody else is told of the break and its days, and not that there is a kind.
 */

export const BREAK_TYPES = ['trip', 'mild_illness', 'holiday', 'other'] as const;
export type BreakType = (typeof BREAK_TYPES)[number];

export interface Break {
  type: BreakType;
  /** The first day of it and the last one, both inside it. No last day: until they say they are back. */
  from: string;
  until: string | null;
  /** `availability_since` from before it: what the streaks are counted from until a break that has not begun yet begins. */
  back?: string | null;
}

const isType = (v: unknown): v is BreakType => (BREAK_TYPES as readonly unknown[]).includes(v);

export const breakText = (b: Break): string => JSON.stringify({ break: b.type, from: b.from, until: b.until, ...(b.back ? { back: b.back } : {}) });

/** The break in `academy_pause_reason`. null: nothing there, or a reason somebody wrote in words. */
export function breakOf(reason: unknown): Break | null {
  if (typeof reason !== 'string' || !reason.startsWith('{')) return null;
  try {
    const b = JSON.parse(reason) as Record<string, unknown>;
    if (!isType(b.break) || !isCalendarDate(b.from) || (b.until != null && !isCalendarDate(b.until))) return null;
    return { type: b.break, from: b.from, until: (b.until as string | null) ?? null, back: typeof b.back === 'string' ? b.back : null };
  } catch {
    return null;
  }
}

interface AwayRow { availability?: unknown; availability_since?: string | null; academy_pause_reason?: unknown }

/** `availability_since` of somebody whose break ended by itself: the day after its last one. */
const backAt = (until: string) => `${addDaysToDateStr(until, 1)}T12:00:00Z`;

/**
 * The row as it is on `today` (Israel's date): before the first day of a break and after the last one the runner is
 * active. After it, `availability_since` is the day they came back, so what they missed is no streak (`backOn`).
 * `break`: the one that is on or still ahead; null when it is over, or when there is none.
 */
export function settled<T extends AwayRow>(row: T, today: string): Omit<T, 'availability'> & { availability: Availability; break: Break | null } {
  const availability = normalizeAvailability(row.availability);
  const b = availability === 'paused' ? breakOf(row.academy_pause_reason) : null;
  if (!b) return { ...row, availability, break: null };
  if (today < b.from) return { ...row, availability: 'active', availability_since: b.back ?? null, break: b };
  if (b.until && today > b.until) return { ...row, availability: 'active', availability_since: backAt(b.until), break: null };
  return { ...row, availability, break: b };
}

/** Days somebody is known to have been away: both inside it. No `from`: since when is not known. No `until`: still. */
export interface AwayDays { from: string | null; until: string | null }

/**
 * The last time away that the row still tells of, out of a row as `settled` gives it. A break that ended by itself is still written
 * there; one that was ended by hand, or an injury that was cleared, is not: then `availability_since` says only since when they are back.
 */
export function knownAway(row: AwayRow & { break?: Break | null }, dayOf: (iso: string) => string): AwayDays | null {
  if (row.break) return { from: row.break.from, until: row.break.until };
  if (normalizeAvailability(row.availability) !== 'active') return { from: row.availability_since ? dayOf(row.availability_since) : null, until: null };
  const b = breakOf(row.academy_pause_reason);
  return b?.until && row.availability_since === backAt(b.until) ? { from: b.from, until: b.until } : null;
}

/** The days of a break, for every staff screen that shows who is out. Nothing without one. */
export const breakDays = (b: Break | null | undefined) => (b ? { availabilityFrom: b.from, availabilityUntil: b.until } : {});
/** The same with its kind: only to somebody who may know it. */
export const breakFields = (b: Break | null | undefined) => (b ? { ...breakDays(b), breakType: b.type } : {});

export interface AwayFields { availability?: Availability; availabilityFrom?: string; availabilityUntil?: string | null; breakType?: BreakType; injurySetByStaff?: boolean }

/**
 * For an answer that said nothing of availability until now. `on`: the switch `injury_staff_only`, without which an
 * injury and a break with no dates stay unsaid there. A break with dates only exists where the switch was on.
 */
export function awayFields(row: AwayRow & { availability_set_by?: unknown }, today: string, may: { on: boolean; kind: boolean }): AwayFields {
  const now = settled(row, today);
  if (!now.break && (!may.on || now.availability === 'active')) return {};
  return {
    availability: now.availability,
    ...(may.kind ? breakFields(now.break) : breakDays(now.break)),
    ...(now.availability === 'injured' ? { injurySetByStaff: normalizeSetBy(row.availability_set_by) === 'coach' } : {}),
  };
}

/** Longest break, and how far back or ahead its first day may be. */
const MAX_DAYS = 366;
const BACK_DAYS = 60;

export type BreakAsked = { asked: false } | { asked: true; value: { type: BreakType; from: string; until: string | null } } | { asked: true; error: string };

/** What a request says of a break. Nothing of it: an older app, whose break has no dates and ends when they say so. */
export function breakAsked(body: Record<string, unknown> | null | undefined, today: string): BreakAsked {
  const { availabilityFrom: from, availabilityUntil: until, breakType: type } = body ?? {};
  if (from == null && until == null && type == null) return { asked: false };
  if (type != null && !isType(type)) return { asked: true, error: `breakType must be one of ${BREAK_TYPES.join(', ')}` };
  if (from != null && !isCalendarDate(from)) return { asked: true, error: 'availabilityFrom must be YYYY-MM-DD' };
  if (until != null && !isCalendarDate(until)) return { asked: true, error: 'availabilityUntil must be YYYY-MM-DD' };
  const first = (from as string | undefined) ?? today;
  const last = (until as string | undefined) ?? null;
  if (first < addDaysToDateStr(today, -BACK_DAYS) || first > addDaysToDateStr(today, MAX_DAYS)) return { asked: true, error: 'availabilityFrom is too far from today' };
  if (last && last < first) return { asked: true, error: 'availabilityUntil is before availabilityFrom' };
  if (last && last < today) return { asked: true, error: 'availabilityUntil has passed' };
  if (last && last > addDaysToDateStr(first, MAX_DAYS)) return { asked: true, error: 'a break is up to a year' };
  return { asked: true, value: { type: isType(type) ? type : 'other', from: first, until: last } };
}

/** The refusals, and what the pain report says when it left the injury mark out. Neutral: said to anybody. */
export const INJURY_STAFF_ONLY = 'injury_staff_only';
/** The same refusal to somebody on staff who may not (./injury-right). It does not say why: one of the reasons is an age. */
export const INJURY_NOT_THEIRS = 'injury_not_theirs';
export const INJURY_WORDS = {
  set: 'סימון פציעה נעשה על ידי הצוות. אפשר לדווח על כאב באפליקציה או לכתוב לצוות.',
  clear: 'סימון הפציעה יורד רק על ידי הצוות. כשאפשר לחזור לרוץ, כתבו לצוות והוא יעדכן.',
  break: 'יש סימון פציעה, והוא נשאר עד שהצוות מוריד אותו. על היעדרות אפשר לכתוב לצוות.',
  notTheirs: 'רק הצוות המוסמך יכול לשנות סימון פציעה. שום דבר לא השתנה.',
  notMarked: 'הדיווח נשמר. סימון פציעה נעשה על ידי הצוות.',
  unreadOnly: 'לא הצלחנו לבדוק את המצב כרגע. כדאי לנסות שוב.',
  unread: 'לא הצלחנו לבדוק את המצב כרגע, ולכן שום דבר לא השתנה. כדאי לנסות שוב.',
} as const;
