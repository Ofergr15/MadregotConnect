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
 * Has any request of this person been turned down? A request carries the athlete id when a
 * sign-in made it, and only the address when the public form did, so both are asked.
 * Null when it cannot be read, which the caller refuses.
 */
async function wasDeclined(athleteId: string, emails: Array<string | null>): Promise<boolean | null> {
  try {
    const db = createServerClient();
    const addresses = [...new Set(emails.filter((e): e is string => !!e).map((e) => e.toLowerCase()))];
    const declined = () => db.from('signup_requests').select('id').in('status', ['rejected', 'declined']);
    const [byId, byEmail] = await Promise.all([
      declined().eq('athlete_id', athleteId).limit(1),
      declined().in('email', addresses).limit(1),
    ]);
    if (byId.error || byEmail.error) {
      console.error('garmin connect: join request unreadable', (byId.error || byEmail.error)?.code);
      return null;
    }
    return !!byId.data?.length || !!byEmail.data?.length;
  } catch (err) {
    console.error('garmin connect: join request unreadable', (err as Error)?.name);
    return null;
  }
}
