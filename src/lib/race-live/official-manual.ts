/**
 * OFFICIAL RESULTS — the staff's manual paste (round 17, native "תוצאות רשמיות"). PURE: no DB.
 *
 * The coach pastes "bib<TAB/space/comma>H:MM:SS" lines (the native screen parses them into rows) and the
 * server decides, per row, what an apply would do. The write itself is recordOfficialResult
 * (official-results-server.ts) — the same function the cron round uses — so a pasted time and a
 * fetched one land as identical rows.
 *
 * A row is matched to a runner by OUR normalised bib only (normalizeBib: "08123" = "8123"), and only
 * when exactly one race entry of this event carries it. Everything else is rejected with a stable reason:
 *   bad_bib          — empty / unreadable bib
 *   duplicate_bib    — the same bib twice in one paste (every copy is rejected: which one is right?)
 *   unknown_bib      — no race entry of this event has it
 *   ambiguous_bib    — two of our entries carry it (a data error to fix first)
 *   bad_time         — not H:MM:SS / MM:SS
 *   implausible_time — outside the marathon band the job uses (MIN_CHIP_SEC..MAX_CHIP_SEC, 2:00:00–9:00:00)
 * A matched row is `change` (the finish would be written or replaced) or `unchanged` (the runner already
 * has exactly this finish at the staff-entry rank — an apply writes nothing for it: idempotent).
 */
import { normalizeBib, parseClock } from './core';
import { MIN_CHIP_SEC, MAX_CHIP_SEC } from './official-results';

/** One paste is one race's finishers; a cap keeps one request bounded. */
export const MAX_OFFICIAL_ROWS = 400;

export type OfficialRejectReason = 'bad_bib' | 'duplicate_bib' | 'unknown_bib' | 'ambiguous_bib' | 'bad_time' | 'implausible_time';
export const OFFICIAL_REJECT_REASONS: readonly OfficialRejectReason[] = ['bad_bib', 'duplicate_bib', 'unknown_bib', 'ambiguous_bib', 'bad_time', 'implausible_time'];

export interface OfficialInputRow { bib: string; time: string; line: number }

export interface OfficialEntry { athleteId: string; bib: string | null; name: string | null; optOut: boolean }
export interface OfficialCurrent { seconds: number; source: string }

export interface OfficialPlanRow {
  line: number;
  bib: string;
  time: string;
  seconds: number | null;
  status: 'change' | 'unchanged' | 'rejected';
  reason: OfficialRejectReason | null;
  runner: { athleteId: string; name: string | null; optedOut: boolean } | null;
  /** The runner's finish as stored now (null = none yet). */
  current: OfficialCurrent | null;
}

export interface OfficialSummaryCounts { total: number; change: number; unchanged: number; rejected: number }

/** The body's rows → typed rows, or a reason the whole body is refused. `line` = 1-based position when absent. */
export function parseOfficialBody(body: unknown): { rows: OfficialInputRow[]; dryRun: boolean } | { error: string; code: 'bad_request' | 'payload_too_large' } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.dryRun !== 'boolean') return { error: 'dryRun (boolean) required', code: 'bad_request' };
  if (!Array.isArray(b.rows) || b.rows.length === 0) return { error: 'rows[] required', code: 'bad_request' };
  if (b.rows.length > MAX_OFFICIAL_ROWS) return { error: `at most ${MAX_OFFICIAL_ROWS} rows`, code: 'payload_too_large' };
  const rows: OfficialInputRow[] = [];
  for (const [i, raw] of b.rows.entries()) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const bib = typeof r.bib === 'number' ? String(r.bib) : typeof r.bib === 'string' ? r.bib : '';
    const time = typeof r.time === 'string' ? r.time : '';
    const line = typeof r.line === 'number' && Number.isInteger(r.line) && r.line > 0 ? r.line : i + 1;
    rows.push({ bib: bib.slice(0, 20), time: time.slice(0, 20), line });
  }
  return { rows, dryRun: b.dryRun };
}

/**
 * What an apply would do, row by row (input order kept).
 * `current`: athleteId → the stored finish split. `entries`: this event's race entries (with a bib or not).
 */
export function planOfficialRows(rows: OfficialInputRow[], entries: OfficialEntry[], current: Map<string, OfficialCurrent>): OfficialPlanRow[] {
  const byBib = new Map<string, OfficialEntry[]>();
  for (const e of entries) {
    const k = normalizeBib(e.bib);
    if (k) byBib.set(k, [...(byBib.get(k) ?? []), e]);
  }
  const seen = new Map<string, number>();
  for (const r of rows) {
    const k = normalizeBib(r.bib);
    if (k) seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  return rows.map((r) => {
    const out: OfficialPlanRow = { line: r.line, bib: r.bib.trim(), time: r.time.trim(), seconds: null, status: 'rejected', reason: null, runner: null, current: null };
    const k = normalizeBib(r.bib);
    if (!k || !/^[0-9A-Z-]+$/.test(k)) return { ...out, reason: 'bad_bib' };
    if ((seen.get(k) ?? 0) > 1) return { ...out, reason: 'duplicate_bib' };
    const mine = byBib.get(k) ?? [];
    if (!mine.length) return { ...out, reason: 'unknown_bib' };
    if (mine.length > 1) return { ...out, reason: 'ambiguous_bib' };
    const e = mine[0];
    const withRunner: OfficialPlanRow = { ...out, runner: { athleteId: e.athleteId, name: e.name, optedOut: e.optOut }, current: current.get(e.athleteId) ?? null };
    const sec = parseClock(r.time);
    if (sec === null) return { ...withRunner, reason: 'bad_time' };
    if (sec < MIN_CHIP_SEC || sec > MAX_CHIP_SEC) return { ...withRunner, seconds: sec, reason: 'implausible_time' };
    const cur = withRunner.current;
    const same = cur !== null && cur.seconds === sec && cur.source === 'manual';
    return { ...withRunner, seconds: sec, status: same ? 'unchanged' : 'change' };
  });
}

export function countOfficialPlan(rows: OfficialPlanRow[]): OfficialSummaryCounts {
  return {
    total: rows.length,
    change: rows.filter((r) => r.status === 'change').length,
    unchanged: rows.filter((r) => r.status === 'unchanged').length,
    rejected: rows.filter((r) => r.status === 'rejected').length,
  };
}

/** The local calendar date ('YYYY-MM-DD') of an instant in an IANA zone. */
export function localDate(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The race's own zone: a Valencia gun is set and checked in Madrid time, whatever zone the coach is in. */
export const RACE_TIME_ZONE = 'Europe/Madrid';
