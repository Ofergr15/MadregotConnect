import * as Sentry from '@sentry/nextjs';
import { parseRetryAfter } from '@/lib/http/retry';

/**
 * Garmin auth: failure reporting + a server-wide 429 brake (P0 17.12, PR #933).
 *
 * Vercel keeps runtime logs ~12 h, so a Garmin login failure left no history. Every failed
 * Garmin auth step goes to Sentry as a captured message tagged by step / status / path —
 * the PATHNAME only: the query carries the ticket, and nothing here ever sees cookies,
 * email or password.
 *
 * The brake: Garmin rate-limits by source IP, and every login from this app leaves from
 * the same Vercel region. After one 429, more attempts only extend the block, so new
 * logins (and the broadcast sync) hold for BRAKE_MS. In memory, per instance —
 * best-effort by design; a cold instance simply doesn't know, which is the old behaviour.
 */

export const BRAKE_MS = 60_000;
let brakeUntil = 0;

export function tripGarminBrake(now = Date.now()): void {
  brakeUntil = Math.max(brakeUntil, now + BRAKE_MS);
}

/** Ms left on the brake, 0 when released. */
export function garminBrakeRemaining(now = Date.now()): number {
  return Math.max(0, brakeUntil - now);
}

/** Tests only. */
export function resetGarminBrake(): void {
  brakeUntil = 0;
}

export type GarminAuthStep =
  | 'login_sso'
  | 'mfa_verify'
  | 'oauth_consumer'
  | 'oauth_preauthorized'
  | 'oauth_exchange'
  | 'sync_list'
  /** The app's connect, outside Garmin's own calls: who was refused before Garmin opened, Garmin
   *  sending nobody back with a ticket, and a credential that could not be saved. */
  | 'connect_refused'
  | 'sso_no_ticket'
  | 'connect_save';

export function errorStatus(err: unknown): number | undefined {
  const e = err as { response?: { status?: number }; status?: number; statusCode?: number } | null;
  return e?.response?.status ?? e?.status ?? e?.statusCode;
}

/** Seconds Garmin asked us to wait (`Retry-After`), or null when it did not say. */
export function garminRetryAfterSec(err: unknown, now = Date.now()): number | null {
  const headers = (err as { response?: { headers?: Record<string, unknown> } } | null)?.response?.headers;
  const v = headers?.['retry-after'];
  const ms = parseRetryAfter(typeof v === 'number' ? String(v) : typeof v === 'string' ? v : null, now);
  return ms == null ? null : Math.ceil(ms / 1000);
}

/** Pathname of a URL, never its query (the ticket rides there). */
export function safePath(url: unknown): string {
  if (typeof url !== 'string' || !url) return '';
  try {
    return new URL(url).pathname;
  } catch {
    return url.split('?')[0];
  }
}

/**
 * A Garmin auth step failed: Sentry message + console line, and a 429 trips the brake.
 * `quiet` = everything but Sentry: the caller knows the member, and reports once an hour at most
 * (lib/data-sources/connect-failure).
 * `trip` = false: report only. For a 429 that is our own refusal while the brake holds, or that already tripped it when Garmin
 * answered: tripping again would let people who keep tapping hold everybody, the club-wide sync included, for good.
 */
export function reportGarminAuthFailure(step: GarminAuthStep, status: number | undefined, path: string, athleteId?: string | null, quiet = false, trip = true): void {
  if (trip && status === 429) tripGarminBrake();
  const statusTag = status == null ? 'network' : String(status);
  console.error('Garmin auth failure:', step, statusTag, path, ...(athleteId ? [`athlete=${athleteId}`] : []));
  if (quiet) return;
  try {
    Sentry.captureMessage(`Garmin auth ${step} ${statusTag}`, {
      // Our own refusal (`connect_refused`: the brake holds, or a member who is not approved) is an answer, not a fault.
      level: step !== 'connect_refused' && (status === 429 || (status != null && status >= 500)) ? 'error' : 'warning',
      tags: { garmin_step: step, garmin_status: statusTag, garmin_path: path, ...(athleteId ? { garmin_athlete: athleteId } : {}) },
      fingerprint: ['garmin-auth', step, statusTag],
    });
  } catch {
    // reporting must never break a login
  }
}
