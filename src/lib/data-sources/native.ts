/**
 * The native app's "watch & data sources" screen — the pure half.
 *
 * Every route under `/api/me/data-sources` is SELF-ONLY: identity comes from the
 * Supabase JWT (`requireAthlete`) and never from a body or query field, because
 * these routes start and end someone's Garmin/Strava connection, and nobody — not
 * a coach, not an admin — needs to do that on another member's behalf.
 *
 * The encrypted `garmin_auth` blob never leaves the server here: the ticket or the
 * password goes in, the server writes the column itself, and the response is
 * booleans and timestamps. (`/api/garmin/ticket-auth` and `/api/garmin/authenticate`
 * still hand the blob to the PWA — unchanged on purpose, a separate decision.)
 */
import { connectionState, garminSyncStopped, type ConnectionState } from '@/lib/providers/health';

/** The custom URL scheme the iOS app registers (ios/Config/Info.plist). */
export const NATIVE_SCHEME = 'madregot';

/** Where the app's ASWebAuthenticationSession is sent back to after Garmin's SSO. */
export const NATIVE_GARMIN_RETURN = `${NATIVE_SCHEME}://data-sources/garmin`;
export const NATIVE_STRAVA_RETURN = `${NATIVE_SCHEME}://data-sources/strava`;

/** Strava `state` prefix for a connect started from the native app. */
export const NATIVE_STRAVA_STATE_PREFIX = 'app:';

/**
 * The `service=` URL handed to Garmin's SSO, and the `login-url` its ticket is exchanged with.
 *
 * It has to be one of Garmin's OWN addresses. Garmin's sign-in page accepts any (that is all the 21.11 spike
 * saw), but its token service then answers "Service not allowed to validate tickets" for everybody else's
 * (checked 23.12 with an invented ticket). Until 23.12 this was our callback, so no connect from the app
 * ever worked. The app now takes the ticket when the page moves to this address (iOS GarminWebSignIn).
 */
export const GARMIN_RETURN = 'https://sso.garmin.com/sso/embed';

export function garminSsoSignInUrl(service: string = GARMIN_RETURN): string {
  const p = new URLSearchParams({
    service,
    // `clientId` and `locale` only shape Garmin's page; the ticket does not depend on them.
    clientId: 'GarminConnect',
    locale: 'he',
  });
  return `https://sso.garmin.com/sso/signin?${p.toString()}`;
}

/** A Garmin SSO ticket: "ST-" + an opaque id. Shape-checked so junk never reaches Garmin. */
export function isPlausibleGarminTicket(ticket: unknown): ticket is string {
  return typeof ticket === 'string' && /^ST-[A-Za-z0-9._-]{8,200}$/.test(ticket);
}

/**
 * The answer of Garmin's `preauthorized` call, made by the app from the member's phone and sent here for the OAuth2 exchange.
 * Only the five keys Garmin gives are kept, each a short plain string; anything else, or a missing token or secret, is not one
 * (null). The values are credentials: this never logs or echoes them.
 */
const TOKEN_VALUE = /^[A-Za-z0-9._~+/=:%-]{1,512}$/;
/** Garmin's `mfa_expiration_timestamp` once URL-decoded: `2026-12-30 19:12:00.000` (one space). Only this key may carry it. */
const MFA_STAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;
export function parseAppOauth1(input: unknown): import('@/lib/garmin/auth-mfa').OAuth1Token | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const pick = (k: string): string | undefined => (typeof o[k] === 'string' && (TOKEN_VALUE.test(o[k] as string) || (k === 'mfa_expiration_timestamp' && MFA_STAMP.test(o[k] as string))) ? (o[k] as string) : undefined);
  const oauth_token = pick('oauth_token');
  const oauth_token_secret = pick('oauth_token_secret');
  if (!oauth_token || !oauth_token_secret) return null;
  // A key that is present but malformed is a refusal, not a silent drop.
  for (const k of ['mfa_token', 'mfa_expiration_timestamp', 'domain']) if (o[k] != null && pick(k) === undefined) return null;
  return {
    oauth_token, oauth_token_secret,
    ...(pick('mfa_token') ? { mfa_token: pick('mfa_token') } : {}),
    ...(pick('mfa_expiration_timestamp') ? { mfa_expiration_timestamp: pick('mfa_expiration_timestamp') } : {}),
    ...(pick('domain') ? { domain: pick('domain') } : {}),
  };
}

