import { BACK_IN, writeDated } from '@/lib/admin/leaving-date';

/**
 * "Does the account behind this verified session still exist?" — for GET /api/auth/me's
 * session gate (the native app's SessionGate, 22.12).
 *
 * A member whose account was removed (`status: 'removed'`, lib/admin/purge-athlete) or
 * anonymised (`anonymise_athlete`, migration 193: the row's email becomes
 * `deleted+<uuid>@invalid`) can still hold a working session: the auth user is alive, so the
 * refresh keeps succeeding. Before this, auth/me answered 200 `{ membership: 'none' }` and every
 * other route 403, and the native app showed a dead end with a retry that could never help.
 *
 * THE APP SIGNS OUT ON `account_inactive` AND TRUSTS IT COMPLETELY, so it is sent only on proof
 * about the session's OWN athlete row, read by id:
 *  - "No membership found" (requireSession) means no row matches the session's EMAIL. That is
 *    NOT proof: a living row's email changes (athletes/connect rewrites it, staff correct
 *    addresses by hand), and a session is matched on the address it was minted with — for an
 *    Apple sign-in too (mintMemberSession mints the auth user on the row's email, then every
 *    request matches by that email; only a Strava login also matches on the Strava id).
 *  - So the gate names its athlete (`X-Session-Athlete: <id>`, the id the session was minted
 *    with), and the id is trusted only when the verified token itself carries the same id
 *    (`user_metadata.athlete_id`, written by mintMemberSession before the token is minted). A
 *    header that is missing, malformed or not the token's own id is ignored: the caller can only
 *    ask about its own account, so the header is no oracle for whether some other id is deleted,
 *    and it never grants access or changes who the caller is.
 *  - That row read by id: missing (hard-deleted), `status: 'removed'` or an anonymised address →
 *    `account_inactive`. Alive in any other state → no 401 (the email moved; logged with the id
 *    only). The read failed → 503, never a guess.
 *
 * Only callers that opt in with `X-Session-Gate: 1` can get the 401: the web's shell fails OPEN
 * on a 401 while a session is present ((app)/layout.tsx), so the web keeps today's answers.
 * The body names nobody: no email, no id, no status.
 */

/** The header the native session gate sends. */
export const SESSION_GATE_HEADER = 'x-session-gate';
/** The athlete id the native session was minted with (sent by the gate only). */
export const SESSION_ATHLETE_HEADER = 'x-session-athlete';

/** What requireSession answers when the verified email has no athletes row and no coaches row. */
export const NO_MEMBERSHIP_ERROR = 'No membership found for this account';

/** `anonymise_athlete`'s address (same pattern as lib/account/self-delete DELETED_EMAIL). */
const DELETED_EMAIL = /^deleted\+[0-9a-f-]+@invalid$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function wantsSessionGate(request: Request): boolean {
  return request.headers.get(SESSION_GATE_HEADER) === '1';
}

/** A row that is no longer an account: removed, or anonymised. */
export function isAccountGone(row: { status?: string | null; email?: string | null; athleteEmail?: string | null }): boolean {
  if (row.status === 'removed') return true;
  return [row.email, row.athleteEmail].some((e) => typeof e === 'string' && DELETED_EMAIL.test(e));
}

/**
 * `user_metadata.athlete_id` of a bearer token, WITHOUT verifying it — call only after
 * requireSession verified this same token (auth/me does).
 */
