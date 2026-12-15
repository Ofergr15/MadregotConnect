// ── "לא טופל": an ask-coach message nobody has answered (T120) ──────────────
//
// COMPUTED, not stored: a trainee's thread is "לא טופל" when the trainee spoke last —
// `awaitingReply` on the same snapshot the academy inbox ranks (lib/academy/thread.ts).
// No column to keep in sync and no migration: the first staff reply clears it, whoever
// writes it and from wherever (web, native, Stream directly).
//
// After ASK_COACH_LEADER_REMINDER_HOURS the leader of the trainee's own pack is reminded,
// once per unanswered question (the cron tick's ledger, keyed by the question's time).
// Behind `ask_coach_unhandled` (club scope, default off).

import { awaitingReply, type ThreadSnapshot } from './thread';

/** Default hours an ask-coach message may wait unanswered before the pack leader is reminded.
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

/** The push kind of the leader's reminder. */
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

/** Waited at least the threshold: the pack leader should hear about it. */
export function dueForLeaderReminder(u: UnhandledAskCoach, hours = ASK_COACH_LEADER_REMINDER_HOURS): boolean {
  return u.waitingHours >= hours;
}

/** One reminder per unanswered question: a new message from the trainee is a new question. */
export function leaderReminderTag(u: Pick<UnhandledAskCoach, 'athleteId' | 'askedAt'>): string {
  return `askCoachUnhandled:${u.athleteId}:${u.askedAt}`;
}
