// ═════════════════════════════════════════════════════════════════════════════
// MEMBER LIFECYCLE — the codes (LIFECYCLE-SPEC §2, §7; migration 458).
//
// Pure. The reason codes are the CHECK list of athletes.left_reason,
// athletes.availability_reason and member_lifecycle_events.reason — change one,
// change the migration. Labels are gender-neutral Hebrew (the clients may carry
// their own copy; the server never sends a label to a member).
// ═════════════════════════════════════════════════════════════════════════════

export const LIFECYCLE_FEATURE = 'member_lifecycle' as const;

export const REASON_CODES = ['moved', 'time', 'injury', 'cost', 'other_club', 'not_a_fit', 'unknown', 'other'] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const REASON_LABELS_HE: Record<ReasonCode, string> = {
  moved: 'מעבר דירה',
  time: 'חוסר זמן',
  injury: 'פציעה',
  cost: 'עלות',
  other_club: 'מעבר למועדון אחר',
  not_a_fit: 'לא התאים',
  unknown: 'לא ידוע',
  other: 'אחר',
};

// ── Why a member LEFT (mgmt-v5 leave-flow; migration 461 widens 458's CHECK by goal_change and unhappy) ──────────────
// The fixed list, in the form's order. `not_a_fit` is 458's and stays accepted for an installed app; new forms do not offer it.
export const LEAVE_REASON_CODES = ['injury', 'time', 'moved', 'cost', 'goal_change', 'other_club', 'unhappy', 'other', 'unknown', 'not_a_fit'] as const;
export type LeaveReasonCode = (typeof LEAVE_REASON_CODES)[number];
export const LEAVE_REASON_LABELS_HE: Record<LeaveReasonCode, string> = {
  ...REASON_LABELS_HE,
  time: 'זמן ועבודה',
  goal_change: 'שינוי מטרה',
  unhappy: 'חוסר שביעות רצון',
};
export const isLeaveReasonCode = (x: unknown): x is LeaveReasonCode => typeof x === 'string' && (LEAVE_REASON_CODES as readonly string[]).includes(x);

export const CAN_RETURN = ['yes', 'maybe', 'no'] as const;
export type CanReturn = (typeof CAN_RETURN)[number];
export const isCanReturn = (x: unknown): x is CanReturn => typeof x === 'string' && (CAN_RETURN as readonly string[]).includes(x);

/** A leave can be cancelled for this many days after it was RECORDED; later it is a return, with a gap in the tenure. */
export const UNDO_DAYS = 7;
export const undoUntil = (recordedAt: string): string => new Date(new Date(recordedAt).getTime() + UNDO_DAYS * 86_400_000).toISOString();

/** Fewer people than this are not split by reason for anyone but an admin (owner, 23.12). */
export const MIN_REASON_SPLIT = 4;

export const isReasonCode = (x: unknown): x is ReasonCode => typeof x === 'string' && (REASON_CODES as readonly string[]).includes(x);

/** What a staff member may ask POST /api/admin/members/[id]/lifecycle to do. */
export const LIFECYCLE_ACTIONS = ['left', 'paused', 'injured', 'returned', 'undo', 'edit_reason'] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];
export const isLifecycleAction = (x: unknown): x is LifecycleAction => typeof x === 'string' && (LIFECYCLE_ACTIONS as readonly string[]).includes(x);

/** Every kind a history row can carry: the four states, the two the entry queue writes (remove / restore), and 461's two. */
export type LifecycleEventKind = 'left' | 'paused' | 'injured' | 'returned' | 'removed' | 'restored' | 'undone' | 'reason_edited';

export const NOTE_MAX = 280;

// ── SLA on a request waiting for a decision (spec §1 "SLA colour") ─────────────
// Constants for slice 1 (owner question 2: are 24h / 72h right?). Green under warn, amber from warn, red from late.
export const SLA_HOURS = { warn: 24, late: 72 } as const;
/** `ok` = green, `warn` = amber, `late` = red. */
export type Sla = 'ok' | 'warn' | 'late';

export function slaFor(waitingHours: number, hours: { warn: number; late: number } = SLA_HOURS): Sla {
  if (waitingHours >= hours.late) return 'late';
  if (waitingHours >= hours.warn) return 'warn';
  return 'ok';
}

/** A YYYY-MM-DD that is a real calendar date. */
export function isIsoDate(x: unknown): x is string {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
}
