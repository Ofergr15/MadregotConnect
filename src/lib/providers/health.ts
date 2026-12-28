/**
 * Whether a stored Garmin/Strava credential is actually still working.
 *
 * The profile screen used to answer that question with `!!garmin_auth` — i.e.
 * "somebody once connected", which is not the same claim at all. Nothing wrote a
 * failure anywhere, so a revoked Strava app or a changed Garmin password read as
 * "Connected" indefinitely and the athlete's activities simply stopped arriving.
 * Measured 2026-09-11 on prod: one row carrying a Strava credential that has
 * never produced a single activity, displaying "Connected".
 *
 * Migration 101 adds the two timestamps this needs. Everything here is written
 * from the sync routes, which are the only code that ever learns the answer.
 */
import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';

export type Provider = 'garmin' | 'strava';

/** Migration 101's columns as a PostgREST select fragment. */
export const PROVIDER_HEALTH_COLUMNS_101 =
  'garmin_last_sync_at, garmin_auth_failed_at, strava_last_sync_at, strava_auth_failed_at';

/**
 * How long a credential may go unsynced before the UI stops calling it healthy.
 *
 * Garmin is stamped by the 5-minute cron, so for that provider anything beyond a
 * day or two is already suspicious. Strava is not: the cron only repairs Strava
 * rows it already has, so a Strava stamp is written when the member's own phone
 * opens the app (see open-sync.ts) — which means "stale" there can also mean "has
 * not opened the app", and a threshold anywhere near the crons' cadence would
 * accuse half the club of a broken watch.
 *
 * A member can also be injured, travelling or simply not running, and telling them
 * their watch is broken because they took a week off would be worse than saying
 * nothing. Two weeks is past any normal gap and still well inside the point where
 * the athlete has noticed their runs are missing.
 */
export const STALE_AFTER_DAYS = 14;

/**
 * R22 G1 (feedback 197, 155): Garmin is NOT Strava. The 5-minute cron stamps
 * `garmin_last_sync_at` every time Garmin answers the activity list, runs or no runs
 * (garmin/sync-activities, markProviderSynced right after the list call), so a stamp
 * three days old is not a member who took days off: it is hundreds of attempts in a row
 * (every 5 minutes, 02-21 UTC) that all failed without Garmin ever saying "refused" (a token refresh that times out or
 * 5xxs, a hung list call). Those never wrote `garmin_auth_failed_at`, so the member was
 * never told, and the profile only turned `stale` after 14 days: exactly the
 * "connected, nothing synced for 10/14 days" reports. Same number as the academy feed
 * (lib/academy/data-feed GARMIN_STALE_DAYS).
 */
export const GARMIN_STOPPED_AFTER_DAYS = 3;

/** True when Garmin's last good answer is older than GARMIN_STOPPED_AFTER_DAYS (never stamped = unknown, not stopped). */
export function garminSyncStopped(lastSyncAt: string | null | undefined, now: number = Date.now()): boolean {
  const s = lastSyncAt ? Date.parse(lastSyncAt) : NaN;
  if (Number.isNaN(s)) return false;
  return now - s > GARMIN_STOPPED_AFTER_DAYS * 86_400_000;
}

export type ConnectionState =
  /** No credential stored — the "Connect" button. */
  | 'none'
  /**
   * Connected, but never stamped: either the pre-101 window, or a brand new
   * connection whose first sync hasn't finished. Renders as plain "Connected",
   * which is exactly what this screen said before 101 — a fresh deploy must not
   * accuse twenty working accounts of being broken.
   */
  | 'unknown'
  | 'ok'
  | 'stale'
  /** The provider refused the credential: the only state that asks for action. */
  | 'failed';

export interface ProviderHealthInput {
  hasAuth: boolean;
  lastSyncAt?: string | null;
  authFailedAt?: string | null;
}

export function connectionState(
  { hasAuth, lastSyncAt, authFailedAt }: ProviderHealthInput,
  now: number = Date.now(),
  staleAfterDays: number = STALE_AFTER_DAYS,
): ConnectionState {
  if (!hasAuth) return 'none';

  const failedAt = authFailedAt ? Date.parse(authFailedAt) : NaN;
  const syncedAt = lastSyncAt ? Date.parse(lastSyncAt) : NaN;

  // A failure only counts while it is the LATEST word on the credential. The
  // sync clears the flag on success, but ordering by timestamp too means a stale
  // flag left by a missing-column write, or a reconnect that hasn't synced yet,
  // can't pin a working account on "Reconnect needed".
  if (!Number.isNaN(failedAt) && (Number.isNaN(syncedAt) || failedAt > syncedAt)) return 'failed';

  if (Number.isNaN(syncedAt)) return 'unknown';
  return now - syncedAt > staleAfterDays * 86_400_000 ? 'stale' : 'ok';
}

/**
 * Whether a provider error means "this credential is dead" rather than "the
 * network hiccuped".
 *
 * Deliberately narrow. Flagging on any failure would mark every athlete during a
 * Garmin outage, and `failed` is the one state that tells a member to go and
 * re-enter their password — a false positive there costs them a pointless
 * reconnect, which is worse than one more quiet sync.
 */
