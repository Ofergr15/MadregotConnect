import { createClient } from '@supabase/supabase-js';
import { timeStep } from '@/lib/perf/server-timing';
import { verifyAccessTokenLocally } from '@/lib/auth/local-jwt';
import { createServerClient } from '@/lib/supabase/server';
import { canApprove, isSuperUser, STAFF_ROLES } from '@/lib/constants';
import { isCoreRunner } from '@/lib/core-runner';
import { pickAthleteRow, stravaIdFromAuthEmail } from '@/lib/auth/athlete-identity';
import { hasRole, heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { membershipFor, type Membership } from '@/lib/auth/membership';
import { blockedFromApp, openToRemoved, pathnameOf, requiresApproval } from '@/lib/auth/approval-gate';
import { isClosedRow, livingRows } from '@/lib/auth/closed-row';
import { errorCodeForStatus, type ErrorCode } from '@/lib/api-error';
import { looksLikeAthleteId, VIEW_AS_HEADER, VIEW_AS_ID_HEADER, viewAsApplies } from '@/lib/auth/view-as';
import { recordViewAs } from '@/lib/auth/view-as-log';
import { siteCheckAccount } from '@/lib/auth/site-check';
import {
  entryExpiry,
  isTokenExpired,
  resolveCached,
  tokenKey,
} from '@/lib/auth/session-cache';

export { invalidateToken, clearSessionCache } from '@/lib/auth/session-cache';

/** Verified-identity helpers for the social feed routes. */

export interface SessionUser {
  email: string;
  /**
   * The address on the athlete ROW, when it differs from the one above.
   *
   * `email` is the JWT's, and for a Strava login that is the synthetic
   * `strava_<id>@strava.madregot.local` — an internal artefact no human ever
   * typed and no club list will ever contain. Anything that matches a person
   * against an address an ADMIN entered has to compare against this instead, or
   * it can never match anybody: login is Strava-only, so every member's JWT
   * email is synthetic. (Same reason `isSuperUser`/`canApprove` read a row flag.)
   */
  athleteEmail: string | null;
  /** Athlete row id — null for a staff account that has no `athletes` row. */
  athleteId: string | null;
  name: string;
  role: string;
  /**
   * Every role the account holds — `role` first, then `athletes.extra_roles`
   * (migration 127). Optional so a hand-built session (tests, the coaches-only
   * fallback before this existed) still type-checks; read it through `hasRole`.
   */
  roles?: string[];
  groupId: string | null;
  athleteStatus: string | null;
  /**
   * May this account be inside the app — the server's copy of the answer
   * /api/auth/me sends the client. 'none' is impossible here: a session that
   * resolves to no row at all never becomes a SessionUser (403 below).
   *
   * Enforced in `requireSession`, not by each route: until now this decision only
   * existed in a client `useEffect` whose own comment says it fails open, so every
   * route served club content to an unapproved Strava sign-in.
   */
  membership: Exclude<Membership, 'none'>;
  isStaff: boolean;
  /**
   * May "view as" any member. Resolved as `athletes.is_super_user` OR the
   * SUPER_USER_EMAIL literal, because an account signed in through Strava has a
   * synthetic email that can never match a literal — see migration 084.
   */
  isSuperUser: boolean;
  /** May approve registrations and broadcast to the club. Same two sources. */
  canApprove: boolean;
  /**
   * In the club's core squad (הגרעין) — which gates the richer sponsor perks.
   * `athletes.is_core_runner` OR the legacy `role = 'core_runner'`; see
   * src/lib/core-runner.ts for why both, and migration 091.
   */
  isCoreRunner: boolean;
  /**
   * Set when an admin is viewing the app as this athlete (lib/auth/view-as.ts):
   * the admin's real email. Routes that write as a side effect of a read check it
   * and skip the write.
   */
  viewingAsBy?: string;
  /** With `viewingAsBy`: the admin's own athlete id (null = an account with no athlete row). For a list of people. */
  viewingAsById?: string | null;
  /** This phone waits for an approval (lib/auth/phone-step): it reaches only that page. Absent = nothing to wait for. */
  phone?: 'waiting';
}

export type AuthResult =
  | { ok: true; user: SessionUser }
  | { ok: false; status: number; error: string };

/**
 * Columns of `athletes` this resolver needs, minus the optional flag columns.
 *
 * `email` and `strava_athlete_id` are here to be RANKED on, not returned: when a
 * synthetic address matches nothing, the identity is the Strava id, and choosing
 * between candidates needs to see both. The credential columns are deliberately
 * not in this list — presence would sharpen the ranking slightly and is not worth
 * pulling ciphertext through the hottest query in the app.
 */
const ATHLETE_BASE_COLUMNS = 'id, name, email, role, group_id, status, strava_athlete_id';
/** Added by migrations 084 and 091, both applied by hand — so both are optional. */
const ATHLETE_FLAG_COLUMNS = 'is_super_user, is_approver, is_core_runner';
/**
 * The approval column, also optional — it arrived with the registrations queue and
 * a database without it has no approval gate to enforce. Selected separately from
 * the flags so an unapplied 084 cannot take it down with them, because unlike a
 * privilege flag this one decides whether anybody gets in at all.
 */
const ATHLETE_APPROVAL_COLUMN = 'approved';
/**
 * Migration 127's extra roles. Tried first and dropped on its own when it is
 * missing, so an unapplied 127 costs the extra roles and nothing else — folding
 * it into the flag group would have taken the super-user flag down with it.
 */
const ATHLETE_ROLES_COLUMN = 'extra_roles';
/** Postgres "column does not exist" — i.e. 084/091 not applied here yet. */
const UNDEFINED_COLUMN = '42703';

interface AthleteRow {
  id: string;
  email?: string | null;
  strava_athlete_id?: number | null;
  name: string | null;
  role: string | null;
  group_id: string | null;
  status: string | null;
  approved?: boolean | null;
  is_super_user?: boolean | null;
  is_approver?: boolean | null;
  is_core_runner?: boolean | null;
  extra_roles?: string[] | null;
}

/**
 * The athlete rows that could belong to this session, newest first.
 *
 * Matched on the email AND, for a Strava login, on the athlete id encoded in the
 * synthetic address. The email alone is not an identity here: Strava sends no
 * address, so `strava_<id>@strava.madregot.local` is one the app invented, and the
 * member's row is keyed on their REAL email as soon as anybody corrects it. When
 * that happened the session resolved to nothing and every route answered 403 — the
 * app told a fully approved member "this account is not connected to a membership",
 * with no way back in, because a Strava sign-in is the only door. See
 * src/lib/auth/athlete-identity.ts, whose header describes this exact defect as
 * fixed in /api/auth/resolve-role; requireSession replaced that resolver as the
 * gate and did not carry the fix over.
 *
 * Asks for the migration-084 privilege flags and, if this database does not have
 * them yet, retries without. Worth the branch rather than just requiring the
 * migration first: this is the query every authenticated request depends on, and
 * a missing column here is not a degraded feature but a 403 on every route in the
 * app. The retry only ever runs on the error path, so a migrated database pays
 * nothing, and the fallback still yields a working session — just one where the
 * email literals are the only source of privilege, which is the behaviour that
 * shipped before 084.
 */
async function fetchAthleteRows(
  supabase: ReturnType<typeof createServerClient>,
  email: string,
  /** Look one row up by id instead (view-as, lib/auth/view-as.ts). */
  byId?: string,
): Promise<AthleteRead> {
  // Cast rather than `.returns<AthleteRow[]>()`: the column list is a runtime
  // string, so Supabase's generic can't infer the row shape from it anyway, and
  // `.returns` is one more method every test fake of this chain would have to
  // grow for no added safety.
  const stravaId = stravaIdFromAuthEmail(email);
  const query = async (columns: string) => {
    const base = supabase.from('athletes').select(columns);
    // `.or` only when there is a second thing to match. A real address must keep
    // resolving on exactly one column, so an ordinary login cannot start matching
    // rows for a reason it never used to.
    const filtered = byId
      ? base.eq('id', byId)
      : stravaId
        ? base.or(`email.eq.${email},strava_athlete_id.eq.${stravaId}`)
        : base.eq('email', email);
    try {
      const { data, error } = await filtered.order('created_at', { ascending: false });
      return { rows: (data || []) as unknown as AthleteRow[], error };
    } catch (err) {
      // A thrown fetch (network, aborted) is a failed read, never "no rows".
      return { rows: [] as AthleteRow[], error: { code: 'fetch_threw', message: err instanceof Error ? err.message : String(err) } };
    }
  };

  // Widest first, then drop one optional group at a time. Order matters: `approved`
  // outlives the privilege flags, because losing it means the approval gate stops
  // being enforceable while losing a flag only costs somebody a menu.
  const attempts: Array<{ columns: string; approvalKnown: boolean; warn?: string }> = [
    {
      columns: `${ATHLETE_BASE_COLUMNS}, ${ATHLETE_APPROVAL_COLUMN}, ${ATHLETE_FLAG_COLUMNS}, ${ATHLETE_ROLES_COLUMN}`,
      approvalKnown: true,
    },
    {
      columns: `${ATHLETE_BASE_COLUMNS}, ${ATHLETE_APPROVAL_COLUMN}, ${ATHLETE_FLAG_COLUMNS}`,
      approvalKnown: true,
      warn: '[auth] migration 127 not applied; athletes.extra_roles unavailable',
    },
    {
      columns: `${ATHLETE_BASE_COLUMNS}, ${ATHLETE_APPROVAL_COLUMN}`,
      approvalKnown: true,
      warn: '[auth] migration 084/091 not applied; athlete flag columns unavailable',
    },
    {
      columns: ATHLETE_BASE_COLUMNS,
      // Nothing to enforce: a database with no `approved` column has never had an
      // approval decision recorded in it, and treating every member as unapproved
      // would lock the whole club out over a missing migration.
      approvalKnown: false,
      warn: '[auth] athletes.approved unavailable; the approval gate is OFF for this database',
    },
  ];

  for (const attempt of attempts) {
    const result = await query(attempt.columns);
    if (!result.error) {
      if (attempt.warn) console.warn(attempt.warn);
      return { rows: result.rows, approvalKnown: attempt.approvalKnown };
    }
    // Anything other than a missing column is a real failure — retrying with fewer
    // columns would not fix it, and it must not read as "no such member". `failed`
    // says so to every caller: a timeout (57014), a PostgREST 5xx or a thrown fetch is
    // a 503 upstream, never the 403 "No membership found" (which the native app's
    // session gate turns into a sign-out via auth/me's `account_inactive`).
    if (result.error.code !== UNDEFINED_COLUMN) {
      console.warn('[auth] athletes read failed', { code: result.error.code });
      return { rows: [], approvalKnown: false, failed: true };
    }
  }
  // Even the base columns are missing: nothing was read, so nothing is proven.
  return { rows: [], approvalKnown: false, failed: true };
}

/**
 * An athletes read. `failed` = the read did not succeed (an error other than a missing
 * column, or a thrown fetch): `rows` is then empty but proves NOTHING — callers answer
 * 503, never "no such member".
 */
type AthleteRead = { rows: AthleteRow[]; approvalKnown: boolean; failed?: boolean };

/** What resolveSession answers when a membership read failed (retryable, never cached: not ok). */
const READ_FAILED: AuthResult = { ok: false, status: 503, error: 'Could not verify session, try again' };

function bearerToken(request: Request): string {
  const header = request.headers.get('authorization') || '';
  if (!/^bearer\s+/i.test(header)) return '';
  return header.replace(/^bearer\s+/i, '').trim();
}

/**
 * Resolve the caller from their Supabase JWT. Succeeds for any authenticated user,
 * including staff accounts that have no `athletes` row (legacy `coaches` records).
 * Use for reads.
 *
 * Memoised per instance (see lib/auth/session-cache.ts) because this runs on
 * every authenticated request and costs two sequential remote round trips —
 * which a page firing 16 requests used to pay 16 times over for one session.
 * A verified result is reused for at most DEFAULT_TTL_MS, and never past the
 * token's own expiry, so a role change or deactivation takes effect within that
 * window rather than immediately; `invalidateToken` is there for the routes
 * that knowingly change what it says.
 */
export async function requireSession(request: Request): Promise<AuthResult> {
  return timeStep('auth', () => requireSessionUntimed(request));
}

/**
 * Sessions of removed members already logged as refused. Keyed by the memoised session object, so
 * one line per session per cache period (lib/auth/session-cache.ts), and nothing to clean up.
 */
const removedLogged = new WeakSet<SessionUser>();

async function requireSessionUntimed(request: Request): Promise<AuthResult> {
  const token = bearerToken(request);
  if (!token) return { ok: false, status: 401, error: 'Missing bearer token' };

  const check = siteCheckAccount(token, request.method, pathnameOf(request));
  if (check) return siteCheckSession(check);

  // A token that says it has already expired can't be rescued by verifying it,
  // so fail here instead of spending a round trip to be told the same thing.
  if (isTokenExpired(token)) return { ok: false, status: 401, error: 'Invalid or expired session' };

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return { ok: false, status: 500, error: 'Supabase not configured' };

  const result = await resolveCached(
    tokenKey(token),
    entryExpiry(token),
    async () => withPhoneStep(await resolveSession(token, url, anonKey), token),
    // A phone that waits is asked about again each time: it opens the moment it is approved.
    (result) => result.ok && result.user.phone !== 'waiting',
  );
  if (!result.ok) return result;

  // AFTER the cache, never inside the resolver: the cache key is the token, so a
  // decision that depends on the PATH cannot live in the memoised value — the first
  // request of a session would decide it for every route the session then calls.
  // Two errors, because the waiting screen says different things: 'pending' is "an
  // approval is coming", 'inactive' is "nothing is coming".
  const blocked = blockedFromApp(result.user);
  const path = pathnameOf(request);
  const open = result.user.athleteStatus === 'removed' ? openToRemoved(path) : !requiresApproval(path);
  if (blocked && !open) {
    if (result.user.athleteStatus === 'removed' && !removedLogged.has(result.user)) {
      removedLogged.add(result.user);
      // The id only: enough to find somebody locked out by an old mistake in the data.
      console.warn('[auth] removed member refused', { athleteId: result.user.athleteId });
    }
    return { ok: false, status: 403, error: blocked };
  }
  if (result.user.phone === 'waiting') {
    const { openWhilePhoneWaits } = await import('@/lib/auth/phone-step');
    // The answer the installed apps already know as "waiting".
    if (!openWhilePhoneWaits(path)) return { ok: false, status: 403, error: 'pending_approval' };
  }
  // Also after the cache, for the same reason: it depends on the request's header.
  const viewed = await viewAsSession(request, result.user);
  return viewed ?? result;
}

/** The new-phone step of staff (lib/auth/phone-step). Not even loaded before the server's own setting is `on`. */
async function withPhoneStep(result: AuthResult, token: string): Promise<AuthResult> {
  if (process.env.STAFF_PHONE_STEP !== 'on' || !result.ok) return result;
  const { phoneState } = await import('@/lib/auth/phone-step');
  const state = await phoneState(createServerClient(), result.user, token);
  if (state === 'unread') return READ_FAILED;
  if (state === 'ended') return { ok: false, status: 401, error: 'Invalid or expired session' };
  return state === 'waiting' ? { ok: true, user: { ...result.user, phone: 'waiting' } } : result;
}

/** The hourly check's own account (lib/auth/site-check), with its role and none of the owner's or an approver's marks. */
async function siteCheckSession(account: string): Promise<AuthResult> {
  if (account === 'refused') return { ok: false, status: 403, error: 'forbidden' };
  const read = await fetchAthleteRows(createServerClient(), '', account);
  if (read.failed) return READ_FAILED;
  const row = read.rows[0];
  if (!row) return { ok: false, status: 403, error: 'forbidden' };
  const user = { ...athleteSessionUser(row, row.email || '', read.approvalKnown), isSuperUser: false, canApprove: false };
  const blocked = blockedFromApp(user);
  return blocked ? { ok: false, status: 403, error: blocked } : { ok: true, user };
}

/** The session for one athlete row: what every route reads as "who is asking". */
function athleteSessionUser(row: AthleteRow, email: string, approvalKnown: boolean): SessionUser {
  // A removed row carries no right of any kind, on the exempt routes too: whatever role or flag it
  // still holds reads as a plain runner, and no address list is consulted for it.
  const closed = isClosedRow(row, email);
  const athlete: AthleteRow = closed
    ? { ...row, role: 'runner', extra_roles: null, is_super_user: false, is_approver: false, is_core_runner: false }
    : row;
  const role = athlete.role || 'runner';
  const roles = heldRoles(role, athlete.extra_roles);
  const isStaffHere = STAFF_ROLES.includes(role) || holdsStaffRole(roles);
  const isSuperHere = athlete.is_super_user === true || isSuperUser(email) || isSuperUser(athlete.email);
  // Staff and super users are never pending-blocked (owner rule, 2026-12-02).
  const staffOrSuper = isStaffHere || isSuperHere;
  return {
    email,
    athleteEmail: athlete.email && athlete.email !== email ? athlete.email : null,
    athleteId: athlete.id,
    name: athlete.name || '',
    role,
    roles,
    groupId: athlete.group_id || null,
    athleteStatus: athlete.status || null,
    // The same predicate /api/auth/me sends and the layout blocks on, resolved
    // here so the SERVER can act on it too — see lib/auth/approval-gate.ts.
    // 'active' when the column could not be read: a database with no `approved`
    // has no approval to enforce, and guessing "unapproved" locks out the club.
    membership: approvalKnown ? membershipFor(athlete, staffOrSuper) : 'active',
    // Any held role, not just the primary one: an academy manager's primary
    // role is still `runner` (the enum has no manager value).
    isStaff: STAFF_ROLES.includes(role) || holdsStaffRole(roles),
    // Either source is enough. The row flag exists for accounts whose email
    // can never match a literal (Strava signups); the literal stays so this
    // is purely additive and nobody loses access if a flag is unset.
    // The row's own address counts too: a native Strava/Apple sign-in carries a
    // synthetic session email, so the owner lost every management screen in the
    // app (2026-11-24) while the same row worked on the web.
    isSuperUser: isSuperHere,
    canApprove: !closed && (athlete.is_approver === true || canApprove(email) || canApprove(athlete.email)),
    // Reads the legacy role too, so this is right before 091 is applied.
    isCoreRunner: isCoreRunner(athlete),
  };
}

/**
 * "View as this person" (lib/auth/view-as.ts): an admin's verified session,
 * answered as the athlete they picked. The header means nothing from anybody who
 * is not an admin, and nothing on the deny-listed paths.
 */
async function viewAsSession(request: Request, real: SessionUser): Promise<AuthResult | null> {
  const asId = request.headers.get(VIEW_AS_HEADER);
  if (!asId || !mayViewAs(real) || !viewAsApplies(pathnameOf(request))) return null;
  if (!looksLikeAthleteId(asId)) return { ok: false, status: 400, error: 'Bad view-as id' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return { ok: false, status: 403, error: 'view_as_read_only' };
  }
  const read = await fetchAthleteRows(createServerClient(), '', asId);
  if (read.failed) return READ_FAILED;
  const { rows, approvalKnown } = read;
  const athlete = rows[0];
  if (!athlete) return { ok: false, status: 404, error: 'Viewed athlete not found' };
  recordViewAs({ viewer: real.athleteId, viewed: athlete.id, viewId: request.headers.get(VIEW_AS_ID_HEADER) });
  // Their own address, so nothing keyed on the email (the super-user list, the
  // approver list) carries the real user's privileges into the view.
  const user = athleteSessionUser(athlete, athlete.email || '', approvalKnown);
  return { ok: true, user: { ...user, isSuperUser: false, canApprove: false, viewingAsBy: real.email, viewingAsById: real.athleteId } };
}

/**
 * May this (real) session view the app as somebody else? Admins: the role, held
 * as primary or extra, or the super user — the same test the admin-only routes
 * make (admin/roles, admin/notifications).
 */
export function mayViewAs(user: Pick<SessionUser, 'isSuperUser' | 'role' | 'roles'>): boolean {
  return user.isSuperUser || hasRole(user, 'admin');
}

/** The `email` claim of a JWT, lower-cased, without verifying anything — see resolveSession. */
function claimedEmail(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as { email?: unknown };
    return typeof json.email === 'string' ? json.email.toLowerCase().trim() || null : null;
  } catch {
    return null;
  }
}

