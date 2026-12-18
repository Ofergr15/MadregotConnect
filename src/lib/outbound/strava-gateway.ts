import { outboundCall, type OutboundMeta } from './gateway';

/**
 * Strava side of the outbound gateway (observe only). Strava's limit is per APP (100 / 15 min,
 * 1000 / day), shared by the poll, the webhook, member syncs and repairs — this is where they are
 * all counted. See ./gateway.ts for what is logged.
 *
 * The Strava API and OAuth URLs live here; nothing else in src/ may name them
 * (src/__tests__/outboundGatewayGuard.test.ts).
 */
export const STRAVA_API_BASE = 'https://www.strava.com/api/v3';
const STRAVA_OAUTH_BASE = 'https://www.strava.com/oauth';

export type StravaCallMeta = Omit<OutboundMeta, 'provider'>;

export function stravaCall<T>(meta: StravaCallMeta, fn: () => Promise<T>): Promise<T> {
  return outboundCall({ ...meta, provider: 'strava' }, fn);
}

/** `https://www.strava.com/oauth/token` or `/deauthorize`. */
export function stravaOAuthUrl(which: 'token' | 'deauthorize'): string {
  return `${STRAVA_OAUTH_BASE}/${which}`;
}

/**
 * Plain `fetch` of a Strava REST path (`/athlete`, `/push_subscriptions?…`) through the gateway.
 * Exactly the fetch the call site used to make: same URL, same init, no timeout added.
 */
export function stravaApiFetch(op: string, pathAndQuery: string, init?: RequestInit, account?: string | null): Promise<Response> {
  const url = `${STRAVA_API_BASE}${pathAndQuery}`;
  return stravaCall({ op, endpoint: url, account }, () => (init === undefined ? fetch(url) : fetch(url, init)));
}

/** Plain `fetch` of Strava's OAuth token / deauthorize endpoint through the gateway. */
export function stravaOAuthFetch(op: string, which: 'token' | 'deauthorize', init: RequestInit, account?: string | null): Promise<Response> {
  const url = stravaOAuthUrl(which);
  return stravaCall({ op, endpoint: url, account }, () => fetch(url, init));
}
