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

export const isReasonCode = (x: unknown): x is ReasonCode => typeof x === 'string' && (REASON_CODES as readonly string[]).includes(x);

/** What a staff member may ask POST /api/admin/members/[id]/lifecycle to do. */
export const LIFECYCLE_ACTIONS = ['left', 'paused', 'injured', 'returned'] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];
export const isLifecycleAction = (x: unknown): x is LifecycleAction => typeof x === 'string' && (LIFECYCLE_ACTIONS as readonly string[]).includes(x);

/** Every kind a history row can carry: the four actions, plus the two the entry queue writes (remove / restore). */
export type LifecycleEventKind = LifecycleAction | 'removed' | 'restored';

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
