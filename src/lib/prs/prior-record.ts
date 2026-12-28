import type { ClubRecordsSnapshot, ClubSnapshotBreak } from './club-records-store';
import type { PrOverride } from './overrides';
import { isBelievableOverride } from './record-bests';

/**
 * The runner's record for `bucketKey` that one run is held against, read off the club
 * records snapshot (club-records-store: the stored table, not a recompute). It is the record
 * NOT counting this run — the same answer as recomputing their bests over every other run:
 *
 *  - their table entry, when it was set on another run (or is a stated time);
 *  - when this run IS the record, the break before it in their record history.
 *
 * Null when the snapshot has no entry for them (no qualifying run, or an athlete the shared
 * table leaves out: test accounts, U21). Pure; exported for tests.
 */
export function priorRecordFromSnapshot(
  snapshot: Pick<ClubRecordsSnapshot, 'buckets' | 'breaks'> | null,
  athleteId: string | null,
  bucketKey: string,
  activityId: string,
): { seconds: number; date: string | null } | null {
  if (!snapshot || !athleteId) return null;
  const entry = snapshot.buckets.find((b) => b.key === bucketKey)?.entries.find((e) => e.athleteId === athleteId);
  if (!entry) return null;
  if (entry.activityId !== activityId) {
    return entry.seconds ? { seconds: entry.seconds, date: entry.date ? String(entry.date).slice(0, 10) : null } : null;
  }
  // This run is the record: the one it broke. Breaks are oldest first, each faster than the last.
  const history = snapshot.breaks?.[bucketKey]?.[athleteId] ?? [];
  const at = history.findIndex((b) => b.activityId === activityId);
  const prev = at > 0 ? history[at - 1] : null;
  return prev?.seconds ? { seconds: prev.seconds, date: prev.date ? String(prev.date).slice(0, 10) : null } : null;
}

/** The run the record of `priorRecordFromSnapshot` was set on. Null for a stated time, or when there is no such record. */
export function priorRecordRunId(
  snapshot: Pick<ClubRecordsSnapshot, 'buckets' | 'breaks'> | null,
  athleteId: string | null,
  bucketKey: string,
  activityId: string,
): string | null {
  if (!snapshot || !athleteId) return null;
  const entry = snapshot.buckets.find((b) => b.key === bucketKey)?.entries.find((e) => e.athleteId === athleteId);
  if (!entry) return null;
  if (entry.activityId !== activityId) return entry.activityId ?? null;
  const history = snapshot.breaks?.[bucketKey]?.[athleteId] ?? [];
  const at = history.findIndex((b) => b.activityId === activityId);
  return at > 0 ? history[at - 1].activityId ?? null : null;
}

/**
 * The same for the runner and staff while results wait for approval: `shown` is what the club table says, `own` the runner's full
 * history at this distance when the table leaves something out, `stated` the time they gave by hand (it replaces the best).
 */
export function ownPriorRecord(
  shown: { seconds: number; date: string | null } | null,
  own: ClubSnapshotBreak[] | undefined,
  stated: PrOverride | undefined,
  activityId: string,
): { seconds: number; date: string | null } | null {
  if (stated?.hidden) return null;
  if (stated?.seconds != null && isBelievableOverride(stated)) return { seconds: stated.seconds, date: stated.achievedOn };
  if (!own?.length) return shown;
  const prev = own.at(-1)!.activityId === activityId ? own.at(-2) : own.at(-1);
  return prev ? { seconds: prev.seconds, date: prev.date.slice(0, 10) } : null;
}
