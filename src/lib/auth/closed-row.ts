import { isSuperUser } from '@/lib/constants';
import { pickAthleteRow, stravaIdFromAuthEmail, type IdentityRow } from '@/lib/auth/athlete-identity';

/**
 * A row staff removed is CLOSED: no club route, no staff / admin / approver right, no new session.
 * One rule for every resolver (requireSession, the photo routes, the doors that mint a session).
 *
 * The one exception is the owner's address (SUPER_USER_EMAIL, in the code, not on the row): his
 * powers never came from the row, so a removal of his own row by mistake must not lock him out of
 * the screen that undoes it. The other flags and lists (is_super_user, is_approver,
 * APPROVER_EMAILS) do not survive a removal.
 */
export function isClosedRow(row: { status?: string | null; email?: string | null }, sessionEmail?: string | null): boolean {
  return row.status === 'removed' && !isSuperUser(row.email) && !isSuperUser(sessionEmail);
}

/** Rows to choose from: a removed duplicate never stands in for a row that is still here. */
export function livingRows<T extends { status?: string | null }>(rows: T[]): T[] {
  const living = rows.filter((r) => r.status !== 'removed');
  return living.length ? living : rows;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

/**
 * Does this sign-in address lead ONLY to a removed row? For the doors that mint or refresh a session
 * from an address alone. True only on proof: no row, or a failed read, is false (nobody living is
 * locked out by a bad read, and a session for a closed row opens nothing anyway).
 */
export async function isClosedLogin(db: Db, authEmail: string | null | undefined): Promise<boolean> {
  const email = (authEmail || '').toLowerCase().trim();
  if (!email) return false;
  try {
    const stravaId = stravaIdFromAuthEmail(email);
    const base = db.from('athletes').select('id, email, role, status, created_at, strava_athlete_id');
    // `.or` only for an address of our own shape (digits), so nothing can be smuggled into the filter.
    const { data, error } = await (stravaId ? base.or(`email.eq.${email},strava_athlete_id.eq.${stravaId}`) : base.eq('email', email));
    if (error || !Array.isArray(data)) return false;
    const row = pickAthleteRow(data as IdentityRow[], stravaId);
    return !!row && isClosedRow(row, email);
  } catch {
    return false;
  }
}

/** Of these people, who was removed from the club. A failed read names nobody. */
export async function closedAmong(db: Db, athleteIds: readonly string[]): Promise<string[]> {
  if (!athleteIds.length) return [];
  const { data } = await db.from('athletes').select('id, email, status').in('id', [...athleteIds]);
  return ((data ?? []) as Array<{ id: string; status?: string | null; email?: string | null }>).filter((row) => isClosedRow(row)).map((row) => row.id);
}

/** The same for one athlete id: an action token in an old notification outlives the membership. */
export async function isClosedAthlete(db: Db, athleteId: string): Promise<boolean> {
  try {
    const { data } = await db.from('athletes').select('status, email').eq('id', athleteId).maybeSingle();
    return !!data && isClosedRow(data as { status?: string | null; email?: string | null });
  } catch {
    return false;
  }
}