export function tokenAthleteId(request: Request): string | null {
  const header = request.headers.get('authorization') || '';
  const token = header.replace(/^bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as {
      user_metadata?: { athlete_id?: unknown };
    };
    const id = json.user_metadata?.athlete_id;
    return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The gate's athlete id, only when it is a uuid AND the verified token carries the same id. */
export function trustedSessionAthlete(request: Request): string | null {
  const named = (request.headers.get(SESSION_ATHLETE_HEADER) || '').trim().toLowerCase();
  if (!UUID.test(named)) return null;
  return tokenAthleteId(request) === named ? named : null;
}

export type NamedRowState = 'gone' | 'alive' | 'failed';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

/** The named athlete row, read by id: gone (missing / removed / anonymised), alive, or the read failed. */
export async function namedRowState(db: Db, athleteId: string): Promise<NamedRowState> {
  try {
    const { data, error } = await db.from('athletes').select('id, email, status').eq('id', athleteId).limit(1);
    if (error) return 'failed';
    const row = ((data || []) as Array<{ email?: string | null; status?: string | null }>)[0];
    if (!row) return 'gone';
    return isAccountGone(row) ? 'gone' : 'alive';
  } catch {
    return 'failed';
  }
}

export const ACCOUNT_INACTIVE_BODY = { error: 'Account is not active', code: 'account_inactive' } as const;

/** `extra`: the one line of lib/auth/ended-line, when its switch is on. */
export function accountInactiveResponse(extra: { message?: { he: string; en: string } } = {}): Response {
  return Response.json({ ...ACCOUNT_INACTIVE_BODY, ...extra }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
}

/**
 * The same fact on the routes a person walks through by themselves (join link, connect a watch,
 * sign-up): 403, not the 401 above, which only the session gate asks for and which signs the app
 * out. The app and the web already know this code (lib/auth/garmin-connect-gate).
 */
export const ACCOUNT_NOT_ACTIVE = 'account_not_active';

export function accountNotActiveResponse(): Response {
  return Response.json({ error: 'Account is not active', code: ACCOUNT_NOT_ACTIVE }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
}

/**
 * ONLY STAFF BRING A REMOVED MEMBER BACK. Removal keeps `approved` and `invite_token`, so every
 * self-service write to an athletes row carries this filter in the UPDATE itself (`.or(NOT_REMOVED)`):
 * an earlier read cannot see a removal that lands in between. `status` is nullable, and a bare
 * `neq` would skip a legacy null row.
 *
 * With a `.select(...)` after it, that select must name the filter's own columns: PostgREST runs an `.or()`
 * also on the rows it hands back, and a column that is not among them fails the whole write with 42703. It
 * closed the join link, and the saving of a new Garmin or Strava connection, from 2026-12-25 to 2027-01-01.
 * And never an `.or()` on a column the same write changes: the row comes back as it is after the write, no longer matches,
 * and the winner is told that it wrote nothing. There: plain conditions (`.is()`, `.lt()`, `.not('approved', 'is', true)`), which run once.
 * Pinned by `src/__tests__/orFilterReadsBack.test.ts`.
 */
export const NOT_REMOVED = 'status.is.null,status.neq.removed';

/** The same for `approved`: a public form never rewrites the row of somebody who was let in since it was read. */
export const NOT_APPROVED = 'approved.is.null,approved.eq.false';

/** A guarded UPDATE ... RETURNING that matched nothing: the row changed since it was read. */
export function wroteNothing(data: unknown): boolean {
  return Array.isArray(data) && data.length === 0;
}

/**
 * Staff let a removed person in again with a link (a request approved, the join link sent again):
 * 'removed' becomes 'invited', so the link and the sign-in work — or 'active', for somebody who
 * signed in before and needs no link. Call it from a staff action only. True = this call reopened it.
 * Never a deleted account's row (`deleted+<id>@invalid`): that person signs up anew.
 */
export async function reopenForInvite(db: Db, who: { id: string } | { email: string }, to: 'invited' | 'active' = 'invited'): Promise<boolean> {
  // The leaving date goes with it (lib/admin/leaving-date): the club's numbers count by that date, whatever the status says.
  const { data, error } = await writeDated<{ data: unknown; error: unknown }>({ status: to, ...BACK_IN }, (values) => {
    const q = db.from('athletes').update(values).eq('status', 'removed');
    return ('id' in who ? q.eq('id', who.id).neq('email', `deleted+${who.id}@invalid`) : q.eq('email', who.email)).select('id');
  });
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

/** A read the verdict depends on failed: retryable, same shape as requireSession's 503. */
export function verdictUnavailableResponse(): Response {
  return Response.json({ error: 'Could not verify session, try again', code: 'auth_unavailable' },
    { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
}
