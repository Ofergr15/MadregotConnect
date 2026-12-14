import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';

/**
 * `notif_unified_senders` (d0112): when ON, the senders that used to call the push transport directly
 * send through sendNotification's exact mode (lib/notifications/send.ts); OFF (the default) = each one's
 * pre-d0112 direct call, unchanged. Club scope only — a per-athlete row would split one broadcast across
 * two code paths. Fails CLOSED: no table, any error = off = the old path.
 *
 * Read on every send, so it is cached in-process for CACHE_MS: the scanner and the tick send in loops.
 * Turning the flag on or off takes effect within that window.
 */
export const UNIFIED_SENDERS_FEATURE = 'notif_unified_senders' as const;
const CACHE_MS = 30_000;
let cached: { on: boolean; at: number } | null = null;

export async function unifiedSendersOn(now: number = Date.now()): Promise<boolean> {
  if (cached && now - cached.at < CACHE_MS) return cached.on;
  let on = false;
  try {
    const rows = await enablementRows(UNIFIED_SENDERS_FEATURE);
    on = rows ? resolveClubScope(UNIFIED_SENDERS_FEATURE, rows) : false;
  } catch {
    on = false;
  }
  cached = { on, at: now };
  return on;
}

/** Tests only: forget the cached answer. */
export function resetUnifiedSendersCache(): void {
  cached = null;
}