/** The OAuth2 answer of `exchange/user/2.0` as the phone relays it. Only these keys are kept; the expiry stamps are ours to compute. */
export interface AppOauth2 {
  access_token: string; refresh_token: string; token_type?: string; scope?: string; jti?: string;
  expires_in: number; refresh_token_expires_in: number;
}
const JWTISH = /^[A-Za-z0-9._~+/=-]{1,4096}$/;
const SCOPE = /^[A-Za-z0-9_:. -]{1,512}$/;
const TT = /^[A-Za-z]{1,32}$/;
const JTI = /^[A-Za-z0-9._~-]{1,128}$/;
const SECS = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 10 * 365 * 86400;

/** Null when the shape is wrong. Never logs or echoes a value. */
export function parseAppOauth2(input: unknown): (AppOauth2 & { expires_at: number; refresh_token_expires_at: number }) | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const o = input as Record<string, unknown>;
  const str = (k: string, re: RegExp): string | undefined => (typeof o[k] === 'string' && re.test(o[k] as string) ? (o[k] as string) : undefined);
  const access_token = str('access_token', JWTISH);
  const refresh_token = str('refresh_token', JWTISH);
  if (!access_token || !refresh_token || !SECS(o.expires_in) || !SECS(o.refresh_token_expires_in)) return null;
  for (const [k, re] of [['token_type', TT], ['scope', SCOPE], ['jti', JTI]] as const) if (o[k] != null && str(k, re) === undefined) return null;
  const now = Date.now() / 1000;
  return {
    access_token, refresh_token,
    ...(str('token_type', TT) ? { token_type: str('token_type', TT) } : {}),
    ...(str('scope', SCOPE) ? { scope: str('scope', SCOPE) } : {}),
    ...(str('jti', JTI) ? { jti: str('jti', JTI) } : {}),
    expires_in: o.expires_in, refresh_token_expires_in: o.refresh_token_expires_in,
    expires_at: now + o.expires_in, refresh_token_expires_at: now + o.refresh_token_expires_in,
  };
}