export function looksLikeAuthFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const status = (error as { status?: number; statusCode?: number } | null)?.status
    ?? (error as { statusCode?: number } | null)?.statusCode;
  if (status === 401 || status === 403) return true;
  // garmin-connect puts the status AND the body in the message ("ERROR: (429), Too Many Requests, {...}"). Too many
  // requests is never a refusal, and of a 5xx only the two OAuth refusals are (Q-192), whatever else its body says.
  const lib = /^ERROR: \((\d{3})\)/.exec(message)?.[1];
  if (lib === '429') return false;
  if (lib?.startsWith('5')) return OAUTH_REFUSAL.test(message);
  // garmin-connect, when Garmin answers 401 to the refresh itself: its interceptor returns nothing and the next line
  // writes on it. A 429, a 5xx or a timeout there throws its own error instead, so these exact words mean a 401.
  if (message === "Cannot set properties of undefined (setting 'last_update_date')") return true;
  // `client[_ ]?authori[sz]ation`: Garmin's OAuth answer for a credential it no longer accepts
  // ("ClientAuthorization…", night queue #66) — it read as a plain failure, so the athlete was never told.
  if (/\b401\b|\b403\b|unauthor|forbidden|invalid[_ ]grant|invalid[_ ]token|token.*(expired|invalid)|expired.*token|re-?auth|login required|client[_ ]?authori[sz]ation/i
    .test(message)) return true;
  return refusedOnRefresh(error);
}

/** The two OAuth refusals, wherever an error carries them. */
const OAUTH_REFUSAL = /client[_ ]?authori[sz]ation|invalid[_ ]grant/i;

/**
 * Q-192: the OAuth2 refresh garmin-connect runs inside any call can fail with the exception
 * only in the error's NAME, its `cause`, or the HTTP body (`response.data`) while the message is
 * a bare "Request failed with status code 500" — so cron/sync logged it as a plain failure and
 * the athlete silently stopped syncing. Those places are checked for the two OAuth refusals only
 * (ClientAuthorization…, invalid_grant), never the broad message patterns above: a 5xx body
 * that merely mentions "token" must not send a member off to re-enter their password.
 */
function refusedOnRefresh(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 2) return false;
  const e = error as { name?: unknown; code?: unknown; cause?: unknown; response?: { status?: unknown; data?: unknown } };
  const refusal = OAUTH_REFUSAL;
  const text = (v: unknown) => {
    if (typeof v === 'string') return v;
    try { return v == null ? '' : JSON.stringify(v); } catch { return ''; }
  };
  if (refusal.test(text(e.name)) || refusal.test(text(e.code))) return true;
  const rs = e.response?.status;
  if (rs === 401 || rs === 403) return true;
  if (refusal.test(text(e.response?.data).slice(0, 4000))) return true;
  if (e.cause) {
    const c = e.cause as { message?: unknown };
    if (typeof c.message === 'string' && refusal.test(c.message)) return true;
    return refusedOnRefresh(e.cause, depth + 1);
  }
  return false;
}

/** '42703' = Postgres undefined_column, 'PGRST204' = PostgREST's schema cache. */
function missingColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    /does not exist|schema cache/i.test(error.message || '')
  );
}

/**
 * Both writers below are best-effort and never throw.
 *
 * They run inside the sync loop, where the work that matters is storing runs.
 * Losing a health stamp costs the pill one hour of precision; throwing here
 * would cost an athlete their activities — and in the window before 101 is
 * pasted into the SQL editor, every one of these calls fails by definition.
 */
async function stamp(
  supabase: SupabaseClient,
  athleteId: string,
  updates: Record<string, string | null>,
): Promise<void> {
  try {
    const { error } = await supabase.from('athletes').update(updates).eq('id', athleteId);
    if (error && !missingColumn(error)) {
      console.warn(`Provider health stamp failed for ${athleteId}:`, errorCode(error));
    }
  } catch (error) {
    console.warn(`Provider health stamp threw for ${athleteId}:`, errorCode(error));
  }
}

/** The provider answered: record it, and retract any earlier failure. */
export function markProviderSynced(
  supabase: SupabaseClient,
  athleteId: string,
  provider: Provider,
): Promise<void> {
  return stamp(supabase, athleteId, {
    [`${provider}_last_sync_at`]: new Date().toISOString(),
    [`${provider}_auth_failed_at`]: null,
  });
}

/** The provider refused the credential. */
export function markProviderAuthFailed(
  supabase: SupabaseClient,
  athleteId: string,
  provider: Provider,
): Promise<void> {
  return stamp(supabase, athleteId, {
    [`${provider}_auth_failed_at`]: new Date().toISOString(),
  });
}

/**
 * Q-192: the same "needs reauth" flag, for passes that don't select the health columns
 * (wellness sweep, history backfill). Writes only when no failure is recorded yet, so the
 * streak's FIRST failure time — which the auth backoff (lib/garmin/auth-backoff) counts
 * from — is kept. Every success clears the column (markProviderSynced, a reconnect), so a
 * non-null value is always the current streak. Best-effort, never throws.
 */
export async function markProviderNeedsReauth(
  supabase: Pick<SupabaseClient, 'from'>,
  athleteId: string,
  provider: Provider,
): Promise<void> {
  const column = `${provider}_auth_failed_at`;
  try {
    const { error } = await supabase.from('athletes').update({ [column]: new Date().toISOString() })
      .eq('id', athleteId).is(column, null);
    if (error && !missingColumn(error)) console.warn(`Provider reauth flag failed for ${athleteId}:`, errorCode(error));
  } catch (error) {
    console.warn(`Provider reauth flag threw for ${athleteId}:`, errorCode(error));
  }
}
