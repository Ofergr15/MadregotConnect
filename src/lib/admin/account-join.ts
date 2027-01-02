import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { hasRole, heldRoles } from '@/lib/auth/roles';
import { canApprove, isProtectedEmail } from '@/lib/constants';

/**
 * One person with two accounts (Ofer, 2.1.2027): which one stays, what moves to it, and when it is not done here. Pure rules; the reads and the
 * writing are in ./account-join-server.ts. Contract: docs/native-contracts/account-join.md.
 *
 * The account with the history stays as it is: its pack, coach, role and runs. The other goes to sleep and is never deleted.
 */
export const ACCOUNT_JOIN_FEATURE = 'native_mgmt_account_join' as const;

/** An admin, as the role or beside it, or a super user. */
export const mayJoinAccounts = (c: { role?: string | null; roles?: string[] | null; isSuperUser?: boolean }) => c.isSuperUser === true || hasRole(c, 'admin');

export interface JoinAccount {
  id: string; name: string | null; email: string | null; phone: string | null; status: string | null; approved: boolean;
  role: string | null; extraRoles: string[]; superUser: boolean; approver: boolean; packLeader: boolean; isAcademy: boolean;
  garmin: boolean; strava: boolean; stravaId: string | null; apple: boolean;
  lastSeenAt: string | null; createdAt: string | null; runs: number;
}

/** Why it is not done here. `two_connections`: both have their own Garmin or Strava. */
export type JoinBlock = 'changed' | 'rights' | 'academy' | 'two_connections' | 'by_hand';
export type Swap = 'email' | 'phone' | 'strava' | 'garmin' | 'apple';

const live = (a: JoinAccount) => a.approved && a.status === 'active';
const hasRights = (a: JoinAccount) => a.superUser || a.approver || a.packLeader || heldRoles(a.role, a.extraRoles).some((r) => r !== 'runner')
  || isProtectedEmail(a.email) || canApprove(a.email);

/** The one that stays: with rights, then with more runs, then the older one. Only somebody who is in. null = neither is. */
export function whoStays(a: JoinAccount, b: JoinAccount): [kept: JoinAccount, other: JoinAccount] | null {
  if (!live(a) && !live(b)) return null;
  const rank = (x: JoinAccount) => [live(x) ? 1 : 0, hasRights(x) ? 1 : 0, x.runs, -Date.parse(x.createdAt ?? '2100-01-01')];
  const [ra, rb] = [rank(a), rank(b)];
  const i = ra.findIndex((v, n) => v !== rb[n]);
  return i < 0 || ra[i] > rb[i] ? [a, b] : [b, a];
}

export function blockOf(kept: JoinAccount, other: JoinAccount): JoinBlock | null {
  if (!live(kept) || other.status === 'removed') return 'changed';
  if (hasRights(other)) return 'rights';
  // A trainee's plans, coach and payments stay on their own account, so an account that trains in the academy does not go to sleep.
  if (other.isAcademy && other.approved && !kept.isAcademy) return 'academy';
  if ((other.garmin && kept.garmin) || (other.strava && (kept.strava || kept.stravaId !== null))) return 'two_connections';
  return null;
}

/** What goes along without being asked: only what the one that stays does not have. */
export function follows(kept: JoinAccount, other: JoinAccount): Swap[] {
  const out: Swap[] = [];
  if (!kept.phone && other.phone) out.push('phone');
  if (other.garmin && !kept.garmin) out.push('garmin');
  if ((other.strava || other.stravaId !== null) && !kept.strava && kept.stravaId === null) out.push('strava');
  if (other.apple && !kept.apple) out.push('apple');
  return out;
}

/**
 * The address they will sign in with. Whoever holds it opens the account that stays, so an address is offered only when it was PROVEN to be theirs:
 * a code that was mailed to it, or a sign-in. `start`: what is chosen when the screen opens.
 */
export interface MailChoice { kept: string | null; other: string | null; may: boolean; unproven: boolean; start: 'kept' | 'other' }
export function mailChoice(keptEmail: string | null, otherEmail: string | null, proven: boolean): MailChoice {
  const real = (e: string | null) => (e && !isSyntheticAuthEmail(e) ? e.trim().toLowerCase() : null);
  const [kept, other] = [real(keptEmail), real(otherEmail)];
  const differs = other !== null && other !== kept;
  const powers = !!other && (isProtectedEmail(other) || canApprove(other));
  const may = differs && proven && !powers;
  return { kept, other, may, unproven: differs && !proven, start: may && !kept ? 'other' : 'kept' };
}
