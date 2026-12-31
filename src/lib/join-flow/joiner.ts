import { israelToday } from '@/lib/utils';
import { hashOfEmail } from './tokens';

/**
 * What only the new form keeps, under ONE private name inside `signup_requests.intake`: the birth
 * date, a parent's phone, and which address was proven by a code. Readers of `intake` pick the fields
 * they know (cleanIntake), so nobody shows it by accident; staff who approve get `staffJoiner`.
 * It is never copied to the athletes row. A writer of `intake` merges, it never replaces the whole.
 */
export const JOINER = 'joiner';

/** Set on a stranger's request that gave way when the address's owner moved their own request to it. */
export const REPLACED_BY = 'replaced';

export interface Joiner {
  birthDate: string | null;
  guardianPhone: string | null;
  /** Keyed hash of the address a code was typed for. */
  proven: string;
  /** The proof that made this request, so using it again finds the same one. */
  via?: string;
  birthDateChanged?: true;
  /** As picked on the website's form. Goes onto the account at the approval, when nothing is there yet. */
  gender?: 'male' | 'female';
  /** Sent from today's form with Apple: only the address is proven, and nothing else of the new form is known. */
  todaysForm?: true;
  /** It took the place of a request somebody else had sent with this address. */
  replaced?: true;
}

type Answers = Record<string, unknown>;
const asAnswers = (v: unknown): Answers => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Answers) : {});

export function readJoiner(intake: unknown): Joiner | null {
  const j = asAnswers(intake)[JOINER];
  return j && typeof j === 'object' && typeof (j as Joiner).proven === 'string' ? (j as Joiner) : null;
}

/** A request from today's form whose address Apple proved. It is corrected and shown like every request from that form. */
export const isTodaysForm = (j: Joiner | null): boolean => j?.todaysForm === true && !j.birthDate && !j.via;

/** The proof that today's form keeps: Apple says that this address is theirs. */
export const provenByApple = (email: string): Joiner => ({ birthDate: null, guardianPhone: null, proven: hashOfEmail(email), todaysForm: true });

export const withJoiner = (intake: unknown, j: Joiner): Answers => ({ ...asAnswers(intake), [JOINER]: j });

/** The same value when there is nothing to take out. */
export function withoutJoiner(intake: unknown): unknown {
  if (!(JOINER in asAnswers(intake))) return intake ?? null;
  const { [JOINER]: _gone, ...rest } = asAnswers(intake);
  return Object.keys(rest).length ? rest : null;
}

/** The date and the phone out, the proof of the address kept: for a request that still waits. */
export function withoutPersonal(intake: unknown): unknown {
  const j = readJoiner(intake);
  return j && (j.birthDate || j.guardianPhone) ? withJoiner(intake, { ...j, birthDate: null, guardianPhone: null }) : intake ?? null;
}

/** Was a code typed for the address this request has NOW, or did Apple say it is theirs? */
export function addressProven(intake: unknown, email: string | null | undefined): boolean {
  const j = readJoiner(intake);
  return !!j && !!email && j.proven === hashOfEmail(email);
}

/** Whole years on a calendar day, both YYYY-MM-DD. */
export function ageOn(birthDate: string, today: string): number {
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return today.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

export const MIN_AGE = 16;
const ADULT = 18;

function realDate(v: unknown, today: string): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return null;
  // This year, the future and over a hundred years ago are typing mistakes.
  return v.slice(0, 4) < today.slice(0, 4) && ageOn(v, today) <= 100 ? v : null;
}

/** As typed, or null when it cannot be a phone number. */
export function cleanPhone(v: unknown): string | null {
  if (typeof v !== 'string' || !/^[\d\s()+.-]{1,24}$/.test(v.trim())) return null;
  const digits = v.replace(/\D/g, '').length;
  return digits >= 9 && digits <= 15 ? v.trim() : null;
}

export type AgeError = 'birth-date' | 'guardian-phone' | 'no-program';

/** The birth date and the parent's phone, checked by today's date in Israel. */
export function checkAge(birth: unknown, guardian: unknown, now = new Date()): { error: AgeError } | { birthDate: string; guardianPhone: string | null } {
  const today = israelToday(now);
  const birthDate = realDate(birth, today);
  if (!birthDate) return { error: 'birth-date' };
  const age = ageOn(birthDate, today);
  if (age < MIN_AGE) return { error: 'no-program' };
  if (age >= ADULT) return { birthDate, guardianPhone: null };
  const guardianPhone = cleanPhone(guardian);
  return guardianPhone ? { birthDate, guardianPhone } : { error: 'guardian-phone' };
}

/**
 * The same private answers from the website's form (components/join/SignupFlow), where no code was typed: `proven` is empty, so it never
 * counts as a proof of the address. null = the form sent none.
 */
export function webJoiner(raw: unknown, now = new Date()): { error: AgeError } | Joiner | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const age = checkAge(r.birthDate, r.guardianPhone, now);
  if ('error' in age) return age;
  return { ...age, proven: '', ...(r.gender === 'male' || r.gender === 'female' ? { gender: r.gender } : {}) };
}

/** What staff who approve see of a request from the website's form: the age, and a parent's phone under 18. */
export function webJoinerLines(intake: unknown, now = new Date()): string[] {
  const j = readJoiner(intake);
  if (!j || j.proven || !j.birthDate) return [];
  return [`גיל ${ageOn(j.birthDate, israelToday(now))}`, ...(j.guardianPhone ? [`נייד של הורה: ${j.guardianPhone}`] : [])];
}

/** The addresses that waiting Strava sign-ins left, lowercased. Nobody proved them: only a hint for staff. */
export const leftAddresses = (rows: ReadonlyArray<{ notify_email?: string | null }> | null | undefined): Set<string> =>
  new Set((rows ?? []).map((r) => (r.notify_email ?? '').trim().toLowerCase()).filter(Boolean));

/** For whoever may approve. Null for a request from today's form. `left`: see leftAddresses. */
export function staffJoiner(intake: unknown, email: string | null | undefined, left: ReadonlySet<string> = new Set(), now = new Date()) {
  const j = readJoiner(intake);
  if (!j || isTodaysForm(j)) return null;
  return {
    birthDate: j.birthDate,
    guardianPhone: j.guardianPhone,
    minor: !!j.birthDate && ageOn(j.birthDate, israelToday(now)) < ADULT,
    addressProven: addressProven(intake, email),
    birthDateChanged: j.birthDateChanged === true,
    replaced: j.replaced === true,
    /** A waiting Strava sign-in left this address: probably the same person, waiting twice. */
    stravaWaiting: !!email && left.has(email.trim().toLowerCase()),
  };
}
