import { errorCode } from '@/lib/errors/swallowed';
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { createServerClient } from '@/lib/supabase/server';
import type { ClubRecordsSnapshot } from './club-records-store';

type Db = ReturnType<typeof createServerClient>;
interface Viewer { athleteId?: string | null; isStaff?: boolean; isSuperUser?: boolean }

/** The read that is under way. A dropped one (a frozen function) is not waited for longer than this. */
const SHARE_MS = 10_000;
let running: { at: number; runs: Promise<Set<string> | null> } | null = null;

async function readRuns(db: Db): Promise<Set<string> | null> {
  try {
    // `payload` has no index, so every page goes over the whole table: two at a time, and the rest of the database stays free.
    const rows = await fetchAllRows<{ activity_id: string }>((from, to) => db.from('feed_items').select('activity_id')
      .not('activity_id', 'is', null).contains('payload', { hiddenFields: ['pace'] }).order('id').range(from, to), 2);
    return new Set(rows.map((r) => String(r.activity_id)));
  } catch (err) {
    console.error('Record boards: hidden stats not read:', errorCode(err));
    return null;
  }
}

/**
 * The runs whose pace the runner hides (`feed_items.payload.hiddenFields`), for the record boards: a record is a time over a
 * distance. The default for all runs is asked of the roster (isOnTimeTable), this is the choice made on one run.
 * Staff get everything, so nothing is read for them. null = not read. Never rejects.
 * Whoever asks while it is being read gets that same read. Nothing is kept after it, so the next one reads again.
 */
export async function readHiddenPaceRuns(db: Db, viewer: Viewer): Promise<Set<string> | null> {
  if (viewer.isStaff || viewer.isSuperUser) return new Set();
  if (running && Date.now() - running.at < SHARE_MS) return running.runs;
  const mine = { at: Date.now(), runs: readRuns(db) };
  running = mine;
  try {
    return await mine.runs;
  } finally {
    if (running === mine) running = null;
  }
}

/** The table without other runners' times from those runs. The runner keeps their own. */
export function withoutHiddenPace<S extends Pick<ClubRecordsSnapshot, 'buckets' | 'breaks'>>(snapshot: S, runs: Set<string>, viewerId: string | null | undefined): S {
  if (!runs.size) return snapshot;
  const keep = (athleteId: string, activityId: string | null | undefined) => athleteId === viewerId || !activityId || !runs.has(activityId);
  return {
    ...snapshot,
    buckets: snapshot.buckets.map((b) => ({ ...b, entries: b.entries.filter((e) => keep(e.athleteId, e.activityId)) })),
    ...(snapshot.breaks && {
      breaks: Object.fromEntries(Object.entries(snapshot.breaks).map(([key, by]) => [key, Object.fromEntries(Object.entries(by)
        .map(([id, list]) => [id, list.filter((x) => keep(id, x.activityId))] as const).filter(([, list]) => list.length))])),
    }),
  };
}
