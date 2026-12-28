import { errorCode } from '@/lib/errors/swallowed';
import { fetchWithTimeout } from '@/lib/http/timeout';
import { classifyResponse, logRetry, withRetry } from '@/lib/http/retry';
import { STRAVA_API_BASE, stravaCall, stravaOAuthUrl } from '@/lib/outbound/strava-gateway';
/**
 * Strava API client — ported/adapted from RunGPT `lib/strava.ts`,
 * plus streams → GPX / gps_points for run-chat actuals.
 */

export interface StravaTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete_id: number;
  /** The id of the row whose member connected it from their own session (lib/strava/whose). Kept when the token is renewed. */
  own_link_of?: string;
}

export interface StravaAthlete {
  id: number;
  username?: string;
  firstname?: string;
  lastname?: string;
  city?: string;
  state?: string;
  country?: string;
  profile?: string;
  profile_medium?: string;
  /**
   * 'M' | 'F' — needs the `profile:read_all` scope, which /api/strava already
   * requests. Read by the profile auto-fill (lib/providers/profile.ts); Strava has
   * no birth date and no phone number anywhere in its API, at any scope.
   */
  sex?: string | null;
  weight?: number | null;
}

export interface StravaActivity {
  id: number;
  name: string;
  type: string;
  sport_type?: string;
  start_date: string;
  start_date_local: string;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  total_elevation_gain: number;
  average_speed: number;
  max_speed?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  average_cadence?: number;
  /** Detailed activity only — the list response omits it. */
  calories?: number;
  /** "Only You": either field says it (lib/strava/privacy.ts). */
  private?: boolean;
  visibility?: 'everyone' | 'followers_only' | 'only_me';
  /** Detailed activity only: the caption the athlete typed on Strava. */
  description?: string | null;
  map?: { summary_polyline?: string | null };
  start_latlng?: [number, number] | null;
  end_latlng?: [number, number] | null;
  /** Detailed activity only: Strava's auto per-km splits. */
  splits_metric?: StravaSplit[];
}

export interface StravaSplit {
  split: number;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  average_speed: number;
  average_heartrate?: number;
  elevation_difference?: number;
  pace_zone?: number;
}

export interface StravaLap {
  id?: number;
  index?: number;
  name: string;
  distance: number;
  moving_time: number;
  elapsed_time?: number;
  average_speed: number;
  max_speed?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  lap_index: number;
  split?: number;
}

export type StravaStreams = {
  latlng?: { data: [number, number][] };
  time?: { data: number[] };
  altitude?: { data: number[] };
  heartrate?: { data: number[] };
  velocity_smooth?: { data: number[] };
  cadence?: { data: number[] };
};

/**
 * Origin used for post-OAuth browser redirects.
 * A copied production .env still has NEXT_PUBLIC_APP_URL=https://madregot.tal.bo;
 * when the request itself is localhost, stay local so login does not bounce to prod.
 */
export function resolveAppOrigin(request: Request): string {
  const requestUrl = new URL(request.url);
  if (requestUrl.hostname === 'localhost' || requestUrl.hostname === '127.0.0.1') {
    return requestUrl.origin;
  }
  return process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') || requestUrl.origin;
}

/** redirect_uri sent to Strava. Localhost always uses this host, not the prod callback. */
export function resolveStravaRedirectUri(request: Request): string {
  const origin = resolveAppOrigin(request);
  const hostname = new URL(origin).hostname;
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return `${origin}/api/strava/callback`;
  }
  return (
    process.env.STRAVA_REDIRECT_URI ||
    `${origin}/api/strava/callback`
  );
}

/**
 * Why a refresh produced no token. `refused` is Strava saying no to the refresh
 * token itself (400/401/403: the athlete revoked the app, or the token was already
 * rotated) — the one answer that means "reconnect". Everything else (429, 5xx, a
 * timeout, a non-JSON body, missing app credentials) says nothing about the
 * athlete's credential, and the next sync will simply try again.
 */
export type StravaRefreshResult =
  | { ok: true; tokens: StravaTokens }
  | { ok: false; refused: boolean; status: number | null };

const REFUSED_REFRESH_STATUSES = new Set([400, 401, 403]);

