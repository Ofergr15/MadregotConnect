/**
 * OFFICIAL RESULTS BACKFILL (S4b) — staff paste the organizer's results after the race; PURE: no DB.
 *
 * Input: one line per finisher, copied off the results site or a CSV: a bib and/or a name, and a chip
 * and/or gun time. With a header row the columns are named (Dorsal / Bib, Nombre / Name, Tiempo real /
 * Chip / Net, Tiempo oficial / Gun); without one, a number is the bib, words are the name, and clock
 * values inside the course's plausible band are the times (two of them: the smaller is chip, chip ≤ gun).
 * A staff screen may also send typed rows, including `athleteId` for a runner picked by hand.
 *
 * What counts is the CHIP time (what the runner ran, the organizer job's "Tiempo real"). A row with only a
 * gun time is taken, marked `timeKind: 'gun'` so the preview shows it.
 *
 * Matching (never attach a stranger's row to our runner — the same rule as the organizer job):
 *   athleteId → that runner, if on this race's roster;
 *   bib       → exactly one roster entry with that normalised bib; when the row also has a name it must
 *               carry our runner's surname (official-results.ts nameConsistent), else `name_mismatch`;
 *   name      → exactly one roster runner whose first AND last name are both in the row's name.
 * Two rows resolving to the same runner are both refused (`duplicate_runner`): which one is right?
 * A matched row is `change` (the official finish is written or replaced) or `unchanged` (already stored).
 */
import { normalizeBib, parseClock } from '@/lib/race-live/core';
import { nameConsistent } from '@/lib/race-live/official-results';

export const MAX_BACKFILL_ROWS = 2000;
export const MAX_BACKFILL_TEXT = 400_000;
/** Plausible pace band for an official time: 2:30 to 13:00 per km (a marathon: 1:45:29 to 9:08:32). */
export const MIN_SEC_PER_KM = 150;
export const MAX_SEC_PER_KM = 780;
/** Without a known course: 10 minutes to 12 hours. */
export const FALLBACK_MIN_SEC = 600;
export const FALLBACK_MAX_SEC = 12 * 3600;

