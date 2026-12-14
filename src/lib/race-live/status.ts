/**
 * RACE-DAY STATUS (round 9, task 241; Valencia 2026-12-06). The staff screen's read model, behind
 * GET /api/race-live/{eventId}/status — the page puts it next to the preflight (#323):
 *
 *   runners   every SHARING runner with the same line the members' viewer draws (viewerLine), so
 *             staff and fans never disagree on "stale"; opted-out runners are a count only
 *   counts    not started / running / of which stale / finished (official) / finished per GPS
 *   errors    what went wrong in the last ERROR_WINDOW_MS: the poller's stored error (while it is
 *             failing) and each runner's LiveTrack error state, newest first
 *
 * Pure: the route reads, this decides. Staff see a distance and an age, never lat/lon.
 * There is no server error log in the DB, so "errors" is what the race tables record
 * (owner question in docs/night-questions/241.md).
 */
import type { Split } from './core';
import { viewerLine, type ViewerLine } from './viewer';

export const ERROR_WINDOW_MS = 10 * 60 * 1000;
/** The official results job backs off up to an hour, so its failure stays on screen longer. */
export const OFFICIAL_ERROR_WINDOW_MS = 2 * 3600 * 1000;

export interface StatusRunnerInput {
  athleteId: string;
  name: string;
  bib: string | null;
  optOut: boolean;
  splits: Split[];
  position: { distanceM: number; elapsedSec: number | null; at: string } | null;
  livetrackState: string | null;
  livetrackPolledAt: string | null;
}

export interface StatusInputs {
  nowMs: number;
  runners: StatusRunnerInput[];
  poller: { last_polled_at: string | null; last_error: string | null; fail_count: number | null } | null;
  /** The official results job's state for this event (official-results-server.ts), when it has run. */
  official?: { lastRoundAt: string | null; lastError: string | null; failCount: number } | null;
}

export interface StatusRunner {
  athleteId: string;
  name: string;
  bib: string | null;
  state: 'not_started' | 'running' | 'finished';
  line: ViewerLine;
}

export interface StatusError { at: string; source: 'poller' | 'livetrack' | 'official'; athleteId: string | null; name: string | null; message: string }

export interface RaceDayStatus {
  counts: { sharing: number; optedOut: number; notStarted: number; running: number; stale: number; finished: number; gpsFinished: number };
  runners: StatusRunner[];
  errors: StatusError[];
}

const within = (nowMs: number, iso: string | null) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) && nowMs - t <= ERROR_WINDOW_MS && t <= nowMs + 60_000;
};

/** Problems first: stale positions, then runners still out there, not started, finished last. */
const ORDER: Record<string, number> = { stale: 0, position: 1, last_split: 2, not_started: 3, gps_finished: 4, finished: 5 };
const rank = (l: ViewerLine) => (l.kind === 'position' && l.stale ? ORDER.stale : ORDER[l.kind]);

export function raceDayStatus(p: StatusInputs): RaceDayStatus {
  const sharing = p.runners.filter((r) => !r.optOut);
  const rows: StatusRunner[] = sharing.map((r) => {
    const last = r.splits[r.splits.length - 1] ?? null;
    const state: StatusRunner['state'] = !last ? 'not_started' : last.point === 'finish' ? 'finished' : 'running';
    const line = viewerLine({ state, splits: r.splits, lastPoint: last?.point ?? null, lastSec: last?.elapsedSec ?? null, predictedSec: null, position: r.position }, p.nowMs);
    return { athleteId: r.athleteId, name: r.name, bib: r.bib, state, line };
  });
  rows.sort((a, b) => rank(a.line) - rank(b.line) || a.name.localeCompare(b.name, 'he'));

  const counts = {
    sharing: sharing.length,
    optedOut: p.runners.length - sharing.length,
    notStarted: rows.filter((r) => r.line.kind === 'not_started').length,
    running: rows.filter((r) => r.line.kind === 'position' || r.line.kind === 'last_split').length,
    stale: rows.filter((r) => r.line.kind === 'position' && r.line.stale).length,
    finished: rows.filter((r) => r.line.kind === 'finished').length,
    gpsFinished: rows.filter((r) => r.line.kind === 'gps_finished').length,
  };

  const errors: StatusError[] = [];
  const c = p.poller;
  if (c && (c.fail_count ?? 0) > 0 && c.last_error && within(p.nowMs, c.last_polled_at)) {
    errors.push({ at: c.last_polled_at!, source: 'poller', athleteId: null, name: null, message: `${c.fail_count} in a row — ${c.last_error.slice(0, 160)}` });
  }
  const o = p.official;
  const oAt = o?.lastRoundAt ? Date.parse(o.lastRoundAt) : NaN;
  if (o && o.failCount > 0 && o.lastError && Number.isFinite(oAt) && p.nowMs - oAt <= OFFICIAL_ERROR_WINDOW_MS) {
    // A refusal is not retried around: the staff type the chip times instead.
    const refused = /refused|captcha/.test(o.lastError);
    errors.push({ at: o.lastRoundAt!, source: 'official', athleteId: null, name: null, message: `${o.failCount} in a row — ${o.lastError.slice(0, 120)}${refused ? ' — results site refused, use manual chip entry' : ''}` });
  }
  for (const r of sharing) {
    if (r.livetrackState?.startsWith('error') && within(p.nowMs, r.livetrackPolledAt)) {
      errors.push({ at: r.livetrackPolledAt!, source: 'livetrack', athleteId: r.athleteId, name: r.name, message: r.livetrackState.slice(0, 80) });
    }
  }
  errors.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { counts, runners: rows, errors };
}