/** The uncached resolution: verify the JWT, then find the membership row. */
async function resolveSession(token: string, url: string, anonKey: string): Promise<AuthResult> {
  let email = '';
  // The membership row is looked up WHILE the token is verified, not after (2026-10-20
  // speed pass: the two in a row were ~0.8 s before every cold request did anything).
  // The address comes from the token's own payload, unverified at this point — so its
  // answer is used only if verification returns the very same address; otherwise it is
  // thrown away and the row is read for the verified one.
  const claimed = claimedEmail(token);
  const early = claimed ? fetchAthleteRows(createServerClient(), claimed).catch(() => null) : null;
  // Local first (lib/auth/local-jwt.ts): the signature against the project's
  // cached JWKS. `invalid` is the same 401 the network check would give; only a
  // `fallback` (no JWKS, legacy HS256, unknown kid) pays the getUser round trip.
  const local = await verifyAccessTokenLocally(token, url);
  if (local.kind === 'invalid') {
    console.warn('[auth] local JWT check rejected a token', { reason: local.reason });
    return { ok: false, status: 401, error: 'Invalid or expired session' };
  }
  if (local.kind === 'valid') email = local.email;
  else try {
    const { data, error } = await createClient(url, anonKey).auth.getUser(token);
    if (error) {
      // Log it. This used to discard the error, which made two very different
      // failures indistinguishable from the outside: a token that really is
      // bad, and Supabase Auth throttling or being briefly unavailable. Both
      // surfaced as "Invalid or expired session" on every gated route at once,
      // so the app went blank with nothing to go on. Observed live: a JWT with
      // nine minutes left on its `exp` 401'ing on every route while the open
      // routes kept serving.
      console.warn('[auth] getUser rejected a token', {
        status: error.status,
        code: (error as { code?: string }).code,
        message: error.message,
      });
      // Only an upstream 4xx is evidence about the TOKEN. A 429 or a 5xx is
      // evidence about the auth service, and answering 401 for that tells the
      // client to stop trusting a session that is in fact fine. 503 says
      // "ask again", which is what a caller should actually do.
      const upstream = error.status ?? 0;
      if (upstream === 429 || upstream >= 500) {
        return { ok: false, status: 503, error: 'Could not verify session, try again' };
      }
      return { ok: false, status: 401, error: 'Invalid or expired session' };
    }
    email = (data?.user?.email || '').toLowerCase().trim();
  } catch (err) {
    // Network-level failure reaching the auth service — never the token's
    // fault, so this one is unconditionally 503.
    console.warn('[auth] getUser threw', err instanceof Error ? err.message : err);
    return { ok: false, status: 503, error: 'Could not verify session, try again' };
  }
  if (!email) return { ok: false, status: 401, error: 'Session has no email' };

  const supabase = createServerClient();

  // NOT `.maybeSingle()`. That errors (PGRST116) on more than one row rather than
  // returning the first, and since the error is discarded here the row would read
  // as absent — so a single duplicated email would fall through to the coaches
  // lookup and 403 "No membership found" on EVERY authenticated route in the app.
  // Total lockout, from a data condition the app itself created for years.
  // Migration 079 makes duplicates impossible in a fresh database, but this is the
  // hottest path in the app and it should not depend on that.
  //
  // Prefer an active row, then the newest, which is how /api/auth/resolve-role
  // picks among duplicates too — so the athleteId in the session matches the one
  // sign-in handed the client.
  const pre = claimed === email && early ? await early : null;
  const read = pre ?? await fetchAthleteRows(supabase, email);
  if (read.failed) return READ_FAILED;
  const { rows, approvalKnown } = read;
  const stravaId = stravaIdFromAuthEmail(email);
  // For a Strava login the ranker decides, because it is the one that knows the
  // Strava id IS the identity — and it is what the OAuth callback itself uses, so
  // the session agrees with the row sign-in handed the client. Everyone else keeps
  // the previous rule untouched: prefer an active row, then the newest. A removed row is
  // last in both: it answers only when it is the only one.
  const athlete = stravaId
    ? pickAthleteRow(rows, stravaId)
    : rows.find((r) => r.status === 'active') || livingRows(rows)[0];

  if (athlete) return { ok: true, user: athleteSessionUser(athlete, email, approvalKnown) };

  // Fallback for legacy staff that live only in `coaches` (same fallback order as
  // /api/auth/me). Same reason as above for taking the first row rather than
  // .maybeSingle(): a duplicate must not read as "no such coach".
  // A failed coaches read proves nothing either: 503, never "No membership found".
  type CoachRow = { id: string; name: string | null; role: string | null };
  let coachRows = null as CoachRow[] | null;
  try {
    const { data, error } = await supabase
      .from('coaches')
      .select('id, name, role')
      .eq('email', email)
      .limit(1);
    if (error) {
      console.warn('[auth] coaches read failed', { code: error.code });
      return READ_FAILED;
    }
    coachRows = data as unknown as CoachRow[] | null;
  } catch {
    return READ_FAILED;
  }

  const coach = (coachRows || [])[0];

  if (coach) {
    const role = coach.role || 'coach';
    return {
      ok: true,
      user: {
        email,
        // A `coaches`-only record always has a real address, and it is `email`.
        athleteEmail: null,
        athleteId: null,
        name: coach.name || '',
        role,
        roles: [role],
        groupId: null,
        athleteStatus: null,
        // A legacy `coaches` record is staff by definition; there is no athlete row
        // to have been approved, and there never was an approval step for them.
        membership: 'active',
        isStaff: true,
        // No athlete row means no גרעין membership to read. The flag lives on
        // `athletes`, and a coaches-only record is not a club member — they get
        // the full perk catalogue below via isStaff, not via the tier.
        isCoreRunner: false,
        // No athlete row means no flag to read, so a legacy `coaches`-only
        // account is still governed by the literals alone. Those accounts all
        // have real addresses — the synthetic-email problem arrives with Strava
        // signups, which always create an athlete row.
        isSuperUser: isSuperUser(email),
        canApprove: canApprove(email),
      },
    };
  }

  // Nobody has this exact address: a member may have it in other letters (`signin_any_case`, lib/auth/email-row).
  if (!stravaId) try {
    const { memberInOtherLetters } = await import('@/lib/auth/email-row');
    const other = await memberInOtherLetters(supabase, email);
    if (other && other !== 'many') {
      const again = await fetchAthleteRows(supabase, '', other.id);
      if (again.failed) return READ_FAILED;
      if (again.rows[0]) return { ok: true, user: athleteSessionUser(again.rows[0], email, again.approvalKnown) };
    }
  } catch { return READ_FAILED; }

  // Reached only when BOTH reads succeeded and nothing matches this EMAIL. Not proof the
  // account is gone (a living row's email can change): auth/me's `account_inactive` reads the
  // session's own athlete row by id before it says so (lib/auth/account-inactive).
  return { ok: false, status: 403, error: 'No membership found for this account' };
}

