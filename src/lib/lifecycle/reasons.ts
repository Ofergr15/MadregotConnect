// Member lifecycle: the codes. The reason list is the CHECK of member_lifecycle_events.reason: change one, change the other.
// The labels are the apps' own; the server sends codes only.

export const LIFECYCLE_FEATURE = 'member_lifecycle' as const;

/** Why a member left, in the form's order. `not_a_fit` is accepted from older clients and not offered. */
export const LEAVE_REASON_CODES = ['injury', 'time', 'moved', 'cost', 'goal_change', 'other_club', 'unhappy', 'other', 'unknown', 'not_a_fit'] as const;
export type LeaveReasonCode = (typeof LEAVE_REASON_CODES)[number];
const oneOf = <T extends string>(list: readonly T[]) => (x: unknown): x is T => typeof x === 'string' && (list as readonly string[]).includes(x);
export const isLeaveReasonCode = oneOf(LEAVE_REASON_CODES);

export const CAN_RETURN = ['yes', 'maybe', 'no'] as const;
export type CanReturn = (typeof CAN_RETURN)[number];
export const isCanReturn = oneOf(CAN_RETURN);

export const LIFECYCLE_ACTIONS = ['left', 'undo', 'edit_reason', 'returned', 'paused', 'injured'] as const;
export type LifecycleAction = (typeof LIFECYCLE_ACTIONS)[number];
export const isLifecycleAction = oneOf(LIFECYCLE_ACTIONS);

/** What a history row says. `removed`: taken out again while already out, which ends the leave on record. */
export type LifecycleEventKind = 'left' | 'reason_edited' | 'undone' | 'returned' | 'removed' | 'paused' | 'injured';

export const NOTE_MAX = 280;

/** A leave can be cancelled for this many days after it was RECORDED; later it is a return. */
export const UNDO_DAYS = 7;
export const undoUntil = (recordedAt: string): string => new Date(new Date(recordedAt).getTime() + UNDO_DAYS * 86_400_000).toISOString();

/** Fewer people than this are not split by reason for anyone but an admin (owner, 23.12). */
export const MIN_REASON_SPLIT = 4;

/** A YYYY-MM-DD that is a real calendar date. */
export function isIsoDate(x: unknown): x is string {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
}
