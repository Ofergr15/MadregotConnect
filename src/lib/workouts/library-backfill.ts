/**
 * The pure half of supabase/ops/workout-library-backfill.mts: fill `workout_library` (T122,
 * migration 406) from the weeks saved before the live path existed.
 *
 * The rows come from `libraryRowsFromPlan` — the same function every live save calls — so a
 * backfilled row has the same fingerprint, name, type, distance, duration, pack and stored
 * workout as the live path would have written for that week. Two differences, both on purpose:
 * the times are the week's own `created_at` (not "now", which would put five years of sessions
 * at the top of the newest-seen list), and `first_seen_at` is set to the oldest week that
 * carried the workout.
 *
 * A trainee's week gives structure only, as on the live path. A week with no `athlete_id` read at
 * all counts as a trainee's.
 *
 * Dedupe is the live key, `fingerprint` (unique index). A fingerprint already in the table is
 * skipped, never overwritten — a live row is always at least as new as anything here. So a
 * second run inserts 0.
 */
import { libraryRowsFromPlan, type LibraryRow } from './library';

export interface BackfillPlan {
  id: string;
  parsed_workouts: unknown;
  created_at: string | null;
  /** The trainee the week was written for; null = the club's week. Required: a row read without it may be a trainee's. */
  athlete_id: string | null;
}

export type BackfillRow = LibraryRow & { first_seen_at: string };

/** Epoch used when a week has no created_at, so it sorts first and never looks newest. */
const NO_DATE = '1970-01-01T00:00:00.000Z';

const isoOf = (v: string | null | undefined): string => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : NO_DATE;
};

export interface Collected {
  plansScanned: number;
  /** Every (pack, workout) the plans carry that the live path would keep (steps + name), before dedupe. */
  workoutsFound: number;
  /** One row per fingerprint. */
  rows: BackfillRow[];
}

/**
 * Merge many weeks into one row per fingerprint. The newest week wins `source_plan_id`,
 * `last_seen_at` and the stored copy (as the live upsert would have left it); the oldest
 * week gives `first_seen_at`. Order of `plans` does not matter.
 */
export function collectBackfillRows(plans: BackfillPlan[], into?: Map<string, BackfillRow>): Collected & { byFingerprint: Map<string, BackfillRow> } {
  const byFingerprint = into ?? new Map<string, BackfillRow>();
  let workoutsFound = 0;
  for (const plan of plans) {
    const at = isoOf(plan.created_at);
    const rows = libraryRowsFromPlan(plan.parsed_workouts, plan.id ? String(plan.id) : null, at, { personal: plan.athlete_id !== null });
    workoutsFound += rows.length;
    for (const row of rows) {
      const prev = byFingerprint.get(row.fingerprint);
      if (!prev) {
        byFingerprint.set(row.fingerprint, { ...row, first_seen_at: at });
        continue;
      }
      const first_seen_at = at < prev.first_seen_at ? at : prev.first_seen_at;
      // Ties keep the row already held, so the result does not depend on input order beyond the date.
      const newer = row.last_seen_at > prev.last_seen_at
        || (row.last_seen_at === prev.last_seen_at && String(row.source_plan_id) > String(prev.source_plan_id));
      byFingerprint.set(row.fingerprint, newer ? { ...row, first_seen_at } : { ...prev, first_seen_at });
    }
  }
  return { plansScanned: plans.length, workoutsFound, rows: [...byFingerprint.values()], byFingerprint };
}

/** Split rows into those to insert and those whose fingerprint the table already has. */
export function partitionNew(rows: BackfillRow[], existing: ReadonlySet<string>): { toInsert: BackfillRow[]; present: BackfillRow[] } {
  const toInsert: BackfillRow[] = [];
  const present: BackfillRow[] = [];
  for (const r of rows) (existing.has(r.fingerprint) ? present : toInsert).push(r);
  return { toInsert, present };
}

export const packLabel = (g: number | null): string => (g == null ? 'no pack (flat week)' : `pack ${g}`);

/** Count per pack: would-insert and already-present. Keys sorted: pack 1..3, then no pack. */
export function perPack(toInsert: BackfillRow[], present: BackfillRow[]): Array<{ pack: string; insert: number; present: number }> {
  const m = new Map<number | null, { insert: number; present: number }>();
  const bump = (g: number | null, k: 'insert' | 'present') => {
    const c = m.get(g) ?? { insert: 0, present: 0 };
    c[k] += 1;
    m.set(g, c);
  };
  toInsert.forEach((r) => bump(r.group_number, 'insert'));
  present.forEach((r) => bump(r.group_number, 'present'));
  return [...m.entries()]
    .sort(([a], [b]) => (a ?? 99) - (b ?? 99))
    .map(([g, c]) => ({ pack: packLabel(g), ...c }));
}

export function chunk<T>(xs: T[], size: number): T[][] {
  if (!(size >= 1)) throw new Error('chunk size must be >= 1');
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/** A short line per row for the dry-run sample. No athlete data exists in a row, so nothing personal is printed. */
export function sampleLine(r: BackfillRow): string {
  const km = r.distance_km == null ? '-' : `${r.distance_km}km`;
  const min = r.duration_sec == null ? '-' : `${Math.round(r.duration_sec / 60)}min`;
  return `${r.fingerprint.slice(0, 10)}  ${packLabel(r.group_number).padEnd(19)} ${r.workout_type.padEnd(11)} ${km.padStart(8)} ${min.padStart(6)}  ${r.first_seen_at.slice(0, 10)}..${r.last_seen_at.slice(0, 10)}  ${r.name}`;
}

export interface BackfillArgs {
  apply: boolean;
  readBatch: number;
  writeBatch: number;
  sample: number;
}

/** `--apply` writes; anything else is a dry run. Unknown flags are an error, so a typo never writes. */
export function parseBackfillArgs(argv: string[]): BackfillArgs {
  const a: BackfillArgs = { apply: false, readBatch: 500, writeBatch: 200, sample: 10 };
  for (const arg of argv) {
    const [k, v] = arg.split('=', 2);
    if (k === '--apply' && v === undefined) a.apply = true;
    else if (k === '--dry-run' && v === undefined) continue;
    else if ((k === '--read-batch' || k === '--write-batch' || k === '--sample') && v !== undefined) {
      const n = Number(v);
      if (!Number.isInteger(n) || n < (k === '--sample' ? 0 : 1) || n > 5000) throw new Error(`bad value for ${k}: ${v}`);
      if (k === '--read-batch') a.readBatch = n;
      else if (k === '--write-batch') a.writeBatch = n;
      else a.sample = n;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (a.apply && argv.includes('--dry-run')) throw new Error('--apply and --dry-run together');
  return a;
}
