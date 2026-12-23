import * as Sentry from '@sentry/nextjs';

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
  /** A call about one run (detail, trace, laps, workout, sets) inside a sync. */
  | 'sync_detail'
  /** The app's connect, outside Garmin's own calls: who was refused before Garmin opened, Garmin
   *  sending nobody back with a ticket, and a credential that could not be saved. */
  | 'connect_refused'
  | 'sso_no_ticket'
  | 'connect_save';

/**
 * garmin-connect turns an HTTP failure into a plain Error whose only trace of the status is its
 * text, `ERROR: (429), Too Many Requests, {body}`. Read from that opening only: the body can hold
 * anything, a run named "Track (429)" included.
 */
export function garminConnectStatus(message: unknown): number | undefined {
  const m = typeof message === 'string' ? /^ERROR: \(([1-5]\d{2})\), /.exec(message) : null;
  return m ? Number(m[1]) : undefined;
}

export function errorStatus(err: unknown): number | undefined {
  const e = err as { response?: { status?: number }; status?: number; statusCode?: number; message?: unknown } | null;
  return e?.response?.status ?? e?.status ?? e?.statusCode ?? garminConnectStatus(e?.message);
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

/** A Garmin auth step failed: Sentry message + console line, and a 429 trips the brake. */
export function reportGarminAuthFailure(step: GarminAuthStep, status: number | undefined, path: string, athleteId?: string | null): void {
  if (status === 429) tripGarminBrake();
  const statusTag = status == null ? 'network' : String(status);
  console.error('Garmin auth failure:', step, statusTag, path, ...(athleteId ? [`athlete=${athleteId}`] : []));
  try {
    Sentry.captureMessage(`Garmin auth ${step} ${statusTag}`, {
      level: status === 429 || (status != null && status >= 500) ? 'error' : 'warning',
      tags: { garmin_step: step, garmin_status: statusTag, garmin_path: path, ...(athleteId ? { garmin_athlete: athleteId } : {}) },
      fingerprint: ['garmin-auth', step, statusTag],
    });
  } catch {
    // reporting must never break a login
  }
}
