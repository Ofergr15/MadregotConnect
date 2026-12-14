/**
 * Y4 — the youth coach's registration queue (spec design-u21 13.12: "only the youth coach approves a
 * registration"; "a problematic medical answer flags the registration to the staff; the youth can send
 * the form and the registration waits for the coach"; "the health answers are visible to the coaching
 * staff only").
 *
 * Over `u21_registrations` (migration 199, service role only). No migration: the states map onto the
 * existing `status` CHECK —
 *
 *   pending_review            → `pending`  (or `held` with holdReason `health` when a red flag is set)
 *   reviewed                  → `held`     (holdReason `coach`: the coach put it on hold)
 *   accepted                  → `approved`
 *   declined                  → `declined`
 *
 * Which answers need attention: the four yes/no red flags of the questionnaire (`screenSafety`,
 * lib/u21/intake.ts: chest pain, fainting, bone pain, acute injury). A flagged registration can be
 * approved only with `healthCleared: true` — the coach's explicit "I read the health answers".
 *
 * Y7 (parent sign-off, option A): under 18 a registration stays held (holdReason `guardian`) and cannot be
 * approved (409 guardian_approval_missing) until the row holds a complete stored approval — the parent's typed
 * name (2–80), phone and `guardian_consent = true`. The register route and the DB CHECK (migration 199) already
 * refuse a minor's submit without it; this is the second lock, on the approve.
 *
 * Pure parts here; the routes are /api/youth/registrations (+ /[id]/approve, /[id]/hold).
 */
import {
  GUARDIAN_APPROVAL_TEXT, GUARDIAN_NAME_MAX, GUARDIAN_NAME_MIN, GUARDIAN_WORDING_PLACEHOLDER, RED_FLAG_KEYS, U21_FIELDS, type RedFlagKey,
} from '@/lib/u21/intake';

export const YOUTH_QUEUE_TABLE = 'u21_registrations';

/** Everything the queue reads. The row never leaves the server as is: `toQueueItem` picks from it. */
export const YOUTH_QUEUE_COLUMNS =
  'id, track, first_name, last_name, age_band, guardian_name, guardian_phone, guardian_consent, red_flag, flag_chest_pain, flag_fainting, flag_bone_pain, flag_acute_injury, intake, status, created_at, updated_at';

export type QueueStatus = 'pending_review' | 'reviewed' | 'accepted' | 'declined';
export type QueueState = 'pending' | 'held' | 'approved' | 'declined';
/** Open = still waiting on the coach. */
export const OPEN_STATUSES: QueueStatus[] = ['pending_review', 'reviewed'];

export interface QueueRow {
  id: string;
  track: string;
  first_name: string;
  last_name: string;
  age_band: string;
  guardian_name?: string | null;
  guardian_phone?: string | null;
  guardian_consent?: boolean | null;
  red_flag: boolean | null;
  flag_chest_pain?: boolean | null;
  flag_fainting?: boolean | null;
  flag_bone_pain?: boolean | null;
  flag_acute_injury?: boolean | null;
  intake: Record<string, unknown> | null;
  status: string;
  created_at: string;
  updated_at?: string | null;
}

export interface HealthAnswer { key: string; label: string; answer: string | null; redFlag: RedFlagKey | null }

export interface QueueItem {
  id: string;
  firstName: string;
  lastName: string;
  ageBand: string;
  track: string;
  status: QueueStatus;
  state: QueueState;
  /** Why it is held: a red flag in the health answers, or the coach's hold. Null when not held. */
  holdReason: 'guardian' | 'health' | 'coach' | null;
  createdAt: string;
  updatedAt: string | null;
  /**
   * Y7 parent sign-off (F5, option A): under 18 the parent's typed name, phone and "I approve" stored on the
   * row. `required: false` (18+) → the other fields are null. Staff only, like the rest of the item.
   */
  guardian: {
    required: boolean;
    /** A complete stored approval: name 2–80 characters, a phone, and the checkbox exactly true. */
    approved: boolean;
    name: string | null;
    phone: string | null;
    /** The sentence the parent agreed to, and whether it is still the placeholder wording (pending legal). */
    approvalText: string | null;
    wordingPlaceholder: boolean;
  };
  health: {
    /** At least one red flag: approval needs `healthCleared: true`. */
    needsAttention: boolean;
    redFlags: RedFlagKey[];
    /** Every answer of the questionnaire's health section, in form order. */
    answers: HealthAnswer[];
  };
}

