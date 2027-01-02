/**
 * The U21 track as MANUAL CONTACT ONLY (owner, 28.12): a short form, and the staff phone. No account, no athlete row, no way into the app,
 * no watch and no payment. What is kept is the four things below, the status and its times. Pure: the page, the routes and the tests read
 * the same rules. Contract: docs/native-contracts/u21-contact.md.
 */
import { phoneProblem } from '@/lib/academy/intake';
import { ageOn } from './intake';

export const U21_CONTACT_MIN_AGE = 16;
/** Under this age a parent's phone is required; from it on the phone is not asked for, and is dropped when sent. */
export const U21_PARENT_UNTIL = 18;
/** Older than anybody: a year typed wrong. Over 21 may send, and the staff decide. */
const MAX_AGE = 100;
const NAME_MIN = 2;
const NAME_MAX = 80;

/** `joined`: our trainee, marked by staff. No status opens an account or a way into the app. */
export const U21_CONTACT_STATUSES = ['open', 'contacted', 'joined', 'not_relevant'] as const;
export type U21ContactStatus = (typeof U21_CONTACT_STATUSES)[number];

export type U21ContactField = 'fullName' | 'phone' | 'birthDate' | 'parentPhone';
export type U21ContactProblem = 'required' | 'invalid' | 'under_16';
export type U21ContactErrors = Partial<Record<U21ContactField, U21ContactProblem>>;

/** The columns a request fills. Nothing else that was sent is read. */
export interface U21ContactRow { full_name: string; phone: string; birth_date: string; parent_phone: string | null }

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const text = (v: unknown): string => (typeof v === 'string' ? v.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim() : '');

/** One way to write a number, so the same number typed twice is the same request: `0501234567`, or `+` and digits abroad. */
export function contactPhone(raw: unknown): string | null {
  const s = text(raw).replace(/^(\+?972[\s\-().]*)0/, '$1');   // "+972 (0)50…": the 0 is said twice
  if (!s || phoneProblem(s)) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.startsWith('972')) return `0${digits.slice(3)}`;
  if (s.startsWith('+')) return `+${digits}`;
  return digits.startsWith('0') ? digits : `0${digits}`;
}

/** null: no age yet (nothing typed, or not a date). */
export function contactAge(birthDate: unknown, now = new Date()): number | null {
  const age = ageOn(text(birthDate), now);
  return age === null || age > MAX_AGE ? null : age;
}

export const needsParent = (age: number | null): boolean => age !== null && age >= U21_CONTACT_MIN_AGE && age < U21_PARENT_UNTIL;

const phoneError = (raw: unknown): U21ContactProblem | null => (!text(raw) ? 'required' : contactPhone(raw) ? null : 'invalid');

export function readU21Contact(body: Record<string, unknown>, now = new Date()): { row: U21ContactRow; errors: null } | { row: null; errors: U21ContactErrors } {
  const errors: U21ContactErrors = {};
  const fullName = text(body.fullName);
  if (!fullName) errors.fullName = 'required';
  else if ([...fullName].length < NAME_MIN || [...fullName].length > NAME_MAX) errors.fullName = 'invalid';   // counted as the table counts: one emoji is one

  const age = contactAge(body.birthDate, now);
  if (!text(body.birthDate)) errors.birthDate = 'required';
  else if (age === null) errors.birthDate = 'invalid';
  else if (age < U21_CONTACT_MIN_AGE) errors.birthDate = 'under_16';

  const own = phoneError(body.phone);
  if (own) errors.phone = own;
  const parent = needsParent(age) ? phoneError(body.parentPhone) : null;
  if (parent) errors.parentPhone = parent;
  if (Object.keys(errors).length) return { row: null, errors };

  return {
    row: {
      full_name: fullName,
      phone: contactPhone(body.phone) as string,
      birth_date: text(body.birthDate),
      parent_phone: needsParent(age) ? contactPhone(body.parentPhone) : null,
    },
    errors: null,
  };
}

/** One request as the staff list has it. `age` is counted today. */
export interface U21ContactItem {
  id: string; fullName: string; phone: string | null; birthDate: string | null; age: number | null; parentPhone: string | null;
  status: U21ContactStatus; createdAt: string; statusAt: string | null;
}
/** Somebody whom staff moved here from another form may have left no phone or birth date there. */
export interface U21ContactStored extends Omit<U21ContactRow, 'phone' | 'birth_date'> { phone: string | null; birth_date: string | null; id: string; status: U21ContactStatus; created_at: string; status_at: string | null }

export const toContactItem = (r: U21ContactStored, now = new Date()): U21ContactItem => ({
  id: r.id, fullName: r.full_name, phone: r.phone, birthDate: r.birth_date, age: contactAge(r.birth_date, now), parentPhone: r.parent_phone,
  status: r.status, createdAt: r.created_at, statusAt: r.status_at,
});
