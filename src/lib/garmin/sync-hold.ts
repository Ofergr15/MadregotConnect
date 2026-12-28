import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';

/**
 * The broadcast Garmin sync's "back of the line" (25.12).
 *
 * The pass goes stalest first, and an account that failed without a refusal (a timeout, a 429, a 5xx) got no stamp, so it
 * was first again on every tick: five of them, 45 s each, were the whole pass and nobody behind them was reached. Such an
 * account now goes after everybody else for a while. It is still tried on every tick that has time left, and a member's
 * own sync never looks here.
 *
 * Kept in one app_settings row and not in memory: nothing promises that the next tick runs in the same process, and a tick
 * the platform killed starts a new one, which is exactly when the line must be remembered. Best-effort: when the row
 * cannot be read or written, the order is the old one.
 */

type Db = ReturnType<typeof createServerClient>;

export const SYNC_HOLD_KEY = 'garmin_sync_hold';
const MIN = 60_000;
const FIRST_HOLD_MS = 30 * MIN;
const MAX_HOLD_MS = 4 * 60 * MIN;
/** An account not heard of for a day (left the club, disconnected) is dropped. */
const FORGET_MS = 24 * 60 * MIN;

/** athlete id → the last failure, and how many there were since the last good sync. */
export type SyncHolds = Record<string, { at: number; n: number }>;

/** 30 minutes, then double each time, at most 4 hours. */
export const holdMs = (n: number): number => Math.min(FIRST_HOLD_MS * 2 ** (Math.max(1, n) - 1), MAX_HOLD_MS);

export function isHeld(holds: SyncHolds, id: string, now: number): boolean {
  const h = holds[id];
  return !!h && now - h.at < holdMs(h.n);
}

/** Everybody else in the order they came, then the held ones, the one that waited longest first. */
export function heldLast<T extends { id: string }>(athletes: T[], holds: SyncHolds, now: number): T[] {
  const held = athletes.filter((a) => isHeld(holds, a.id, now)).sort((a, b) => holds[a.id].at - holds[b.id].at);
  return held.length ? [...athletes.filter((a) => !isHeld(holds, a.id, now)), ...held] : athletes;
}

export async function readSyncHolds(db: Db, now: number): Promise<SyncHolds> {
  const out: SyncHolds = {};
  try {
    const { data } = await db.from('app_settings').select('value').eq('key', SYNC_HOLD_KEY).maybeSingle();
    const stored = JSON.parse(String((data as { value?: string | null } | null)?.value ?? '{}')) as Record<string, { at?: unknown; n?: unknown } | null>;
    for (const [id, h] of Object.entries(stored ?? {})) {
      if (typeof h?.at === 'number' && typeof h.n === 'number' && now - h.at < FORGET_MS) out[id] = { at: h.at, n: h.n };
    }
  } catch { /* the old order */ }
  return out;
}

async function save(db: Db, holds: SyncHolds): Promise<void> {
  try {
    const { error } = await db.from('app_settings')
      .upsert({ key: SYNC_HOLD_KEY, value: JSON.stringify(holds), updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) console.warn('[garmin-sync] the line could not be saved:', errorCode(error));
  } catch (e) {
    console.warn('[garmin-sync] the line could not be saved:', errorCode(e));
  }
}

/** Saved at once and not at the end of the pass: a pass that is killed must not forget who held it. */
export async function holdBack(db: Db, holds: SyncHolds, id: string, status: number | null, now: number): Promise<void> {
  const n = (holds[id]?.n ?? 0) + 1;
  holds[id] = { at: now, n };
  console.warn('[garmin-sync] to the back of the line', { athleteId: id, status, failures: n, minutes: holdMs(n) / MIN });
  await save(db, holds);
}

/** Garmin answered: back to the usual order. */
export async function releaseHold(db: Db, holds: SyncHolds, id: string): Promise<void> {
  if (!holds[id]) return;
  delete holds[id];
  await save(db, holds);
}
