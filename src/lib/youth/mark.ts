/**
 * S5 (item 16) — an admin marks an athlete as a U21 youth, from a registration the youth coach approved.
 *
 * Owner rules: only admins mark youth; parental approval under 18; a health questionnaire gate. The server enforces
 * all three here, whatever the app shows:
 *   - the registration is `accepted` (the youth coach's approve: Y4/Y7 already refused it without a complete parent
 *     sign-off under 18, and without `healthCleared` on a red-flag health answer);
 *   - the parent sign-off is checked again on the row (guardianApproved), and the age from the registration's birth
 *     date is 16–21 today (Israel calendar day, ageOn);
 *   - the athlete row is the registrant (same email, case-insensitive), active, not staff, and holds no extra roles.
 *
 * What it writes (migration 414 tables, service role only):
 *   1. youth_health  — the red flags from the questionnaire and, if flagged, the coach's clearance time (the approve).
 *   2. youth_guardian_consent — under 18: the parent's typed name + phone, method `in_app`, the placeholder wording's
 *      version, the submit time as the consent time.
 *   3. athletes      — is_youth = true and role = 'u21' (the 414 CHECK allows u21 only on a youth row). Last, so a
 *      failure before it leaves the athlete exactly as they were.
 * Pure parts here; the route is POST /api/youth/registrations/[id]/mark.
 */
import { STAFF_HOLDING_ROLES } from '@/lib/auth/roles';
import { RED_FLAG_KEYS, ageOn, type RedFlagKey } from '@/lib/u21/intake';
import { guardianApproved, guardianRequired, redFlagsOf, type QueueRow } from './coach-queue';

/** The consent wording on the form is still the lawyer-pending placeholder (lib/u21/intake GUARDIAN_APPROVAL_TEXT). */
export const GUARDIAN_CONSENT_VERSION = 'u21-register-placeholder';
export const YOUTH_MIN_AGE = 16;
export const YOUTH_MAX_AGE = 21;

export const MARK_REGISTRATION_COLUMNS =
  'id, track, first_name, last_name, email, birth_date, age_band, guardian_name, guardian_phone, guardian_consent, red_flag, flag_chest_pain, flag_fainting, flag_bone_pain, flag_acute_injury, intake, status, created_at, updated_at';
export const MARK_ATHLETE_COLUMNS = 'id, email, role, extra_roles, status, is_youth';

export type MarkRegistration = QueueRow & { email: string | null; birth_date: string | null };
export interface MarkAthlete {
  id: string;
  email: string | null;
  role: string | null;
  extra_roles: string[] | null;
  status: string | null;
  is_youth: boolean | null;
}

export type MarkRefusal =
  | 'not_approved'
  | 'guardian_approval_missing'
  | 'age_out_of_range'
  | 'athlete_inactive'
  | 'staff_account'
  | 'extra_roles'
  | 'email_mismatch';

const norm = (v: string | null | undefined) => String(v ?? '').trim().toLowerCase();

/** Why this (registration, athlete) pair may not be marked now, or null. Pure. */
export function markRefusal(reg: MarkRegistration, athlete: MarkAthlete, now = new Date()): MarkRefusal | null {
  if (reg.status !== 'accepted') return 'not_approved';
  if (guardianRequired(reg) && !guardianApproved(reg)) return 'guardian_approval_missing';
  const age = reg.birth_date ? ageOn(String(reg.birth_date), now) : null;
  if (age === null || age < YOUTH_MIN_AGE || age > YOUTH_MAX_AGE) return 'age_out_of_range';
  if (athlete.status === 'removed') return 'athlete_inactive';
  const roles = [athlete.role, ...(athlete.extra_roles ?? [])].filter(Boolean) as string[];
  if (roles.some((r) => STAFF_HOLDING_ROLES.includes(r))) return 'staff_account';
  if ((athlete.extra_roles ?? []).length > 0) return 'extra_roles';
  if (!norm(reg.email) || norm(reg.email) !== norm(athlete.email)) return 'email_mismatch';
  return null;
}

export function healthRow(reg: MarkRegistration, athleteId: string, nowIso: string) {
  const flags: RedFlagKey[] = redFlagsOf(reg);
  const flagged = flags.length > 0 || reg.red_flag === true;
  return {
    athlete_id: athleteId,
    red_flags: flags.filter((f) => RED_FLAG_KEYS.includes(f)),
    // The approve (Y4) was refused on a red flag without healthCleared, so an accepted flagged row was cleared then.
    cleared_at: flagged ? reg.updated_at ?? nowIso : null,
    updated_at: nowIso,
  };
}

export function consentRow(reg: MarkRegistration, athleteId: string, recordedBy: string | null) {
  if (!guardianRequired(reg)) return null;
  return {
    athlete_id: athleteId,
    guardian_name: String(reg.guardian_name ?? '').trim(),
    guardian_phone: String(reg.guardian_phone ?? '').trim() || null,
    consent_version: GUARDIAN_CONSENT_VERSION,
    method: 'in_app',
    consented_at: reg.created_at,
    recorded_by: recordedBy,
  };
}
