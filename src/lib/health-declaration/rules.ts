/** The rules of the health declaration, pure: ages, how long it is valid, what a status is, when it is time to renew, and who may read the answers. */
import { hasRole } from '@/lib/auth/roles';

export const VALID_YEARS = 2;
export const REMIND_DAYS = 30;

/**
 * What the member reads about their own (words as in the drawing of 27.12):
 *  missing    never signed, or the text changed since          "חסרה"
 *  valid      signed, until `valid_until`                      "תקפה"
 *  in_review  something was answered "yes" and a manager has not looked yet. Nothing is blocked    "ממתין לבדיקה"
 *  expired    two years went by                                "פגה"
 * Beside them, `birth_date_missing`: no birth date on their row, so they are asked for it before anything else.
 */
export type DeclarationStatus = 'missing' | 'valid' | 'in_review' | 'expired';
/** Why a form waits for a manager. For the managers only: 'new' is a form with no "yes" that nobody looked at yet. */
export type ReviewReason = 'yes_answer' | 'awaiting_approval' | 'new';
export type SignedOutcome = 'signed' | 'needs_note';
export interface StatusRow { version: number; outcome: SignedOutcome; valid_until: string; reviewed_at?: string | null; approval?: 'bring' | null }

/** The day in Israel, YYYY-MM-DD. */
export const israelDay = (now: Date): string => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

/** Whole years on `today` (YYYY-MM-DD), or null when the date is not known. */
export function ageOn(birthDate: string | null | undefined, today: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate ?? '');
  if (!m) return null;
  const years = Number(today.slice(0, 4)) - Number(m[1]);
  return today.slice(5, 10) < `${m[2]}-${m[3]}` ? years - 1 : years;
}

/**
 * By age: may they sign? Not known is not "adult": minors are on hold, so the birth date comes first ('birth_date_missing').
 * Under-21 members are asked about apart (lib/youth/world).
 */
export function ageGate(birthDate: string | null | undefined, today: string): 'adult' | 'minor' | 'birth_date_missing' {
  const age = ageOn(birthDate, today);
  return age === null ? 'birth_date_missing' : age >= 18 ? 'adult' : 'minor';
}

/** The last day it is valid: the same day two years on (29.2 → 28.2), as Postgres counts. */
export function validUntil(signedDay: string): string {
  const [y, m, d] = signedDay.split('-').map(Number);
  const last = new Date(Date.UTC(y + VALID_YEARS, m, 0)).getUTCDate();
  return `${y + VALID_YEARS}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** A form that waits stays so when the text changes: a new version is no reason to forget it. */
export function statusOf(row: StatusRow | null | undefined, version: number, today: string): DeclarationStatus {
  if (!row) return 'missing';
  if (today > row.valid_until) return 'expired';
  if (row.outcome === 'needs_note' && !row.reviewed_at) return 'in_review';
  return row.version < version ? 'missing' : 'valid';
}

/**
 * What a manager sees, and from it what a coach sees: EVERY form waits until a manager marked it as looked at, one with no "yes"
 * too. So "in check" beside a name says nothing about an answer.
 */
export function managerStatusOf(row: StatusRow | null | undefined, version: number, today: string): { status: DeclarationStatus; reason: ReviewReason | null } {
  if (row && today <= row.valid_until && !row.reviewed_at) {
    return { status: 'in_review', reason: row.outcome === 'signed' ? 'new' : row.approval === 'bring' ? 'awaiting_approval' : 'yes_answer' };
  }
  return { status: statusOf(row, version, today), reason: null };
}

/** Whole days from one day to another. */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** One reminder, in the last 30 days, about the newest signature. Never after the end, and never twice. */
export function reminderDue(row: { valid_until: string; reminded_at?: string | null }, today: string): boolean {
  const left = daysBetween(today, row.valid_until);
  return !row.reminded_at && left >= 0 && left <= REMIND_DAYS;
}

/** What the reminder says. No status and no answer in it: a notification is read on a locked screen. */
export function reminderText(validUntilDay: string, today: string, locale: 'he' | 'en'): { title: string; body: string } {
  const [y, m, d] = validUntilDay.split('-').map(Number);
  const left = daysBetween(today, validUntilDay);
  const he = left <= 0 ? 'היום' : left === 1 ? 'מחר' : `בעוד ${left} יום`;
  const en = left <= 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`;
  return locale === 'en'
    ? { title: `Your health declaration ends ${en}`, body: `It is valid until ${d}.${m}.${y}. Signing again takes about a minute.` }
    : { title: `הצהרת הבריאות שלך פגה ${he}`, body: `היא תקפה עד ${d}.${m}.${y}. חתימה מחדש לוקחת בערך דקה.` };
}

/** Below this age (or with no birth date) only the owner and the academy manager: what was decided on 28.12 opened nothing about them. */
export const NEW_READERS_FROM_AGE = 21;
type RoleHolder = { isSuperUser?: boolean; role?: string | null; roles?: string[] | null };

/** Could this account read anybody's answers but its own? Roles alone, for a door; about whom is `mayReadAnswers`. */
export const readsSomebodysAnswers = (c: RoleHolder): boolean =>
  c.isSuperUser === true || hasRole(c, 'admin') || hasRole(c, 'academy_manager') || hasRole(c, 'academy_coach');

/**
 * THE rule of who reads somebody else's answers (Ofer, 28.12), for one member who is not under-21 youth (they are in no list at all):
 *   the owner           everybody
 *   academy manager     whoever is in the academy now
 *   admin               everybody from 21
 *   academy coach       from 21, in the academy now, and theirs now (`own` = lib/academy/trainee-coaches)
 *   anybody else        nobody: a club coach also of a trainee paired to them, a pack leader, a runner
 * Whoever covers for a coach is not in `own`, and a trainee who moved or left is out of it at the same moment.
 */
export function mayReadAnswers(c: RoleHolder, own: ReadonlySet<string>, m: { id: string; birth_date: string | null; is_academy: boolean | null }, today: string): boolean {
  if (c.isSuperUser === true) return true;
  if (hasRole(c, 'academy_manager') && m.is_academy === true) return true;
  if ((ageOn(m.birth_date, today) ?? 0) < NEW_READERS_FROM_AGE) return false;
  return hasRole(c, 'admin') || (hasRole(c, 'academy_coach') && m.is_academy === true && own.has(m.id));
}

/** Who marks a form as looked at: the owner, and the academy manager in the academy. Reading does not give it. */
export const mayReview = (c: RoleHolder, m: { is_academy: boolean | null }): boolean =>
  c.isSuperUser === true || (hasRole(c, 'academy_manager') && m.is_academy === true);
