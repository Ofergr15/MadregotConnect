// ── "לא טופל": an ask-coach message nobody has answered (T120) ──────────────
//
// COMPUTED, not stored: a trainee's thread is "לא טופל" when the trainee spoke last —
// `awaitingReply` on the same snapshot the academy inbox ranks (lib/academy/thread.ts).
// No column to keep in sync and no migration: the first staff reply clears it, whoever
// writes it and from wherever (web, native, Stream directly).
//
// After ASK_COACH_LEADER_REMINDER_HOURS the trainee's own coaches are reminded, and only they. Still unanswered a day
// later, on a later evening: the leader of the trainee's pack, and only they. One push a person an evening about everything
// that waits for them, and each question once (the cron tick's ledger, keyed by the person and the question's time).
// Behind `ask_coach_unhandled` (club scope, default off).

import { awaitingReply, type ThreadSnapshot } from './thread';

/** Default hours an ask-coach message may wait unanswered before the trainee's coach is reminded (the pack leader: LEADER_AFTER_HOURS more).
 *  Staff can change it (G8): app_settings `ask_coach_unhandled_hours`, read through
 *  readReminderHours (./ask-coach-unhandled-server.ts) with this as the fallback. */
export const ASK_COACH_LEADER_REMINDER_HOURS = 12;

/** The app_settings key that holds the staff-set hours (an integer as text). */
export const ASK_COACH_REMINDER_HOURS_KEY = 'ask_coach_unhandled_hours';
export const ASK_COACH_REMINDER_HOURS_MIN = 1;
export const ASK_COACH_REMINDER_HOURS_MAX = 168;

function inRange(n: number): boolean {
  return Number.isInteger(n) && n >= ASK_COACH_REMINDER_HOURS_MIN && n <= ASK_COACH_REMINDER_HOURS_MAX;
}

/** The stored value → hours. Missing, not a whole number or out of 1..168 → null (caller falls back to 12). */
export function parseReminderHours(raw: string | null | undefined): number | null {
  if (raw == null || !/^\s*\d+\s*$/.test(raw)) return null;
  const n = Number(raw.trim());
  return inRange(n) ? n : null;
}

/** PUT body `{ reminderHours }`: a whole number 1..168. Strings are refused (no "12" → 12 coercion). */
export function validReminderHoursInput(body: unknown): { ok: true; value: number } | { ok: false } {
  const v = (body && typeof body === 'object') ? (body as { reminderHours?: unknown }).reminderHours : undefined;
  return typeof v === 'number' && inRange(v) ? { ok: true, value: v } : { ok: false };
}

/** The push kind of the reminder, to a coach and to a leader. */
export const ASK_COACH_UNHANDLED_KIND = 'ask_coach_unhandled';

export interface UnhandledAskCoach {
  athleteId: string;
  name: string;
  /** The trainee's last (unanswered) message, ISO. */
  askedAt: string;
  /** Whole hours since then. */
  waitingHours: number;
  /** The newest message's text (staff only — never send this to a leader). */
  lastText: string | null;
}

/**
 * A question a coach closed without writing an answer (row 99): app_settings `askclosed:<trainee>`, the value is the time of
 * the question that was closed, and nothing else (not who closed it, not the text). It hides that question alone: the
 * trainee's next message has another time, so it is in the list again.
 */
export const closedKey = (athleteId: string) => `askclosed:${athleteId}`;
/** Is this the question that was closed? Compared as times: the same moment can be written in two ways. */
export function isClosed(u: Pick<UnhandledAskCoach, 'askedAt'>, closedAskedAt: string | null | undefined): boolean {
  const at = Date.parse(closedAskedAt ?? '');
  return Number.isFinite(at) && at === Date.parse(u.askedAt);
}

/** "לא טופל": the trainee wrote, and no staff message came after it. */
export function isUnhandled(s: ThreadSnapshot): boolean {
  return awaitingReply(s);
}

export function toUnhandled(s: ThreadSnapshot, nowMs: number): UnhandledAskCoach | null {
  if (!isUnhandled(s) || !s.lastTraineeMessageAt) return null;
  const waitingHours = Math.max(0, Math.floor((nowMs - Date.parse(s.lastTraineeMessageAt)) / 3_600_000));
  return { athleteId: s.athleteId, name: s.name, askedAt: s.lastTraineeMessageAt, waitingHours, lastText: s.lastText ?? null };
}

/** Unhandled threads, longest-waiting first. */
export function unhandledList(snapshots: ThreadSnapshot[], nowMs: number): UnhandledAskCoach[] {
  return snapshots
    .map((s) => toUnhandled(s, nowMs))
    .filter((u): u is UnhandledAskCoach => !!u)
    .sort((a, b) => b.waitingHours - a.waitingHours || a.name.localeCompare(b.name, 'he'));
}

/** Waited at least the threshold: somebody should hear about it. */
export function dueForLeaderReminder(u: UnhandledAskCoach, hours = ASK_COACH_LEADER_REMINDER_HOURS): boolean {
  return u.waitingHours >= hours;
}

/** The reminder goes out in these hours of the evening, Israel time: [from, to). */
export const REMINDER_EVENING = [19, 22] as const;

/** The pack leader hears about a question this many hours after its coach could first be reminded, on a later evening. */
export const LEADER_AFTER_HOURS = 24;

/**
 * The first step's window, [hours, max(72, hours + 24)): due, and asked in the last 72 hours. The older ones were waiting
 * before this reminder existed (or while its switch was off) and stay in the staff's list. With a setting over 48 hours
 * the window follows it, a day long, so that an evening always falls inside it.
 */
export const firstStepEnds = (hours: number) => Math.max(72, hours + 24);
export function dueForFirstStep(u: UnhandledAskCoach, hours = ASK_COACH_LEADER_REMINDER_HOURS): boolean {
  return dueForLeaderReminder(u, hours) && u.waitingHours < firstStepEnds(hours);
}

/**
 * The second step's window, [hours + 24, the end of the first + 48): two days, so that a whole evening is left after a coach
 * who was reminded at the last moment. It lets no old question in: the leader hears only of one its coach was reminded of.
 */
export function dueForSecondStep(u: UnhandledAskCoach, hours = ASK_COACH_LEADER_REMINDER_HOURS): boolean {
  return dueForLeaderReminder(u, hours + LEADER_AFTER_HOURS) && u.waitingHours < firstStepEnds(hours) + 48;
}

/** This person was told about this question. A new message from the trainee is a new question. */
export function reminderTag(personId: string, u: Pick<UnhandledAskCoach, 'athleteId' | 'askedAt'>): string {
  return `askCoachUnhandled:${personId}:${u.athleteId}:${u.askedAt}`;
}
/** This person had their one reminder of this evening. */
export function eveningTag(personId: string, day: string): string {
  return `askCoachUnhandledEvening:${personId}:${day}`;
}