export interface PasteRow {
  line: number;
  athleteId: string | null;
  bib: string | null;
  name: string | null;
  /** Named columns (header / typed rows). */
  chip: number | null;
  gun: number | null;
  /** Headerless clock cells, resolved against the course in planBackfill. */
  times: number[];
  /** Any time cell that did not read as a clock. */
  badTime: boolean;
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

type Col = 'bib' | 'name' | 'chip' | 'gun' | 'athleteId' | 'skip';
function headerCol(cell: string): Col | null {
  const h = fold(cell);
  if (!h) return 'skip';
  if (/^pos\b|^pos\.|promedio|pace|ritmo|avg|categ|club|sex|gender|pais|country|^#$/.test(h)) return 'skip';
  if (/athlete.?id/.test(h)) return 'athleteId';
  if (/^(bib|dorsal|number|no\.?|num)$/.test(h)) return 'bib';
  if (/name|nombre|runner|atleta|corredor/.test(h)) return 'name';
  if (/chip|real|net|neto/.test(h)) return 'chip';
  if (/gun|oficial|official|bruto|tiempo$|^time$/.test(h)) return /^(tiempo|time)$/.test(h) ? 'chip' : 'gun';
  return null;
}

function splitLine(line: string): string[] {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
  if (line.includes(';')) return line.split(';').map((c) => c.trim());
  if (line.includes(',')) return line.split(',').map((c) => c.trim());
  return line.trim().split(/\s+/);
}

const clockLike = (s: string) => /^\d{1,2}:\d{2}(:\d{2})?([.,]\d+)?$/.test(s.trim());
const bibLike = (s: string) => /^[0-9]{1,6}$/.test(s.trim());

/** The pasted text → rows. A first line with column names (and no clock in it) is the header. */
export function parsePaste(text: string): PasteRow[] {
  const lines = text.split(/\r?\n/).map((l, i) => ({ l, n: i + 1 })).filter((x) => x.l.trim());
  if (!lines.length) return [];
  const firstCells = splitLine(lines[0].l);
  const mapped = firstCells.map(headerCol);
  const isHeader = !firstCells.some(clockLike) && mapped.some((c) => c && c !== 'skip');
  const header = isHeader ? mapped : null;
  const body = isHeader ? lines.slice(1) : lines;
  return body.map(({ l, n }) => {
    const cells = splitLine(l);
    const row: PasteRow = { line: n, athleteId: null, bib: null, name: null, chip: null, gun: null, times: [], badTime: false };
    if (header) {
      header.forEach((col, i) => {
        const v = (cells[i] ?? '').trim();
        if (!v || !col || col === 'skip') return;
        if (col === 'bib') row.bib = v;
        else if (col === 'name') row.name = v;
        else if (col === 'athleteId') row.athleteId = v;
        else {
          const sec = parseClock(v);
          if (sec === null) row.badTime = true;
          else row[col] = sec;
        }
      });
      return row;
    }
    const words: string[] = [];
    const numbers: string[] = [];
    for (const c of cells) {
      if (!c) continue;
      if (clockLike(c)) {
        const sec = parseClock(c);
        if (sec === null) row.badTime = true; else row.times.push(sec);
      } else if (bibLike(c)) numbers.push(c);
      else words.push(c);
    }
    // One number is the bib. Several (a position, a category place…) can't be told apart without a header: the name decides.
    if (numbers.length === 1) row.bib = numbers[0];
    row.name = words.join(' ').trim() || null;
    return row;
  });
}

export type BackfillSource = 'paste' | 'provider';

export interface BackfillBody {
  dryRun: boolean;
  rows: PasteRow[];
  source: BackfillSource;
  /** Also write the champions table (race_results, 163) — what the club records read the official time from. */
  publish: boolean;
}

/** Request body → the rows to plan, or why the whole body is refused (with an error code). */
export function parseBackfillBody(body: unknown): BackfillBody | { error: string; code: 'bad_request' | 'payload_too_large' } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.dryRun !== 'boolean') return { error: 'dryRun (boolean) required', code: 'bad_request' };
  const publish = b.publish === true;
  if (b.source === 'provider') {
    if (!b.dryRun) return { error: 'the provider fetch is preview-only: apply the rows it returns', code: 'bad_request' };
    return { dryRun: true, rows: [], source: 'provider', publish };
  }
  let rows: PasteRow[];
  if (typeof b.text === 'string') {
    if (b.text.length > MAX_BACKFILL_TEXT) return { error: 'text too long', code: 'payload_too_large' };
    rows = parsePaste(b.text);
  } else if (Array.isArray(b.rows)) {
    rows = b.rows.map((raw, i): PasteRow => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const str = (v: unknown, max: number) => (typeof v === 'number' ? String(v) : typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
      const time = (v: unknown) => (v === undefined || v === null || v === '' ? { sec: null, bad: false } : { sec: parseClock(v), bad: parseClock(v) === null });
      const chip = time(r.chip ?? r.time), gun = time(r.gun);
      return {
        line: typeof r.line === 'number' && Number.isInteger(r.line) && r.line > 0 ? r.line : i + 1,
        athleteId: str(r.athleteId, 64), bib: str(r.bib, 20), name: str(r.name, 120),
        chip: chip.sec, gun: gun.sec, times: [], badTime: chip.bad || gun.bad,
      };
    });
  } else return { error: 'text or rows[] required', code: 'bad_request' };
  if (!rows.length) return { error: 'no result rows', code: 'bad_request' };
  if (rows.length > MAX_BACKFILL_ROWS) return { error: `at most ${MAX_BACKFILL_ROWS} rows`, code: 'payload_too_large' };
  return { dryRun: b.dryRun, rows, source: 'paste', publish };
}

// ─── the plan ────────────────────────────────────────────────────────────────

export type BackfillReject =
  | 'no_key' | 'unknown_runner' | 'ambiguous_bib' | 'ambiguous_name' | 'name_mismatch'
  | 'duplicate_runner' | 'no_time' | 'bad_time' | 'implausible_time';

export interface RosterEntry { athleteId: string; bib: string | null; name: string | null; optOut: boolean }
export interface CurrentFinish { sec: number; source: string }

export interface BackfillPlanRow {
  line: number;
  input: { athleteId: string | null; bib: string | null; name: string | null };
  status: 'change' | 'unchanged' | 'rejected';
  reason: BackfillReject | null;
  matchedBy: 'athlete' | 'bib' | 'name' | null;
  runner: { athleteId: string; name: string | null; bib: string | null; optedOut: boolean } | null;
  seconds: number | null;
  timeKind: 'chip' | 'gun' | null;
  gunSec: number | null;
  /** What is stored now (null = no finish yet). */
  current: CurrentFinish | null;
}

export function plausibleBand(courseM: number | null): { min: number; max: number } {
  if (!courseM) return { min: FALLBACK_MIN_SEC, max: FALLBACK_MAX_SEC };
  const km = courseM / 1000;
  return { min: Math.round(km * MIN_SEC_PER_KM), max: Math.round(km * MAX_SEC_PER_KM) };
}