/**
 * Like `requireSession`, but additionally requires an ACTIVE athlete row — i.e. a
 * real club member who can be named as the author of a like, comment, or post.
 * Use for writes.
 */
export async function requireAthlete(
  request: Request,
): Promise<
  | { ok: true; user: SessionUser & { athleteId: string } }
  | { ok: false; status: number; error: string }
> {
  const result = await requireSession(request);
  if (!result.ok) return result;

  if (!result.user.athleteId) {
    return { ok: false, status: 403, error: 'This account has no athlete profile' };
  }

  if (result.user.athleteStatus !== 'active') {
    return { ok: false, status: 403, error: 'Account is not active' };
  }

  return { ok: true, user: { ...result.user, athleteId: result.user.athleteId } };
}

/** Standard error response for a failed auth check. */
/** The stable `code` (lib/api-error.ts) for each `error` the session gates produce. */
const AUTH_ERROR_CODES: Record<string, ErrorCode> = {
  'Missing bearer token': 'unauthenticated',
  'Invalid or expired session': 'session_invalid',
  'Session has no email': 'session_invalid',
  'Could not verify session, try again': 'auth_unavailable',
  'Bad view-as id': 'bad_request',
  view_as_read_only: 'view_as_read_only',
  'Viewed athlete not found': 'not_found',
  pending: 'pending',
  pending_approval: 'pending',
  inactive: 'inactive',
  // What blockedFromApp actually answers for a revoked account.
  'account-inactive': 'inactive',
  'Staff access required': 'staff_required',
};

export function authErrorCode(result: { status: number; error: string }): ErrorCode {
  return AUTH_ERROR_CODES[result.error] ?? errorCodeForStatus(result.status);
}

export function authError(result: { status: number; error: string }): Response {
  return Response.json({ error: result.error, code: authErrorCode(result) }, { status: result.status });
}
