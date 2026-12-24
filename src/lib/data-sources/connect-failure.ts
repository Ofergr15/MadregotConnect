import * as Sentry from '@sentry/nextjs';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Provider } from '@/lib/providers/health';

/**
 * The trace a failed CONNECT leaves (item 99b): when, and a reason code. Nothing else: never a password, a ticket,
 * a token, or what the provider answered.
 *
 * Why not `athletes.garmin_auth_failed_at` / `strava_auth_failed_at` (migration 101): those say "the STORED credential
 * was refused". They put a connected member in the reconnect state (/api/athletes/me, the data-sources screen, the
 * staff health lists) and slow their sync down (lib/garmin/auth-backoff). A failed first connect, or a failed
 * RE-connect beside a credential that still works, is neither. So it is one row per provider and member in
 * `app_settings` (migration 032, `key` is the primary key, no new migration), which nothing else reads.
 */
export type ConnectFailureCode =
  /** 429, or our own brake after one. */
  | 'rate_limited'
  /** The provider answered no. */
  | 'refused'
  /** The provider says this sign-in was used or is too old. */
  | 'ticket_expired'
  /** Timeout, network, or a 5xx. */
  | 'no_answer'
  /** The member pressed Cancel. Known for Strava only: closing Garmin's page never reaches the server. */
  | 'cancelled'
  /** The provider said yes and we failed to save it. */
  | 'save_failed';

export interface ConnectFailure {
  code: ConnectFailureCode;
  /** ISO time of the latest failed attempt. */
  at: string;
  /** Failed attempts since the last success. */
  attempts: number;
}

type Stored = ConnectFailure & { alertedAt?: string | null };
type Db = Pick<SupabaseClient, 'from'>;

// No `_` or `%`: the prefix is used in a LIKE pattern.
export const CONNECT_FAILURE_PREFIX = 'connectfail:';
export const connectFailureKey = (provider: Provider, athleteId: string) => `${CONNECT_FAILURE_PREFIX}${provider}:${athleteId}`;

/** One Sentry event per member in this long, whatever they pressed and however often. */
export const ALERT_EVERY_MS = 3_600_000;
/** A trace nobody added to for this long is swept by the next write. */
const KEEP_MS = 90 * 86_400_000;

export function parseConnectFailure(value: unknown): Stored | null {
  if (typeof value !== 'string') return null;
  try {
    const v = JSON.parse(value) as Partial<Stored> | null;
    if (!v || typeof v.code !== 'string' || typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) return null;
    return { code: v.code, at: v.at, attempts: Number(v.attempts) || 1, alertedAt: typeof v.alertedAt === 'string' ? v.alertedAt : null };
  } catch {
    return null;
  }
}

/** What an HTTP status means for a connect. Undefined = no answer. */
export function connectFailureCode(status: number | undefined, spent = false): ConnectFailureCode {
  if (status === 429) return 'rate_limited';
  if (status == null || status >= 500) return 'no_answer';
  return spent ? 'ticket_expired' : 'refused';
}

/**
 * Writes the trace. `alert` = this member has had no Sentry event in the last hour, so the caller may send one.
 * Never throws: a connect must not fail on its own bookkeeping. When the store is down the answer is to alert.
 */
export async function recordConnectFailure(
  db: Db, provider: Provider, athleteId: string, code: ConnectFailureCode, now = Date.now(),
): Promise<{ alert: boolean }> {
  const wants = code !== 'cancelled';   // a choice, not a failure
  try {
    const key = connectFailureKey(provider, athleteId);
    const { data, error } = await db.from('app_settings').select('key, value')
      .in('key', [connectFailureKey('garmin', athleteId), connectFailureKey('strava', athleteId)]);
    if (error) throw error;
    const rows = (data || []) as Array<{ key: string; value: unknown }>;
    const before = parseConnectFailure(rows.find((r) => r.key === key)?.value);
    const lastAlert = Math.max(0, ...rows.map((r) => Date.parse(parseConnectFailure(r.value)?.alertedAt ?? '') || 0));
    const alert = wants && now - lastAlert >= ALERT_EVERY_MS;
    const at = new Date(now).toISOString();
    const next: Stored = { code, at, attempts: (before?.attempts ?? 0) + 1, alertedAt: alert ? at : before?.alertedAt ?? null };
    const saved = await db.from('app_settings').upsert({ key, value: JSON.stringify(next), updated_at: at }, { onConflict: 'key' });
    if (saved.error) throw saved.error;
    await db.from('app_settings').delete().like('key', `${CONNECT_FAILURE_PREFIX}%`).lt('updated_at', new Date(now - KEEP_MS).toISOString());
    return { alert };
  } catch (e) {
    console.warn('connect failure not recorded', provider, code, (e as { code?: unknown } | null)?.code ?? '');
    return { alert: wants };
  }
}

/** The member is connected: the trace goes. Never throws. */
export async function clearConnectFailure(db: Db, provider: Provider, athleteId: string): Promise<void> {
  try {
    await db.from('app_settings').delete().eq('key', connectFailureKey(provider, athleteId));
  } catch { /* the next success clears it */ }
}

/** Strava's failed link, recorded and (at most hourly per member) reported by athlete id and code. */
export async function noteStravaConnectFailure(db: Db, athleteId: string, code: ConnectFailureCode): Promise<void> {
  const { alert } = await recordConnectFailure(db, 'strava', athleteId, code);
  if (!alert) return;
  try {
    Sentry.captureMessage(`Strava connect ${code}`, {
      level: 'warning', tags: { strava_connect: code, strava_athlete: athleteId }, fingerprint: ['strava-connect', code],
    });
  } catch { /* reporting must never break a connect */ }
}
