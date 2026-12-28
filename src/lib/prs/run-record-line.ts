import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import type { ClubRecordsSnapshot, ClubSnapshotBreak } from './club-records-store';
import { isExcluded, readPrExclusions, type PrExclusions } from './exclusions-store';
import type { PrOverride } from './overrides';
import { readPrOverrides } from './overrides-store';
import { isRunType, isUnmeasuredRunType } from '@/lib/activities/sport';
import { bucketEffort, PR_BUCKETS, type RunActivityRow } from './pr-buckets';
import { isBelievableOverride } from './record-bests';

/**
 * "שיא אישי · 5 ק״מ · 21:08" on the run page (the app's `native_run_record_line`, off): the records ONE run set.
 *
 * Read off the stored club records table, which GET /api/activities/analysis reads anyway, and never by walking the runner's whole
 * history on every run page. On top of it, two small reads about this runner: what they took out of their records, and the times
 * they stated by hand, so the line says what their profile says.
 *
 * Nothing is said of a run whose distance the watch did not measure (treadmill, virtual), of an effort faster than a person runs
 * (bucketEffort), of a run taken out of the record, or at a distance the runner hid. A runner the table leaves out (test accounts,
 * under 21) has no line.
 */
export interface RunRecordLine {
  bucket: string;
  seconds: number;
  /** false: it was the record, and is not any more. */
  current: boolean;
  /** The record just before this run: its time alone. Not there: the first at this distance, a time stated by hand, or not for this caller. */
  previous?: { seconds: number };
}

type Db = ReturnType<typeof createServerClient>;
type Run = RunActivityRow & { id: string };

/** Shorter than this holds no record at any distance. */
const SHORTEST_M = Math.min(...PR_BUCKETS.map((b) => b.meters * (1 - b.under)));

/** Can this run hold a record at all? Asked before anything is read. */
export function mayHoldRecord(run: Pick<RunActivityRow, 'distance' | 'duration' | 'activity_type'>): boolean {
  return run.duration > 0 && run.distance >= SHORTEST_M && isRunType(run.activity_type) && !isUnmeasuredRunType(run.activity_type);
}

/** The stated time against what this run did. null = say nothing at this distance. */
function withStated(mine: RunRecordLine, runDay: string, stated: PrOverride | undefined, tellStated: boolean): RunRecordLine | null {
  if (!stated) return mine;
  if (!tellStated || stated.hidden || stated.seconds == null) return null;
  const day = stated.achievedOn?.slice(0, 10) ?? null;
  // The same day: the runner's own correction of this run (a chip time).
  if (day === runDay) return { ...mine, seconds: stated.seconds, current: true };
  // Slower than this run: they say this run's time is not right.
  if (stated.seconds > mine.seconds) return null;
  // Already theirs before this run: it broke nothing.
  if (day && day < runDay) return null;
  return stated.seconds < mine.seconds ? { ...mine, current: false } : mine;
}

/** Pure; exported for tests. `breaks`: distance → this runner's records, oldest first. `tellStated` false: a stated time may still wait for approval. */
export function recordLineOf(p: {
  run: Run;
  breaks: Record<string, ClubSnapshotBreak[]>;
  excluded: PrExclusions;
  stated: PrOverride[];
  /** The table is older than this run, and no other run came since. */
  newer: boolean;
  tellStated: boolean;
}): RunRecordLine[] {
  const { run, excluded } = p;
  if (!mayHoldRecord(run)) return [];
  const known = Object.values(p.breaks).some((list) => list.length > 0);
  const out: RunRecordLine[] = [];
  for (const b of PR_BUCKETS) {
    if (isExcluded(excluded, run.id, b.key)) continue;
    const list = (p.breaks[b.key] ?? []).filter((x) => !isExcluded(excluded, x.activityId, b.key));
    const at = list.findIndex((x) => x.activityId === run.id);
    let mine: RunRecordLine | null = at < 0 ? null : { bucket: b.key, seconds: list[at].seconds, current: at === list.length - 1 };
    if (!mine && p.newer && known) {
      const effort = bucketEffort(run, b);
      const best = list.at(-1);
      if (effort && (!best || (effort.seconds < best.seconds && best.date <= run.start_time))) {
        mine = { bucket: b.key, seconds: effort.seconds, current: true };
      }
    }
    const said = mine && withStated(mine, run.start_time.slice(0, 10),
      p.stated.find((o) => o.bucketKey === b.key && isBelievableOverride(o)), p.tellStated);
    if (said) out.push(said);
  }
  return out;
}

