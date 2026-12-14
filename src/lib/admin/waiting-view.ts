/**
 * "מחכה לך" (task 250) — the staff page that turns GET /api/admin/manager-home into three
 * rows, one per kind of thing waiting for a manager: join requests, runners in pain no
 * coach has answered, unpaid store orders. Each row carries its own action: the screen
 * that already does that job (entry queue, workout feedback, store) — this page owns no
 * action of its own, so the two can never disagree about what "handled" means.
 *
 * Pure: the page renders what this returns; tests pin the mapping.
 */
import type { UrgentItem } from '@/lib/admin/urgent';
import type { WaitingCounts, WeekByGroup } from '@/lib/admin/manager-week';

export interface ManagerHome {
  urgent: UrgentItem[];
  /** `unpaid` (and its oldest) is null for a caller with no money screen (academy manager). */
  waiting: Omit<WaitingCounts, 'unpaid' | 'oldestDays'> & {
    unpaid: number | null;
    oldestDays: { join: number; pain: number; unpaid: number | null };
  };
  week: WeekByGroup;
  rules: { painHours: number; requestHours: number };
  at: string;
}

export type WaitingKind = 'join' | 'pain' | 'unpaid';

export interface WaitingRow {
  kind: WaitingKind;
  count: number;
  /** Days the oldest item has waited; null when nothing waits. */
  oldestDays: number | null;
  /** Names past the urgent line (pain > rules.painHours, requests > rules.requestHours), once each. */
  urgentNames: string[];
  /** The existing screen that clears it. */
  href: string;
}

/** Where each kind is handled — existing screens only. */
export const WAITING_HREF: Record<WaitingKind, string> = {
  join: '/dashboard/entry-queue?at=mine',
  pain: '/dashboard/workout-feedback',
  unpaid: '/dashboard/settings?tab=store',
};

/**
 * The rows, in the order they matter: pain first (a person, possibly hurt), then joins,
 * then money. A kind the caller may not see (unpaid: null) is left out, not shown as 0.
 */
export function waitingRows(home: ManagerHome): WaitingRow[] {
  const w = home.waiting;
  const urgentOf = (kind: UrgentItem['kind']) => [...new Set(home.urgent.filter((u) => u.kind === kind).map((u) => u.name))];
  const oldest = (days: number | null, count: number) => (count > 0 ? Math.max(0, days ?? 0) : null);
  const rows: WaitingRow[] = [
    { kind: 'pain', count: w.pain, oldestDays: oldest(w.oldestDays.pain, w.pain), urgentNames: urgentOf('pain'), href: WAITING_HREF.pain },
    { kind: 'join', count: w.join, oldestDays: oldest(w.oldestDays.join, w.join), urgentNames: urgentOf('request'), href: WAITING_HREF.join },
  ];
  if (w.unpaid != null) {
    rows.push({ kind: 'unpaid', count: w.unpaid, oldestDays: oldest(w.oldestDays.unpaid, w.unpaid), urgentNames: [], href: WAITING_HREF.unpaid });
  }
  return rows;
}
