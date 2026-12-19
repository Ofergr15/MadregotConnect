/**
 * Pain-report triage (TP-VS-MADREGOT §2 rank 4, F-11 "TP #7"): where each open report
 * stands with staff, from facts the report already has. Pure, no I/O.
 *
 * States, one per report:
 *   - `new`             — no staff member has opened it (`seen_at` empty);
 *   - `runner_waiting`  — the runner wrote (a message, or a "worse" check-in) after the
 *                         last staff message, or wrote and no staff member ever answered;
 *   - `seen`            — opened by staff, nobody answered, and the runner has not written;
 *   - `answered`        — the last word is a staff message;
 *   - `withdrawn`       — the runner withdrew it; it stays on the list until staff close it.
 *
 * Flags on top: `escalated` (the follow-up cron escalated it), `severe` (isSevere),
 * `worsening` (the latest check-in is "worse").
 *
 * `needsReply` = new or runner_waiting: the two states that are staff's turn.
 */

import type { Trend } from './pain';

export type TriageState = 'new' | 'runner_waiting' | 'seen' | 'answered' | 'withdrawn';

export const TRIAGE_STATES: readonly TriageState[] = ['new', 'runner_waiting', 'seen', 'answered', 'withdrawn'];

export interface TriageFacts {
  status: 'open' | 'resolved' | 'withdrawn';
  createdAt: string;
  seenAt: string | null;
  escalatedAt: string | null;
  severe: boolean;
  /** ISO timestamps of the thread, by side. */
  staffMessageAts: string[];
  runnerMessageAts: string[];
  /** The report's check-ins, any order. */
  checkins: Array<{ trend: string; severity: number | null; createdAt: string }>;
}

export interface Triage {
  state: TriageState;
  needsReply: boolean;
  escalated: boolean;
  severe: boolean;
  worsening: boolean;
  lastCheckin: { trend: Trend | string; severity: number | null; at: string } | null;
  lastStaffReplyAt: string | null;
  lastRunnerAt: string | null;
  /** The newest thing that happened on the report (filed, message, check-in). */
  lastActivityAt: string;
  /** Whole days since the report was filed, at `now`. */
  ageDays: number;
}

const latest = (xs: Array<string | null | undefined>): string | null =>
  xs.reduce<string | null>((m, x) => (x && (!m || x > m) ? x : m), null);

export function triageOf(f: TriageFacts, now: Date = new Date()): Triage {
  const checkins = [...f.checkins].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const last = checkins.length ? checkins[checkins.length - 1] : null;
  const lastStaff = latest(f.staffMessageAts);
  // A "worse" check-in is the runner telling staff something; "better" / "same" / "gone"
  // are answers to the cron's question and do not put the report back in staff's hands.
  const lastRunner = latest([...f.runnerMessageAts, ...checkins.filter((c) => c.trend === 'worse').map((c) => c.createdAt)]);
  let state: TriageState;
  if (f.status === 'withdrawn') state = 'withdrawn';
  else if (!f.seenAt) state = 'new';
  else if (lastRunner && (!lastStaff || lastRunner > lastStaff)) state = 'runner_waiting';
  else if (lastStaff) state = 'answered';
  else state = 'seen';
  const ageMs = now.getTime() - new Date(f.createdAt).getTime();
  return {
    state,
    needsReply: state === 'new' || state === 'runner_waiting',
    escalated: !!f.escalatedAt,
    severe: f.severe,
    worsening: last?.trend === 'worse',
    lastCheckin: last ? { trend: last.trend, severity: last.severity, at: last.createdAt } : null,
    lastStaffReplyAt: lastStaff,
    lastRunnerAt: lastRunner,
    lastActivityAt: latest([f.createdAt, lastStaff, lastRunner, last?.createdAt]) ?? f.createdAt,
    ageDays: Number.isFinite(ageMs) ? Math.max(0, Math.floor(ageMs / 86_400_000)) : 0,
  };
}

const RANK: Record<TriageState, number> = { new: 0, runner_waiting: 1, seen: 2, answered: 3, withdrawn: 4 };

/**
 * The triage order: staff's turn first (new, then the runner waiting), then seen, answered,
 * withdrawn. Inside a state: escalated, then severe, then worsening, then the one waiting
 * longest (oldest last activity) first. Ties by id, so the order is stable. Pure.
 */
export function sortTriage<T extends { id: string; triage: Triage }>(items: T[]): T[] {
  const b = (x: boolean) => (x ? 0 : 1);
  return [...items].sort((x, y) =>
    RANK[x.triage.state] - RANK[y.triage.state]
    || b(x.triage.escalated) - b(y.triage.escalated)
    || b(x.triage.severe) - b(y.triage.severe)
    || b(x.triage.worsening) - b(y.triage.worsening)
    || x.triage.lastActivityAt.localeCompare(y.triage.lastActivityAt)
    || x.id.localeCompare(y.id));
}

/** Counts per state, for the screen's filter chips. Pure. */
export function triageCounts(items: Array<{ triage: Triage }>): Record<TriageState, number> & { needsReply: number } {
  const out = { new: 0, runner_waiting: 0, seen: 0, answered: 0, withdrawn: 0, needsReply: 0 };
  for (const i of items) {
    out[i.triage.state] += 1;
    if (i.triage.needsReply) out.needsReply += 1;
  }
  return out;
}