/**
 * The record this run was held against at `bucket`: the one right before it in their list. None when they took that one out of their
 * records since, or stated a time at this distance: the one before it is not what this run broke. Pure; exported for tests.
 */
export function recordBefore(p: {
  runId: string; bucket: string; list: ClubSnapshotBreak[]; excluded: PrExclusions; stated: PrOverride[];
}): ClubSnapshotBreak | null {
  if (p.stated.some((o) => o.bucketKey === p.bucket && isBelievableOverride(o))) return null;
  const at = p.list.findIndex((x) => x.activityId === p.runId);
  const before = at < 0 ? p.list.at(-1) : p.list[at - 1];
  return before && !isExcluded(p.excluded, before.activityId, p.bucket) ? before : null;
}

/** Another run of theirs that could hold a record, about as new as the table or newer: then only the next table knows. */
async function anotherSince(db: Db, run: Run, athleteId: string, computedAt: string): Promise<boolean> {
  const at = Date.parse(computedAt);
  if (!Number.isFinite(at)) return true;
  const { data, error } = await db.from('athlete_activities').select('id')
    .eq('athlete_id', athleteId).neq('id', run.id).gte('distance', SHORTEST_M)
    .gte('start_time', new Date(at - 86_400_000).toISOString().slice(0, 10)).limit(1);
  return !!error || !!data?.length;
}

/** null = not read, and then nothing is said. Never throws. */
export async function readRecordLine(db: Db, p: {
  run: Run;
  athleteId: string;
  /** As this viewer may see it (boardForViewer). */
  snapshot: ClubRecordsSnapshot | null;
  /** The runner's own full histories while results wait for approval, for them and staff only. */
  own?: Record<string, ClubSnapshotBreak[]>;
  /** Results wait for approval and this viewer is told of public ones only. */
  publicOnly: boolean;
  /** For a teammate: the stored table, and which of these runs they may be told the time of (earlier-run). */
  teammate?: { whole: ClubRecordsSnapshot | null; told: (runIds: string[]) => Promise<Set<string>> };
}): Promise<RunRecordLine[] | null> {
  if (!p.snapshot?.breaks) return null;
  try {
    const breaks = Object.fromEntries(PR_BUCKETS.map((b) => [b.key, p.own?.[b.key] ?? p.snapshot!.breaks![b.key]?.[p.athleteId] ?? []]));
    const at = Date.parse(p.snapshot.computedAt);
    // A run of the last day before the table may have come in after it: a watch sends late.
    const late = Number.isFinite(at) && Date.parse(`${p.run.start_time.slice(0, 19)}Z`) >= at - 86_400_000;
    const [excluded, stated, another] = await Promise.all([
      readPrExclusions(db, p.athleteId), readPrOverrides(db, p.athleteId),
      late && !p.publicOnly ? anotherSince(db, p.run, p.athleteId, p.snapshot.computedAt) : true,
    ]);
    const lines = recordLineOf({ run: p.run, breaks, excluded, stated, newer: !another, tellStated: !p.publicOnly });
    // Read off the stored table and not off what this caller sees of it: a run left out of theirs is not replaced by an older one.
    const before = lines.map((r) => recordBefore({
      runId: p.run.id, bucket: r.bucket, excluded, stated,
      list: p.teammate ? p.teammate.whole?.breaks?.[r.bucket]?.[p.athleteId] ?? [] : breaks[r.bucket],
    }));
    const told = p.teammate && await p.teammate.told(before.flatMap((b) => b?.activityId ?? []));
    return lines.map((r, i) => {
      const b = before[i];
      const id = b?.activityId;
      const shown = b && (!told || (!!id && told.has(id) && breaks[r.bucket].some((x) => x.activityId === id)));
      return shown ? { ...r, previous: { seconds: b.seconds } } : r;
    });
  } catch (err) {
    console.error('Run record line not read:', errorCode(err));
    return null;
  }
}