export async function refreshStravaTokenResult(refreshToken: string): Promise<StravaRefreshResult> {
  const clientId = process.env.STRAVA_CLIENT_ID;
  const clientSecret = process.env.STRAVA_CLIENT_SECRET;
  if (!clientId || !clientSecret) return { ok: false, refused: false, status: null };

  try {
    // Not idempotent as far as the retry policy is concerned: only a refused connection or a 503 is retried.
    // The gateway sits inside the retry: one logged call per attempt (lib/outbound/gateway.ts).
    const tokenUrl = stravaOAuthUrl('token');
    const response = await withRetry('strava', () => stravaCall({ op: 'oauth_refresh', endpoint: tokenUrl }, () => fetchWithTimeout('strava', tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    })), { idempotent: false, classify: classifyResponse, noRetryStatuses: [429], onRetry: logRetry });
    if (!response.ok) {
      console.error('Failed to refresh Strava token:', response.status);
      return { ok: false, refused: REFUSED_REFRESH_STATUSES.has(response.status), status: response.status };
    }
    const data = await response.json();
    return {
      ok: true,
      tokens: {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: data.expires_at,
        athlete_id: data.athlete?.id ?? 0,
      },
    };
  } catch (error) {
    console.error('Error refreshing Strava token:', errorCode(error));
    return { ok: false, refused: false, status: null };
  }
}

export async function refreshStravaToken(refreshToken: string): Promise<StravaTokens | null> {
  const result = await refreshStravaTokenResult(refreshToken);
  return result.ok ? result.tokens : null;
}

export function tokenNeedsRefresh(expiresAt: number): boolean {
  return Date.now() / 1000 > expiresAt - 300;
}

/**
 * A non-2xx from Strava, carrying the status.
 *
 * The status is the difference between three outcomes that a plain Error makes
 * indistinguishable: 404 means the activity is gone and no amount of retrying
 * will bring it back, 429 means stop asking right now, and anything else is
 * worth one more attempt later. A backfill that cannot tell them apart either
 * retries a deleted activity forever or gives up on a rate limit — see
 * lib/strava/backfill-laps.ts.
 */
export class StravaApiError extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`Strava API error: ${status} - ${body}`);
    this.name = 'StravaApiError';
  }
}

/** The status of a Strava failure, if that is what this is. */
export function stravaErrorStatus(error: unknown): number | null {
  return error instanceof StravaApiError ? error.status : null;
}

export class StravaClient {
  /** `account`: optional athlete reference, logged only as a hash by the outbound gateway. */
  constructor(private accessToken: string, private account?: string | null) {}