const HEALTH_SECTION = 'בריאות ובטיחות';
const HEALTH_FIELDS = U21_FIELDS.filter((f) => f.section === HEALTH_SECTION);

const FLAG_COLUMN: Record<RedFlagKey, keyof QueueRow> = {
  chest_pain: 'flag_chest_pain',
  fainting: 'flag_fainting',
  bone_pain: 'flag_bone_pain',
  acute_injury: 'flag_acute_injury',
};

export function redFlagsOf(row: QueueRow): RedFlagKey[] {
  return RED_FLAG_KEYS.filter((k) => row[FLAG_COLUMN[k]] === true);
}

/** Needs attention: the stored red_flag, or any single flag column (either is enough — fails toward holding). */
export function needsAttention(row: QueueRow): boolean {
  return row.red_flag === true || redFlagsOf(row).length > 0;
}

/** Under 18: the guardian sign-off is required (age band from the submit, lib/u21/intake ageBand). */
export const guardianRequired = (row: QueueRow) => row.age_band === '16-17';

/** The stored approval is complete — the server's own check, not the form's (Y7: the server enforces it). */
export function guardianApproved(row: QueueRow): boolean {
  const n = [...String(row.guardian_name ?? '').trim()].length;
  return row.guardian_consent === true && n >= GUARDIAN_NAME_MIN && n <= GUARDIAN_NAME_MAX && !!String(row.guardian_phone ?? '').trim();
}

const isStatus = (s: string): s is QueueStatus => ['pending_review', 'reviewed', 'accepted', 'declined'].includes(s);

export function stateOf(row: QueueRow): { state: QueueState; holdReason: QueueItem['holdReason'] } {
  if (row.status === 'accepted') return { state: 'approved', holdReason: null };
  if (row.status === 'declined') return { state: 'declined', holdReason: null };
  if (guardianRequired(row) && !guardianApproved(row)) return { state: 'held', holdReason: 'guardian' };
  if (row.status === 'reviewed') return { state: 'held', holdReason: needsAttention(row) ? 'health' : 'coach' };
  return needsAttention(row) ? { state: 'held', holdReason: 'health' } : { state: 'pending', holdReason: null };
}

function answerText(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (v === 'yes') return 'כן';
  if (v === 'no') return 'לא';
  if (Array.isArray(v)) return v.map(String).join(', ');
  return String(v);
}

export function toQueueItem(row: QueueRow): QueueItem {
  const intake = (row.intake && typeof row.intake === 'object' ? row.intake : {}) as Record<string, unknown>;
  const { state, holdReason } = stateOf(row);
  return {
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    ageBand: row.age_band,
    track: row.track,
    status: isStatus(row.status) ? row.status : 'pending_review',
    state,
    holdReason,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? null,
    guardian: guardianRequired(row)
      ? {
        required: true,
        approved: guardianApproved(row),
        name: row.guardian_name?.trim() || null,
        phone: row.guardian_phone?.trim() || null,
        approvalText: GUARDIAN_APPROVAL_TEXT,
        wordingPlaceholder: GUARDIAN_WORDING_PLACEHOLDER,
      }
      : { required: false, approved: false, name: null, phone: null, approvalText: null, wordingPlaceholder: GUARDIAN_WORDING_PLACEHOLDER },
    health: {
      needsAttention: needsAttention(row),
      redFlags: redFlagsOf(row),
      answers: HEALTH_FIELDS.map((f) => ({
        key: f.key,
        label: f.label,
        answer: answerText(intake[f.key]),
        redFlag: f.type === 'yesno' && f.redFlag ? f.redFlag : null,
      })),
    },
  };
}

export type ApproveRefusal = 'not_open' | 'guardian_approval_missing' | 'health_review_required';

/** Whether this row may be approved now. Pure. */
export function approveRefusal(row: QueueRow, body: { healthCleared?: unknown }): ApproveRefusal | null {
  if (!OPEN_STATUSES.includes(row.status as QueueStatus)) return 'not_open';
  // Y7: under 18, no approve without a complete stored parent sign-off — whatever the body says.
  if (guardianRequired(row) && !guardianApproved(row)) return 'guardian_approval_missing';
  if (needsAttention(row) && body.healthCleared !== true) return 'health_review_required';
  return null;
}

/** The approve / hold body: an object with only known keys. */
export function parseActionBody(v: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => !allowed.includes(k))) return null;
  return o;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