/** Strava link state for the app: `app:<athleteId>`, or null when it isn't one. */
export function nativeStravaAthleteId(state: string | null): string | null {
  if (!state || !state.startsWith(NATIVE_STRAVA_STATE_PREFIX)) return null;
  const id = state.slice(NATIVE_STRAVA_STATE_PREFIX.length);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

// ── Status ───────────────────────────────────────────────────────────────────

/** The three states the screen draws, plus "not connected". */
export type NativeProviderState = 'connected' | 'needs_reauth' | 'provider_down' | 'not_connected';

/**
 * `providers/health.ts` answers "does the credential work"; the screen asks a
 * slightly different question. `stale` is not "Garmin is down" — it's "nothing
 * arrived in two weeks", which for a runner on a break is normal — so it maps to
 * `connected` and the 3-day nudge (client side, from `lastRunAt`) carries that
 * story instead. `provider_down` is only ever set by a sync that failed for a
 * reason other than auth, which we learn from `syncError` on the sync-now call.
 */
export function nativeState(s: ConnectionState): NativeProviderState {
  switch (s) {
    case 'none': return 'not_connected';
    case 'failed': return 'needs_reauth';
    default: return 'connected';
  }
}

export interface AthleteSourceRow {
  garmin_auth?: string | null;
  strava_auth?: string | null;
  data_source?: string | null;
  garmin_last_sync_at?: string | null;
  garmin_auth_failed_at?: string | null;
  strava_last_sync_at?: string | null;
  strava_auth_failed_at?: string | null;
  // Migration 192 — absent before it is applied.
  garmin_connected_at?: string | null;
  garmin_connected_via?: string | null;
  strava_connected_at?: string | null;
}

export interface RecentRun {
  id: string;
  name: string | null;
  startTime: string;
  distanceM: number | null;
  durationS: number | null;
  source: string | null;
}

export interface ProviderStatus {
  state: NativeProviderState;
  lastSyncAt: string | null;
  /** Garmin's 5-minute cron; Strava has no schedule (null). */
  nextSyncAt: string | null;
  connectedAt: string | null;
  connectedVia: 'sso' | 'password' | 'oauth' | null;
  /**
   * Q-192: the provider refused the stored credential (e.g. Garmin's ClientAuthorization on the
   * token refresh) and the athlete has to reconnect. Same verdict as `state === 'needs_reauth'`,
   * spelled out so a client doesn't have to know the state names. Cleared by the next good sync
   * or a reconnect (both null `*_auth_failed_at`).
   */
  needsReauth: boolean;
  /** When the current refusal streak began (`*_auth_failed_at`); null unless `needsReauth`. */
  reauthSince: string | null;
  /**
   * R22 G1 (feedback 197/155): why `needsReauth` is on. 'refused' = the provider refused the
   * credential; 'stopped' = Garmin only: no refusal, but no good sync for
   * GARMIN_STOPPED_AFTER_DAYS (then `reauthSince` is the last good sync). Null when not needed.
   */
  reauthReason: 'refused' | 'stopped' | null;
}

export interface HistoryProgress {
  state: 'none' | 'importing' | 'complete';
  imported: number;
  /** YYYY-MM of the oldest run reached so far. */
  reachedMonth: string | null;
}

export interface DataSourcesPayload {
  garmin: ProviderStatus;
  strava: ProviderStatus;
  /** Garmin whenever it's connected — dedup upgrades to Garmin's copy anyway. */
  primary: 'garmin' | 'strava' | null;
  lastRunAt: string | null;
  recentRuns: RecentRun[];
  /** The runs could not be read: the two above say nothing. Only in the answer to an action (server.ts `done`). */
  runsUnread?: true;
  history: HistoryProgress;
}

/**
 * `/api/cron/sync` fires every 5 minutes (02–21 UTC, vercel.json) but walks the
 * club stalest-first under a time budget, so one athlete isn't reached every round.
 * 15 minutes is an estimate, labelled as one ("בעוד כ-") on the screen.
 */
export const GARMIN_SYNC_INTERVAL_MIN = 15;

export function nextGarminSync(lastSyncAt: string | null, now: number): string | null {
  if (!lastSyncAt) return null;
  const last = Date.parse(lastSyncAt);
  if (Number.isNaN(last)) return null;
  const step = GARMIN_SYNC_INTERVAL_MIN * 60_000;
  let next = last + step;
  while (next <= now) next += step;
  return new Date(next).toISOString();
}

export function buildDataSourcesPayload(
  row: AthleteSourceRow,
  runs: RecentRun[],
  history: HistoryProgress,
  now: number = Date.now(),
): DataSourcesPayload {
  const g = connectionState({ hasAuth: !!row.garmin_auth, lastSyncAt: row.garmin_last_sync_at, authFailedAt: row.garmin_auth_failed_at }, now);
  const s = connectionState({ hasAuth: !!row.strava_auth, lastSyncAt: row.strava_last_sync_at, authFailedAt: row.strava_auth_failed_at }, now);
  const gStopped = !!row.garmin_auth && g !== 'failed' && garminSyncStopped(row.garmin_last_sync_at, now);
  const via = row.garmin_connected_via;
  const garmin: ProviderStatus = {
    state: nativeState(g),
    lastSyncAt: row.garmin_auth ? row.garmin_last_sync_at ?? null : null,
    nextSyncAt: row.garmin_auth ? nextGarminSync(row.garmin_last_sync_at ?? null, now) : null,
    connectedAt: row.garmin_auth ? row.garmin_connected_at ?? null : null,
    connectedVia: row.garmin_auth && (via === 'sso' || via === 'password') ? via : null,
    // R22 G1: a Garmin sync that stopped without a refusal asks for the same reconnect.
    needsReauth: g === 'failed' || gStopped,
    reauthSince: g === 'failed' ? row.garmin_auth_failed_at ?? null : gStopped ? row.garmin_last_sync_at ?? null : null,
    reauthReason: g === 'failed' ? 'refused' : gStopped ? 'stopped' : null,
  };
  const strava: ProviderStatus = {
    state: nativeState(s),
    lastSyncAt: row.strava_auth ? row.strava_last_sync_at ?? null : null,
    nextSyncAt: null,
    connectedAt: row.strava_auth ? row.strava_connected_at ?? null : null,
    connectedVia: row.strava_auth ? 'oauth' : null,
    needsReauth: s === 'failed',
    reauthSince: s === 'failed' ? row.strava_auth_failed_at ?? null : null,
    reauthReason: s === 'failed' ? 'refused' : null,
  };
  return {
    garmin,
    strava,
    // The chosen main source wins while it is still connected; otherwise whichever is.
    primary: row.data_source === 'strava' && row.strava_auth ? 'strava' : row.garmin_auth ? 'garmin' : row.strava_auth ? 'strava' : null,
    lastRunAt: runs[0]?.startTime ?? null,
    recentRuns: runs.slice(0, 3),
    history: row.garmin_auth ? history : { state: 'none', imported: 0, reachedMonth: null },
  };
}

/**
 * The main-source switch (PUT /api/me/data-source): writes the same `data_source`
 * column PATCH /api/admin/athlete-source writes, and only to a connected provider.
 */
export function mainSourcePatch(
  row: Pick<AthleteSourceRow, 'garmin_auth' | 'strava_auth'>,
  source: unknown,
): { patch: { data_source: 'garmin' | 'strava' } } | { error: 'unknown' | 'not_connected' } {
  if (source !== 'garmin' && source !== 'strava') return { error: 'unknown' };
  const connected = source === 'garmin' ? !!row.garmin_auth : !!row.strava_auth;
  return connected ? { patch: { data_source: source } } : { error: 'not_connected' };
}

// ── Sync now ─────────────────────────────────────────────────────────────────

export const SYNC_NOW_MIN_INTERVAL_MS = 60_000;

/**
 * One manual sync a minute. Keyed by athlete; the map is per-instance, so the
 * DB's own `*_last_sync_at` is checked too — together they stop a held-down button
 * from fanning out serial Garmin calls under the 300 s ceiling.
 */
export function syncNowRetryAfter(
  lastManualAt: number | undefined,
  lastSyncIso: Array<string | null | undefined>,
  now: number,
): number {
  const stamps = [lastManualAt ?? NaN, ...lastSyncIso.map((s) => (s ? Date.parse(s) : NaN))]
    .filter((t) => Number.isFinite(t));
  const latest = stamps.length ? Math.max(...stamps) : -Infinity;
  const wait = latest + SYNC_NOW_MIN_INTERVAL_MS - now;
  return wait > 0 ? Math.ceil(wait / 1000) : 0;
}

// ── Disconnect ───────────────────────────────────────────────────────────────

export type DisconnectProvider = 'garmin' | 'strava';

/**
 * What to write. The credential goes to NULL (not a flag), the health stamps go
 * with it so the screen can't report a sync from a source that's gone, and
 * `data_source` moves only to a source that is actually still connected.
 * Activities are never touched.
 */
export function disconnectPatch(provider: DisconnectProvider, row: AthleteSourceRow): Record<string, unknown> {
  if (provider === 'garmin') {
    return {
      garmin_auth: null,
      garmin_last_sync_at: null,
      garmin_auth_failed_at: null,
      ...(row.strava_auth && row.data_source !== 'strava' ? { data_source: 'strava' } : {}),
    };
  }
  return {
    strava_auth: null,
    strava_athlete_id: null,
    strava_last_sync_at: null,
    strava_auth_failed_at: null,
    ...(row.garmin_auth && row.data_source === 'strava' ? { data_source: 'garmin' } : {}),
  };
}

/** Migration 192's columns, written only when present (graceful pre-migration). */
export const CONNECTED_AT_COLUMNS_192 = 'garmin_connected_at, garmin_connected_via, strava_connected_at';
