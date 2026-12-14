/**
 * Cache-Control for the members' live race reads — GET /api/race-live/{eventId} (the board) and
 * GET /api/race-live/{eventId}/results (d0112, Valencia 2026-12-06).
 *
 * The native app refreshes both every 30 s. Before, the board said `private, max-age=5` to a
 * spectator and nothing to a runner, the results said nothing, and a degraded board could be a
 * viewer's own copy up to 2 minutes old (load-guard VIEWER_CACHE_MAX_MS). Now:
 *
 *   race window open (config active, not yet past poll_to + RESULTS_GRACE_MS — late official
 *   splits and the first finish times land in that grace)      → `private, no-store`
 *   otherwise (no config, inactive, or well after the race)    → `private, max-age=30`
 *
 * `no-store` only stops the CLIENT from reusing a response. It adds no DB work: the server-side
 * caches are unchanged and are what bound the load — spectators read the shared single-flight
 * snapshot (one build per SNAPSHOT_TTL_MS = 5 s per event per instance, lib/race-live/spectator),
 * the degraded fallback is one shared build per SHARED_TTL_MS per event (load-guard). A 30 s poll
 * was never inside the old 5 s max-age anyway, so every poll already reached the server.
 *
 * Never `public`: both reads are member-gated and the board differs by viewer (map opt-in, the
 * runner's own row), so a shared edge cache would hand one member's view to another.
 *
 * "Open" deliberately ignores poll_from: a board that is active but before the gun reads as open
 * (no-store), so a fan watching the countdown gets the first split on the next refresh.
 */
import { RESULTS_GRACE_MS } from './viewer';

export const LIVE_NO_STORE = 'private, no-store';
/** Outside the race window nothing moves fast; the native 30 s refresh may reuse a copy that long. */
export const LIVE_OUTSIDE_WINDOW_MAX_AGE_SEC = 30;
export const LIVE_OUTSIDE_WINDOW = `private, max-age=${LIVE_OUTSIDE_WINDOW_MAX_AGE_SEC}`;

/** `active` + `poll_to` (the board carries them as `active` / `windowEnd`). */
export function liveWindowOpenForCache(cfg: { active?: boolean | null; windowEnd?: string | null } | null | undefined, nowMs: number): boolean {
  if (!cfg?.active) return false;
  if (!cfg.windowEnd) return true;
  const end = Date.parse(cfg.windowEnd);
  // An unparseable end is treated as open: the safe side is fresh data, not a stale one.
  if (!Number.isFinite(end)) return true;
  return nowMs <= end + RESULTS_GRACE_MS;
}

export function liveCacheControl(windowOpen: boolean): string {
  return windowOpen ? LIVE_NO_STORE : LIVE_OUTSIDE_WINDOW;
}
