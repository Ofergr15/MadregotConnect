/**
 * RACE PREFLIGHT (round 8, task 216; Valencia 2026-12-06). One staff answer to "are we ready?",
 * behind GET /api/race-live/{eventId}/preflight. Every check is ok / warn / fail with a short
 * reason; `ready` is true when nothing fails (warnings are things to look at, not blockers).
 *
 *   config        race_live_config exists and is active; a 'feed' source has its URL; pushes on
 *   window        poll_from / poll_to set, in order, at least RACE_WINDOW_MIN_SEC long, on the race day
 *   runners       runners on the board, how many opted out, how many have a bib / a LiveTrack link
 *   positions     age of the newest position — only judged while the window is open
 *   cron          cron_paused off; while the window is open the poller ran within 3 × poll_every_sec
 *                 and is not failing (fail_count)
 *   health        the same verdict as GET /api/health (DB reachable, cron tick fresh)
 *
 * Pure: the route reads, this decides. Only ages, counts and booleans — plus the stored last_error,
 * which the staff config screen already shows.
 */
import type { HealthReport } from '@/lib/health/evaluate';
import { raceWindowOpen } from './phone';

/** The window must cover a 6:30 marathon from the gun (runbook: poll_to ≥ gun + 6:30). */
export const RACE_WINDOW_MIN_SEC = 6.5 * 3600;
/** Newest position older than this while the window is open = nobody's phone is getting through. */
export const POSITION_STALE_SEC = 5 * 60;

export type CheckLevel = 'ok' | 'warn' | 'fail';
export interface PreflightCheck { key: 'config' | 'window' | 'runners' | 'positions' | 'cron' | 'health'; level: CheckLevel; reason: string }

export interface PreflightInputs {
  nowMs: number;
  eventDate: string | null;
  cfg: {
    active: boolean; source: string; feed_url: string | null; push_enabled: boolean;
    poll_from: string | null; poll_to: string | null; poll_every_sec: number | null;
    last_polled_at: string | null; last_error: string | null; fail_count: number | null;
  } | null;
  entries: Array<{ live_opt_out: boolean | null; bib: string | null; livetrack_url?: string | null }>;
  newestPositionAt: string | null;
  cronPaused: boolean;
  health: HealthReport;
}

export interface PreflightReport {
  ready: boolean;
  windowOpen: boolean;
  checks: PreflightCheck[];
  numbers: {
    runners: number; sharing: number; optedOut: number; withBib: number; withLiveTrack: number;
    positionAgeSec: number | null; lastPollAgeSec: number | null; windowSec: number | null;
  };
}

const ageSec = (nowMs: number, iso: string | null) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null;
};

export function preflightReport(p: PreflightInputs): PreflightReport {
  const checks: PreflightCheck[] = [];
  const add = (key: PreflightCheck['key'], level: CheckLevel, reason: string) => checks.push({ key, level, reason });
  const c = p.cfg;
  const windowOpen = raceWindowOpen(c, p.nowMs);

  // config
  if (!c) add('config', 'fail', 'no race_live_config row for this event');
  else if (!c.active) add('config', 'fail', 'config is not active');
  else if (c.source === 'feed' && !c.feed_url) add('config', 'fail', "source is 'feed' but feed_url is empty");
  else if (c.source === 'replay') add('config', 'warn', "source is 'replay' (a rehearsal), not the real race");
  else if (!c.push_enabled) add('config', 'warn', 'pushes are off');
  else add('config', 'ok', `active, source '${c.source}', pushes on`);

  // window
  const from = c?.poll_from ? Date.parse(c.poll_from) : NaN;
  const to = c?.poll_to ? Date.parse(c.poll_to) : NaN;
  const windowSec = Number.isFinite(from) && Number.isFinite(to) ? Math.round((to - from) / 1000) : null;
  if (!c || windowSec === null) add('window', 'fail', 'poll_from / poll_to not set');
  else if (windowSec <= 0) add('window', 'fail', 'poll_to is not after poll_from');
  else if (windowSec < RACE_WINDOW_MIN_SEC) add('window', 'fail', `window is ${(windowSec / 3600).toFixed(1)} h; a 6:30 runner needs at least 6.5 h from the gun`);
  else if (p.eventDate && new Date(from).toISOString().slice(0, 10) > p.eventDate) add('window', 'fail', `window starts after the race day (${p.eventDate})`);
  else if (p.eventDate && new Date(to).toISOString().slice(0, 10) < p.eventDate) add('window', 'fail', `window ends before the race day (${p.eventDate})`);
  else if (to < p.nowMs) add('window', 'warn', 'the window is already over');
  else add('window', 'ok', windowOpen ? 'open now' : `opens in ${Math.round((from - p.nowMs) / 60_000)} min`);

  // runners
  const runners = p.entries.length;
  const optedOut = p.entries.filter((e) => e.live_opt_out === true).length;
  const sharing = runners - optedOut;
  const withBib = p.entries.filter((e) => !e.live_opt_out && !!e.bib).length;
  const withLiveTrack = p.entries.filter((e) => !e.live_opt_out && !!e.livetrack_url).length;
  if (!sharing) add('runners', 'fail', runners ? 'every runner opted out' : 'no runners on the board');
  else if (c?.source === 'feed' && withBib < sharing) add('runners', 'warn', `${sharing - withBib} of ${sharing} sharing runners have no bib (the feed is looked up by bib)`);
  else add('runners', 'ok', `${sharing} sharing, ${optedOut} opted out`);

  // positions
  const positionAgeSec = ageSec(p.nowMs, p.newestPositionAt);
  if (!windowOpen) add('positions', 'ok', 'window not open — positions are not expected yet');
  else if (positionAgeSec === null) add('positions', 'warn', 'no position from any runner yet');
  else if (positionAgeSec > POSITION_STALE_SEC) add('positions', 'warn', `newest position is ${Math.round(positionAgeSec / 60)} min old`);
  else add('positions', 'ok', `newest position ${positionAgeSec} s ago`);

  // cron
  const lastPollAgeSec = ageSec(p.nowMs, c?.last_polled_at ?? null);
  const every = c?.poll_every_sec ?? 60;
  if (p.cronPaused) add('cron', 'fail', 'cron_paused is on — the race poller does nothing (app_settings)');
  else if (windowOpen && c?.source !== 'manual' && (lastPollAgeSec === null || lastPollAgeSec > 3 * every)) {
    add('cron', 'fail', lastPollAgeSec === null ? 'the poller has not run in this window' : `last poll ${Math.round(lastPollAgeSec / 60)} min ago (every ${every} s expected)`);
  } else if ((c?.fail_count ?? 0) > 0) add('cron', 'warn', `poller failing: ${c?.fail_count} in a row${c?.last_error ? ` — ${c.last_error.slice(0, 120)}` : ''}`);
  else add('cron', 'ok', windowOpen ? 'poller running' : 'not paused');

  // health
  if (p.health.status === 'down') add('health', 'fail', 'database unreachable');
  else if (p.health.status === 'degraded') {
    const late = Object.entries(p.health.checks).filter(([, v]) => v.state !== 'ok').map(([k]) => k);
    add('health', late.includes('cron_tick') ? 'fail' : 'warn', `degraded: ${late.join(', ')}`);
  } else add('health', 'ok', 'ok');

  return {
    ready: !checks.some((x) => x.level === 'fail'),
    windowOpen,
    checks,
    numbers: { runners, sharing, optedOut, withBib, withLiveTrack, positionAgeSec, lastPollAgeSec, windowSec },
  };
}
