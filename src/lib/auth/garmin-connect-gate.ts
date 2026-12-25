import { authError, requireSession, type SessionUser } from '@/lib/auth-session';
import { createServerClient } from '@/lib/supabase/server';
import { DELETED_EMAIL } from '@/lib/account/self-delete';
import { ACCOUNT_NOT_ACTIVE } from '@/lib/auth/account-inactive';

/**
 * Who may connect Garmin from the iPhone: an active athlete, or somebody whose own join
 * request is still waiting. For /api/me/data-sources/garmin/sso and /ticket ONLY; every
 * other route keeps `requireAthlete`.
 *
 * Owner rule 2026-12-02 / 12-03 (lib/auth/approval-gate.ts): a pending member may connect
 * and sync THEIR OWN watch account, and the app's waiting screen offers it. The path gate
 * let them through and `requireAthlete` then answered 403, because a new sign-up is
 * `status = 'invited'`. What they connect does not reach the club, and no workout reaches
 * their watch, until they are approved (lib/auth/pending-athletes.ts, lib/watch/approved.ts).
 *
 * "Waiting" is `membership === 'pending'` (lib/auth/membership.ts), minus two groups that
 * reading includes:
 *  - a DECLINED request. Declining stamps `signup_requests` and leaves the athlete row at
 *    `approved = false`, so the row alone cannot tell the two apart;
 *  - a row whose status says it left ('removed', 'disconnected', …) or an anonymised one.
 *
 * Only ever the caller's own row: there is no id to pass, and view-as is refused.
 */
export type ConnectAuth =
  | { ok: true; user: SessionUser & { athleteId: string } }
  | { ok: false; status: number; error: string; code?: string };

/** The app switches on this: the account is the problem, not the session. */
export { ACCOUNT_NOT_ACTIVE };
const notActive = { ok: false, status: 403, error: 'Account is not active', code: ACCOUNT_NOT_ACTIVE } as const;

/** Statuses a row can hold while its request waits. Anything else is not somebody new. */
const WAITING_STATUSES = ['invited', 'active'];

export async function requireAthleteOrPending(request: Request): Promise<ConnectAuth> {
  const result = await requireSession(request);
  if (!result.ok) return result;
  const { user } = result;
  if (user.viewingAsBy) return { ok: false, status: 403, error: 'view_as_read_only' };
  if (!user.athleteId) return { ok: false, status: 403, error: 'This account has no athlete profile' };
  if (DELETED_EMAIL.test(user.athleteEmail || user.email)) return notActive;

  const ok = { ok: true, user: { ...user, athleteId: user.athleteId } } as const;
  if (user.membership !== 'pending') return user.athleteStatus === 'active' ? ok : notActive;
  if (!WAITING_STATUSES.includes(user.athleteStatus || '')) return notActive;

  const declined = await wasDeclined(user.athleteId, [user.email, user.athleteEmail]);
  if (declined === null) return { ok: false, status: 503, error: 'Could not check the join request, try again' };
  return declined ? notActive : ok;
}

/** The refusal, with its `code` when this gate has a more exact one than the session gates do. */
export function requireAthleteOrPendingError(result: { status: number; error: string; code?: string }): Response {
  if (!result.code) return authError(result);
  return Response.json({ error: result.error, code: result.code }, { status: result.status });
}

/**
 * Is the last word on this person's requests a "no"? Somebody declined once may ask again, and
 * the newer request that waits is then what counts. A request carries the athlete id when a
 * sign-in made it, and only the address when the public form did, so both are asked.
 * Null when it cannot be read, which the caller refuses.
 */
async function wasDeclined(athleteId: string, emails: Array<string | null>): Promise<boolean | null> {
  try {
    const db = createServerClient();
    const addresses = [...new Set(emails.filter((e): e is string => !!e).map((e) => e.toLowerCase()))];
    const requests = () => db.from('signup_requests').select('created_at');
    const declined = () => requests().in('status', ['rejected', 'declined']);
    const waiting = () => requests().eq('status', 'pending');
    const newest = { ascending: false };
    const reads = await Promise.all([
      declined().eq('athlete_id', athleteId).order('created_at', newest).limit(1),
      declined().in('email', addresses).order('created_at', newest).limit(1),
      waiting().eq('athlete_id', athleteId).order('created_at', newest).limit(1),
      waiting().in('email', addresses).order('created_at', newest).limit(1),
    ]);
    const error = reads.find((r) => r.error)?.error;
    if (error) {
      console.error('garmin connect: join request unreadable', error.code);
      return null;
    }
    const [noById, noByEmail, openById, openByEmail] = reads.map((r) => (r.data ?? []) as Array<{ created_at: string }>);
    const nos = [...noById, ...noByEmail].map((r) => Date.parse(r.created_at));
    if (!nos.length) return false;
    const open = [...openById, ...openByEmail].map((r) => Date.parse(r.created_at));
    return !open.some((at) => nos.every((no) => at > no));
  } catch (err) {
    console.error('garmin connect: join request unreadable', (err as Error)?.name);
    return null;
  }
}
