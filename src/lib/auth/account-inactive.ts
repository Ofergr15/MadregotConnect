/**
 * "Does the account behind this verified session still exist?" — for GET /api/auth/me's
 * session gate (the native app's SessionGate, 22.12).
 *
 * A member whose account was removed (`status: 'removed'`, lib/admin/purge-athlete) or
 * anonymised (`anonymise_athlete`, migration 193: the row's email becomes
 * `deleted+<uuid>@invalid`, so the JWT's email no longer finds it) can still hold a working
 * session: the auth user is alive, so the refresh keeps succeeding. Before this, auth/me
 * answered 200 `{ membership: 'none' }` and every other route 403, and the native app showed a
 * dead-end error card with a retry that could never help.
 *
 * Only callers that opt in with `X-Session-Gate: 1` get the 401: the web's shell fails OPEN on
 * a 401 while a session is present ((app)/layout.tsx), so for the web the 200 'none' answer —
 * which it blocks on with AccessBlocked — stays exactly as it was.
 *
 * The body names nobody: no email, no id, no status.
 */

/** The header the native session gate sends. */
export const SESSION_GATE_HEADER = 'x-session-gate';

/** What requireSession answers when the verified email has no athletes row and no coaches row. */
export const NO_MEMBERSHIP_ERROR = 'No membership found for this account';

/** `anonymise_athlete`'s address (same pattern as lib/account/self-delete DELETED_EMAIL). */
const DELETED_EMAIL = /^deleted\+[0-9a-f-]+@invalid$/i;

export function wantsSessionGate(request: Request): boolean {
  return request.headers.get(SESSION_GATE_HEADER) === '1';
}

/** A row the session resolved to that is no longer an account: removed, or anonymised. */
export function isAccountGone(row: { status?: string | null; email?: string | null; athleteEmail?: string | null }): boolean {
  if (row.status === 'removed') return true;
  return [row.email, row.athleteEmail].some((e) => typeof e === 'string' && DELETED_EMAIL.test(e));
}

export const ACCOUNT_INACTIVE_BODY = { error: 'Account is not active', code: 'account_inactive' } as const;

export function accountInactiveResponse(): Response {
  return Response.json(ACCOUNT_INACTIVE_BODY, { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
}