const tokens = (s: string | null) => fold(s ?? '').split(/[^a-z]+/).filter((t) => t.length >= 2);

/** Roster runners whose first AND last token both appear in the row's name. */
function byName(roster: RosterEntry[], rowName: string): RosterEntry[] {
  const theirs = new Set(tokens(rowName));
  if (!theirs.size) return [];
  return roster.filter((e) => {
    const ours = tokens(e.name);
    return ours.length >= 2 ? theirs.has(ours[0]) && theirs.has(ours[ours.length - 1]) : ours.length === 1 && theirs.has(ours[0]);
  });
}

function resolveTimes(r: PasteRow, band: { min: number; max: number }): { chip: number | null; gun: number | null } {
  if (r.chip !== null || r.gun !== null) return { chip: r.chip, gun: r.gun };
  const ok = r.times.filter((t) => t >= band.min && t <= band.max).sort((a, b) => a - b);
  if (!ok.length) return { chip: r.times.length ? r.times[0] : null, gun: null };
  return { chip: ok[0], gun: ok.length > 1 ? ok[ok.length - 1] : null };
}

export function planBackfill(rows: PasteRow[], roster: RosterEntry[], current: Map<string, CurrentFinish>, courseM: number | null): BackfillPlanRow[] {
  const band = plausibleBand(courseM);
  const byBib = new Map<string, RosterEntry[]>();
  for (const e of roster) {
    const k = normalizeBib(e.bib);
    if (k) byBib.set(k, [...(byBib.get(k) ?? []), e]);
  }
  const byId = new Map(roster.map((e) => [e.athleteId, e]));

  const first = rows.map((r): BackfillPlanRow => {
    const out: BackfillPlanRow = {
      line: r.line, input: { athleteId: r.athleteId, bib: r.bib, name: r.name },
      status: 'rejected', reason: null, matchedBy: null, runner: null, seconds: null, timeKind: null, gunSec: null, current: null,
    };
    let entry: RosterEntry | null = null;
    if (r.athleteId) {
      entry = byId.get(r.athleteId) ?? null;
      if (!entry) return { ...out, reason: 'unknown_runner' };
      out.matchedBy = 'athlete';
    } else if (normalizeBib(r.bib)) {
      const mine = byBib.get(normalizeBib(r.bib)!) ?? [];
      if (!mine.length) return { ...out, reason: 'unknown_runner' };
      if (mine.length > 1) return { ...out, reason: 'ambiguous_bib' };
      entry = mine[0];
      if (r.name && nameConsistent(entry.name, r.name) === false) return { ...out, reason: 'name_mismatch' };
      out.matchedBy = 'bib';
    } else if (r.name) {
      const mine = byName(roster, r.name);
      if (!mine.length) return { ...out, reason: 'unknown_runner' };
      if (mine.length > 1) return { ...out, reason: 'ambiguous_name' };
      entry = mine[0];
      out.matchedBy = 'name';
    } else return { ...out, reason: 'no_key' };

    const withRunner: BackfillPlanRow = {
      ...out, runner: { athleteId: entry.athleteId, name: entry.name, bib: entry.bib, optedOut: entry.optOut },
      current: current.get(entry.athleteId) ?? null,
    };
    if (r.badTime) return { ...withRunner, reason: 'bad_time' };
    const { chip, gun } = resolveTimes(r, band);
    const sec = chip ?? gun;
    if (sec === null) return { ...withRunner, reason: 'no_time' };
    const kind = chip !== null ? 'chip' : 'gun';
    const timed = { ...withRunner, seconds: sec, timeKind: kind as 'chip' | 'gun', gunSec: gun };
    if (sec < band.min || sec > band.max) return { ...timed, reason: 'implausible_time' };
    const cur = timed.current;
    const same = cur !== null && cur.sec === sec && cur.source === 'manual';
    return { ...timed, status: same ? 'unchanged' : 'change' };
  });

  // Two rows for one runner: neither is taken.
  const hits = new Map<string, number>();
  for (const p of first) if (p.runner) hits.set(p.runner.athleteId, (hits.get(p.runner.athleteId) ?? 0) + 1);
  return first.map((p) => (p.runner && (hits.get(p.runner.athleteId) ?? 0) > 1
    ? { ...p, status: 'rejected' as const, reason: 'duplicate_runner' as const }
    : p));
}

export function countPlan(rows: BackfillPlanRow[]) {
  return {
    total: rows.length,
    change: rows.filter((r) => r.status === 'change').length,
    unchanged: rows.filter((r) => r.status === 'unchanged').length,
    rejected: rows.filter((r) => r.status === 'rejected').length,
  };
}
