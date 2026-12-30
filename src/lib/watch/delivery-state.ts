import type { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';

type Db = Pick<ReturnType<typeof createServerClient>, 'from'>;

/**
 * Where one workout of the trainee's week stands on its way to the watch, from what `workout_deliveries` already records
 * (status pending/success/failed, error_message, created_at, device_confirmed_at). Nothing new is stored.
 *
 *   pending   the send was started and has not come back ("ממתין לשליחה, עדיין לא התקבל").
 *   received  Garmin Connect holds it (a 'success' row, read back after the push). `confirmed`: a run was stamped with it.
 *   failed    the newest send failed, or one has been pending for over an hour. `retry` says what to do; the raw error text never leaves.
 */
export type DeliveryStateName = 'pending' | 'received' | 'failed';
export type RetryHint = 'resend' | 'reconnect_garmin' | 'try_later';
export interface DeliveryState {
  state: DeliveryStateName;
  /** The newest row's time. */
  at: string;
  /** With `received`: a run came in stamped with this workout, the one proof it was on the watch. */
  confirmed?: true;
  /** With `failed`: the earlier send that did arrive is still on the account. */
  earlierReceived?: true;
  /** With `failed`. */
  retry?: RetryHint;
}
export interface DeliveryRow {
  workout_date: string; status: string | null; created_at: string | null;
  error_message?: string | null; device_confirmed_at?: string | null; workout_key?: string | null;
}

/** A send that has been "pending" this long is not on its way any more. */
export const PENDING_STALE_MS = 60 * 60_000;

export function retryHintOf(message: string | null | undefined): RetryHint {
  const m = String(message ?? '');
  if (/\b(401|403)\b|auth|token|credential|unauthori[sz]ed|forbidden|reauth/i.test(m)) return 'reconnect_garmin';
  if (/\b429\b|rate|too many|timeout|timed out|5\d\d\b|unavailable/i.test(m)) return 'try_later';
  return 'resend';
}

/** The state of one group of rows (all of one date, or one date and key). Null for none. */
export function stateOf(rows: DeliveryRow[], now: number = Date.now()): DeliveryState | null {
  const dated = rows.filter((r) => r.created_at && Number.isFinite(Date.parse(r.created_at)))
    .sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
  const last = dated[0];
  if (!last) return null;
  const at = new Date(String(last.created_at)).toISOString();
  const earlier = dated.slice(1).some((r) => r.status === 'success');
  if (last.status === 'success') return { state: 'received', at, ...(dated.some((r) => r.device_confirmed_at) ? { confirmed: true as const } : {}) };
  const stale = last.status === 'pending' && now - Date.parse(at) > PENDING_STALE_MS;
  if (last.status === 'pending' && !stale) return { state: 'pending', at };
  if (last.status === 'failed' || stale) {
    return { state: 'failed', at, retry: stale ? 'resend' : retryHintOf(last.error_message), ...(earlier ? { earlierReceived: true as const } : {}) };
  }
  return null;
}

/**
 * Per date, and per `workout_key` for the dates in `keyed` (a day with two workouts). `byDate` leaves out the rows of those keys,
 * so the day's own card answers for its own workout. Never throws: a database without the columns, or a failed read, answers nothing.
 */
export function deliveryStates(rows: DeliveryRow[], keyed: Map<string, Set<string>> = new Map(), now?: number): { byDate: Map<string, DeliveryState>; byKey: Map<string, DeliveryState> } {
  const dates = new Map<string, DeliveryRow[]>();
  const keys = new Map<string, DeliveryRow[]>();
  for (const r of rows) {
    const date = String(r.workout_date ?? '').slice(0, 10);
    if (!date) continue;
    const apart = keyed.get(date);
    if (apart && r.workout_key && apart.has(r.workout_key)) {
      const k = `${date}|${r.workout_key}`;
      keys.set(k, [...(keys.get(k) ?? []), r]);
    } else dates.set(date, [...(dates.get(date) ?? []), r]);
  }
  const out = { byDate: new Map<string, DeliveryState>(), byKey: new Map<string, DeliveryState>() };
  for (const [d, list] of dates) { const s = stateOf(list, now); if (s) out.byDate.set(d, s); }
  for (const [k, list] of keys) { const s = stateOf(list, now); if (s) out.byKey.set(k, s); }
  return out;
}

/** The trainee's own rows between two dates. Empty on any failure (it is an extra to the card, never the card). */
export async function readDeliveryRows(db: Db, athleteId: string, from: string, to: string): Promise<DeliveryRow[]> {
  try {
    const q = (cols: string) => db.from('workout_deliveries').select(cols).eq('athlete_id', athleteId).gte('workout_date', from).lte('workout_date', to).order('created_at', { ascending: false }).limit(500);
    let res = await q('workout_date, status, created_at, error_message, device_confirmed_at, workout_key');
    if (res.error && isMissingColumn(res.error)) res = await q('workout_date, status, created_at, error_message');
    if (res.error) { console.error('[watch] delivery states not read:', errorCode(res.error)); return []; }
    return (res.data || []) as unknown as DeliveryRow[];
  } catch (e) { console.error('[watch] delivery states not read:', errorCode(e)); return []; }
}
