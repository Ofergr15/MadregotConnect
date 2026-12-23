import { israelToday } from '@/lib/utils';

// ═════════════════════════════════════════════════════════════════════════════
// TENURE — "איתנו X חודשים" (LIFECYCLE-SPEC §3). Pure.
//
//   club     since COALESCE(approved_at, created_at)
//   academy  since academy_joined_on (077) when set, else as the club
//   end      removed_at while they are out, otherwise today
//
// Whole months between the two Israel calendar dates: 15.03 → 14.04 is 0,
// 15.03 → 15.04 is 1. A timestamp is turned into its Israel date first (a member
// approved at 23:30 UTC on the 31st joined on the 1st, in Israel).
// ═════════════════════════════════════════════════════════════════════════════

export type TenureBasis = 'approved_at' | 'created_at' | 'academy_joined_on';

export interface TenureInput {
  createdAt: string | null;
  approvedAt?: string | null;
  isAcademy?: boolean | null;
  academyJoinedOn?: string | null;
  /** Only counts when the member is out (status removed). */
  removedAt?: string | null;
}

export interface Tenure {
  /** Israel date YYYY-MM-DD. */
  since: string;
  months: number;
  basis: TenureBasis;
  /** Israel date they left, or null while they are a member. */
  endedAt: string | null;
}

/** Israel calendar date of a timestamp or a plain date. */
export function israelDateOf(x: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) return x;
  return israelToday(new Date(x));
}

/** Whole months from `from` to `to` (both YYYY-MM-DD); never negative. */
export function wholeMonths(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  const n = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  return Math.max(0, n);
}

export function tenureOf(a: TenureInput, now: Date = new Date()): Tenure | null {
  let basis: TenureBasis;
  let start: string | null;
  if (a.isAcademy && a.academyJoinedOn) { basis = 'academy_joined_on'; start = a.academyJoinedOn; }
  else if (a.approvedAt) { basis = 'approved_at'; start = a.approvedAt; }
  else { basis = 'created_at'; start = a.createdAt; }
  if (!start) return null;
  const since = israelDateOf(start);
  const endedAt = a.removedAt ? israelDateOf(a.removedAt) : null;
  return { since, months: wholeMonths(since, endedAt ?? israelToday(now)), basis, endedAt };
}
