import type { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import type { AppleClaims } from './apple-identity';
import type { SignInMember } from './member-session';

type Db = ReturnType<typeof createServerClient>;

/** The club-wide `apple_signin` switch (feature_enablements). Fails closed: no table / any error = off. */
export async function appleSignInOn(db?: Db): Promise<boolean> {
  try {
    const rows = await enablementRows('apple_signin', db as never);
    return rows ? resolveClubScope('apple_signin', rows) : false;
  } catch {
    return false;
  }
}

const MEMBER_COLUMNS = 'id, email, name, group_id, status, approved, role, is_academy, apple_sub';

interface AthleteRow extends SignInMember {
  approved: boolean | null;
  apple_sub: string | null;
}

/** Same rule as the email code (api/auth/email-code memberFor): approved, not removed or disconnected. */
export function isSignInEligible(row: Pick<AthleteRow, 'approved' | 'status'>): boolean {
  return row.approved === true && row.status !== 'removed' && row.status !== 'disconnected';
}

export type AppleMatch =
  | { kind: 'member'; member: SignInMember; via: 'sub' | 'email' }
  | { kind: 'closed' }
  | { kind: 'not-linked' }
  | { kind: 'not-ready' };

/**
 * Who this Apple identity is, in order:
 *   1. the athlete row already holding this `apple_sub`;
 *   2. else, ONLY when Apple says the email is verified and it is not a Hide-My-Email relay
 *      address, the ONE athlete row with exactly that email — and the sub is stored on it
 *      (only if that row has no apple_sub yet), so the next sign-in matches by sub;
 *   3. else not linked. No account is created here: joining stays the existing
 *      /register → staff approval path.
 */
export async function matchAppleIdentity(db: Db, claims: AppleClaims): Promise<AppleMatch> {
  const bySub = await db.from('athletes').select(MEMBER_COLUMNS).eq('apple_sub', claims.sub).limit(2);
  if (bySub.error) {
    if (isMissingColumn(bySub.error, 'apple_sub')) return { kind: 'not-ready' };
    throw bySub.error;
  }
  const subRows = (bySub.data || []) as AthleteRow[];
  if (subRows.length === 1) {
    const row = subRows[0];
    if (!isSignInEligible(row) || !row.email) return { kind: 'closed' };
    return { kind: 'member', member: toMember(row), via: 'sub' };
  }
  // Two rows on one sub cannot happen with the unique index (migration 398); refuse rather than pick.
  if (subRows.length > 1) return { kind: 'not-linked' };

  if (!claims.email || !claims.emailVerified || claims.isPrivateEmail) return { kind: 'not-linked' };
  const byEmail = await db.from('athletes').select(MEMBER_COLUMNS).eq('email', claims.email).limit(2);
  if (byEmail.error) throw byEmail.error;
  const emailRows = (byEmail.data || []) as AthleteRow[];
  if (emailRows.length !== 1) return { kind: 'not-linked' };
  const row = emailRows[0];
  // That account is already tied to a DIFFERENT Apple ID: never re-point it from here.
  if (row.apple_sub && row.apple_sub !== claims.sub) return { kind: 'not-linked' };
  if (!isSignInEligible(row)) return { kind: 'closed' };
  if (!row.apple_sub) {
    // Conditional on still-null, so two racing first sign-ins can't overwrite each other.
    const linked = await db.from('athletes').update({ apple_sub: claims.sub }).eq('id', row.id).is('apple_sub', null).select('id');
    if (linked.error || !linked.data || linked.data.length === 0) return { kind: 'not-linked' };
  }
  return { kind: 'member', member: toMember(row), via: 'email' };
}

export type AppleLinkResult = { ok: true } | { ok: false; error: 'apple-taken' | 'already-linked' | 'not-ready' | 'no-athlete' };

/**
 * A signed-in member ties their Apple ID to their own row (for a Hide-My-Email account, the only way
 * to link). Refuses a sub that is on another row, and a row already tied to a different sub.
 */
export async function linkAppleToAthlete(db: Db, athleteId: string, sub: string): Promise<AppleLinkResult> {
  const taken = await db.from('athletes').select('id').eq('apple_sub', sub).limit(1);
  if (taken.error) return isMissingColumn(taken.error, 'apple_sub') ? { ok: false, error: 'not-ready' } : Promise.reject(taken.error);
  const holder = (taken.data || [])[0] as { id: string } | undefined;
  if (holder && holder.id === athleteId) return { ok: true };
  if (holder) return { ok: false, error: 'apple-taken' };
  const updated = await db.from('athletes').update({ apple_sub: sub }).eq('id', athleteId).is('apple_sub', null).select('id');
  if (updated.error) {
    // The unique index (migration 398) caught a racing link of the same Apple ID.
    if ((updated.error as { code?: string }).code === '23505') return { ok: false, error: 'apple-taken' };
    return Promise.reject(updated.error);
  }
  if (!updated.data || updated.data.length === 0) {
    const self = await db.from('athletes').select('id').eq('id', athleteId).limit(1);
    return { ok: false, error: (self.data || []).length ? 'already-linked' : 'no-athlete' };
  }
  return { ok: true };
}

function toMember(row: AthleteRow): SignInMember {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    group_id: row.group_id ?? null,
    status: row.status ?? null,
    role: row.role ?? null,
    is_academy: row.is_academy ?? null,
  };
}
