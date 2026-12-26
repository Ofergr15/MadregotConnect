import { israelToday } from '@/lib/utils';

// How long somebody is (or was) a member. Pure. From the approval, else from when the account was made; an academy member
// from the day they joined the academy, when it is known. Until the day they left, else until today. Whole months between
// two Israel dates: 15.03 to 14.04 is 0, 15.03 to 15.04 is 1.

export type TenureBasis = 'approved_at' | 'created_at' | 'academy_joined_on';

export interface TenureInput {
  createdAt: string | null;
  approvedAt?: string | null;
  isAcademy?: boolean | null;
  academyJoinedOn?: string | null;
  /** Only for somebody who is out. */
  removedAt?: string | null;
}

export interface Tenure {
  /** Israel date YYYY-MM-DD. */
  since: string;
  months: number;
  basis: TenureBasis;
  endedAt: string | null;
}

/** Israel calendar date of a timestamp or a plain date. */
export const israelDateOf = (x: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(x) ? x : israelToday(new Date(x)));

/** Whole months from `from` to `to` (both YYYY-MM-DD); never negative. */
export function wholeMonths(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
}

export function tenureOf(a: TenureInput, now: Date = new Date()): Tenure | null {
  const [basis, start]: [TenureBasis, string | null] = a.isAcademy && a.academyJoinedOn ? ['academy_joined_on', a.academyJoinedOn]
    : a.approvedAt ? ['approved_at', a.approvedAt] : ['created_at', a.createdAt];
  if (!start) return null;
  const since = israelDateOf(start);
  const endedAt = a.removedAt ? israelDateOf(a.removedAt) : null;
  return { since, months: wholeMonths(since, endedAt ?? israelToday(now)), basis, endedAt };
}