  private async fetchJson<T>(op: string, endpoint: string, params?: Record<string, string | number>): Promise<T> {
    const url = new URL(`${STRAVA_API_BASE}${endpoint}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.append(key, String(value));
      }
    }
    // GETs: retried on network errors, timeouts and 5xx (lib/http/retry.ts). Never on 429 —
    // Strava's limit is a 15-minute window, and asking again inside it only burns quota.
    // The gateway sits inside the retry: one logged call per attempt (lib/outbound/gateway.ts).
    const response = await withRetry('strava', () => stravaCall({ op, endpoint: url.pathname, account: this.account }, () => fetchWithTimeout('strava', url.toString(), {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    })), { idempotent: true, classify: classifyResponse, noRetryStatuses: [429], onRetry: logRetry });
    if (!response.ok) {
      // Message kept byte-identical to the string this used to throw, so any log
      // grep or test matching on it still matches.
      throw new StravaApiError(response.status, await response.text());
    }
    return response.json();
  }

  getAthlete(): Promise<StravaAthlete> {
    return this.fetchJson<StravaAthlete>('athlete', '/athlete');
  }

  getActivities(params?: {
    before?: number;
    after?: number;
    page?: number;
    per_page?: number;
  }): Promise<StravaActivity[]> {
    return this.fetchJson<StravaActivity[]>('activities_list', '/athlete/activities', params as Record<string, string | number>);
  }

  async getAllActivities(options?: {
    maxPages?: number;
    perPage?: number;
    after?: number;
    before?: number;
  }): Promise<StravaActivity[]> {
    const maxPages = options?.maxPages ?? 10;
    const perPage = options?.perPage ?? 100;
    const all: StravaActivity[] = [];
    let page = 1;
    while (page <= maxPages) {
      const params: { page: number; per_page: number; after?: number; before?: number } = {
        page,
        per_page: perPage,
      };
      if (options?.after) params.after = options.after;
      if (options?.before) params.before = options.before;
      const batch = await this.getActivities(params);
      if (!batch?.length) break;
      all.push(...batch);
      if (batch.length < perPage) break;
      page++;
    }
    return all;
  }

  getActivity(activityId: number): Promise<StravaActivity> {
    return this.fetchJson<StravaActivity>('activity_detail', `/activities/${activityId}`, {
      include_all_efforts: 'true',
    });
  }

  getActivityLaps(activityId: number): Promise<StravaLap[]> {
    return this.fetchJson<StravaLap[]>('activity_laps', `/activities/${activityId}/laps`);
  }

  /**
   * Stream sets for an activity. Prefer key_by_type for stable object shape.
   */
  getActivityStreams(
    activityId: number,
    keys = 'latlng,time,altitude,heartrate,velocity_smooth,cadence',
  ): Promise<StravaStreams> {
    return this.fetchJson<StravaStreams>('activity_streams', `/activities/${activityId}/streams`, {
      keys,
      key_by_type: 'true',
    });
  }
}

/**
 * Turn Strava's auto per-km splits into the lap shape the rest of the app
 * consumes. Used when the watch recorded no manual/auto laps, so the actuals
 * card still shows the same per-km breakdown Strava does. Empty/invalid
 * splits are dropped; a single split is not worth a laps row.
 */
export function splitsToLaps(splits: StravaSplit[] | null | undefined): StravaLap[] {
  if (!Array.isArray(splits)) return [];
  const laps = splits
    .filter((s) => s && Number.isFinite(s.distance) && s.distance > 0 && Number.isFinite(s.moving_time) && s.moving_time > 0)
    .map((s, index) => {
      const movingTime = s.moving_time;
      const averageSpeed = Number.isFinite(s.average_speed) && s.average_speed > 0
        ? s.average_speed
        : s.distance / movingTime;
      return {
        name: `Split ${index + 1}`,
        lap_index: index + 1,
        split: s.split ?? index + 1,
        distance: s.distance,
        moving_time: movingTime,
        elapsed_time: Number.isFinite(s.elapsed_time) ? s.elapsed_time : movingTime,
        average_speed: averageSpeed,
        ...(Number.isFinite(s.average_heartrate) ? { average_heartrate: s.average_heartrate } : {}),
      } satisfies StravaLap;
    });
  return laps.length > 1 ? laps : [];
}

/** A laps payload that carries per-segment information worth rendering. */
export function hasUsefulLaps(laps: StravaLap[] | null | undefined): boolean {
  return Array.isArray(laps) && laps.length > 1;
}

export function getStravaActivityUrl(activityId: number): string {
  return `https://www.strava.com/activities/${activityId}`;
}

export function stravaAuthEmail(stravaAthleteId: number): string {
  return `strava_${stravaAthleteId}@strava.madregot.local`;
}

// Formatters moved to ./format (no server imports) so client components can use them without
// pulling the outbound gateway into the browser bundle. Re-exported for existing importers.
export { formatPace, formatDistance, formatDuration } from './format';

export function streamsToGpsPoints(streams: StravaStreams): Array<{ lat: number; lng: number }> {
  const latlng = streams.latlng?.data;
  if (!latlng?.length) return [];
  return latlng.map(([lat, lng]) => ({ lat, lng }));
}

export function streamsToGpx(
  streams: StravaStreams,
  meta: { name: string; startTimeIso: string; activityId: number },
): string {
  const latlng = streams.latlng?.data || [];
  const times = streams.time?.data || [];
  const alts = streams.altitude?.data || [];
  const startMs = new Date(meta.startTimeIso).getTime();

  const escape = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const pts = latlng.map(([lat, lng], i) => {
    const t = Number.isFinite(times[i])
      ? new Date(startMs + times[i] * 1000).toISOString()
      : null;
    const ele = Number.isFinite(alts[i]) ? `<ele>${alts[i].toFixed(1)}</ele>` : '';
    const time = t ? `<time>${t}</time>` : '';
    return `<trkpt lat="${lat}" lon="${lng}">${ele}${time}</trkpt>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="MadregotConnect" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escape(meta.name)}</name>
    <time>${escape(meta.startTimeIso)}</time>
    <link href="${getStravaActivityUrl(meta.activityId)}"/>
  </metadata>
  <trk>
    <name>${escape(meta.name)}</name>
    <trkseg>
      ${pts.join('\n      ')}
    </trkseg>
  </trk>
</gpx>
`;
}
