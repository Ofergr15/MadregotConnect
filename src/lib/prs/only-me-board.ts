import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { apiError } from '@/lib/api-error';
import { isMarked, onlyMeOn, readOnlyMeRuns, withoutMarked, type OnlyMeRun, type OnlyMeRuns, type OnlyMeViewer } from '@/lib/feed/only-me';
import { publicView, readContext } from '@/lib/result-approval/readers';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { applyPrLaps, loadPrLaps } from './attach-laps';
import { computeClubRecords, type ClubRecordAthlete, type ClubRecordEntry } from './club-records';
import type { ClubRecordsSnapshot, ClubSnapshotBreak } from './club-records-store';
import { readPrExclusions } from './exclusions-store';
import { readPrOverrides } from './overrides-store';
import { PR_BUCKETS, type RunActivityRow } from './pr-buckets';
import { realBreaks, recordBreaks } from './record-history';

/**
 * The stored club records as one member may get them, behind `only_me_everywhere` (lib/feed/only-me). The stored table itself is
 * the whole club's and does not change. A runner with a marked run in it gets the rows of their other runs instead, computed from
 * their own history by the same functions.
 */
type Db = ReturnType<typeof createServerClient>;

/** null = the table as it is stored (staff, or the switch is off). */
export type BoardMarks = { viewerId: string | null; runs: OnlyMeRuns | null } | null;

/** Depends on nothing in the table, so a route asks for it beside the table. `athleteIds`: only these runners' marks. Never rejects. */
export async function readBoardMarks(db: Db, viewer: OnlyMeViewer, athleteIds?: string[]): Promise<BoardMarks> {
  if (viewer.isStaff || viewer.isSuperUser || !(await onlyMeOn(db))) return null;
  return { viewerId: viewer.athleteId ?? null, runs: await readOnlyMeRuns(db, athleteIds) };
}

/** The switch is on and the marks could not be read. */
export const marksUnread = (marks: BoardMarks) => !!marks && !marks.runs;

/** A board without most of its rows reads as the real one, so a whole board is not answered then and the app keeps the one it has. */
export const boardNotRead = () => apiError(503, 'Records could not be read, try again', 'unavailable');

interface OwnRows { entries: Map<string, ClubRecordEntry>; breaks: Map<string, ClubSnapshotBreak[]> }

/** The table for this viewer. `only`: the runners the answer is about, when it is not about everybody. Never throws. */
export async function boardForViewer(db: Db, snapshot: ClubRecordsSnapshot, marks: BoardMarks, only?: string[]): Promise<ClubRecordsSnapshot> {
  if (!marks) return snapshot;
  const { viewerId, runs } = marks;
  if (!runs) return judged(snapshot, (e) => e.athleteId === viewerId || (!e.activityId && e.source === 'manual'));

  const about = only ? new Set(only) : null;
  const touched = [...runs].filter(([id, list]) => id !== viewerId && (!about || about.has(id)) && holdsOne(snapshot, id, list));
  if (!touched.length) return snapshot;
  const rows = new Map<string, OwnRows | null>();
  // A few at a time: each is one runner's whole history. Kept after the first time (openRows).
  for (let i = 0; i < touched.length; i += 4) {
    await Promise.all(touched.slice(i, i + 4).map(async ([id, list]) => { rows.set(id, await openRows(db, snapshot, id, list)); }));
  }
  const left = judged(snapshot, (e) => {
    if (!rows.has(e.athleteId)) return true;
    // Their other runs were not read: what is not marked stays, and nothing takes the place of what is.
    return rows.get(e.athleteId) === null && !isMarked(runs.get(e.athleteId), e.activityId, e.date);
  });
  return {
    ...left,
    buckets: left.buckets.map((b) => ({
      ...b,
      entries: [...b.entries, ...[...rows.values()].flatMap((r) => r?.entries.get(b.key) ?? [])]
        .sort((x, y) => x.seconds - y.seconds || (x.date || '').localeCompare(y.date || '')),
    })),
    ...(left.breaks && {
      breaks: Object.fromEntries(Object.entries(left.breaks).map(([key, by]) => [key, {
        ...by, ...Object.fromEntries([...rows].flatMap(([id, r]) => { const list = r?.breaks.get(key); return list?.length ? [[id, list]] : []; })),
      }])),
    }),
  };
}

type Judged = Pick<ClubRecordEntry, 'athleteId' | 'activityId' | 'source' | 'date'>;
function judged(snapshot: ClubRecordsSnapshot, keep: (e: Judged) => boolean): ClubRecordsSnapshot {
  return {
    ...snapshot,
    buckets: snapshot.buckets.map((b) => ({ ...b, entries: b.entries.filter(keep) })),
    ...(snapshot.breaks && {
      breaks: Object.fromEntries(Object.entries(snapshot.breaks).map(([key, by]) => [key, Object.fromEntries(Object.entries(by)
        .map(([id, list]) => [id, list.filter((x) => keep({ athleteId: id, activityId: x.activityId, source: 'auto', date: x.date }))] as const).filter(([, list]) => list.length))])),
    }),
  };
}

function holdsOne(snapshot: ClubRecordsSnapshot, athleteId: string, marks: OnlyMeRun[]): boolean {
  return snapshot.buckets.some((b) => b.entries.some((e) => e.athleteId === athleteId && isMarked(marks, e.activityId, e.date)))
    || Object.values(snapshot.breaks ?? {}).some((by) => (by[athleteId] ?? []).some((x) => isMarked(marks, x.activityId, x.date)));
}

/** One runner's rows without their marked runs, kept for as long as the table and the marks are the same. */
const kept = new Map<string, Promise<OwnRows>>();
const KEEP = 200;

async function openRows(db: Db, snapshot: ClubRecordsSnapshot, athleteId: string, marks: OnlyMeRun[]): Promise<OwnRows | null> {
  const key = [athleteId, snapshot.computedAt, ...marks.map((m) => m.id).sort()].join('|');
  let rows = kept.get(key);
  if (!rows) {
    rows = computeOpenRows(db, snapshot, athleteId, marks);
    kept.set(key, rows);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value as string);
  }
  try {
    return await rows;
  } catch (err) {
    kept.delete(key);
    console.error('Club records: one runner\'s other runs not read:', errorCode(err));
    return null;
  }
}

async function computeOpenRows(db: Db, snapshot: ClubRecordsSnapshot, athleteId: string, marks: OnlyMeRun[]): Promise<OwnRows> {
  const [acts, laps, stated, takenOut, approval] = await Promise.all([
    fetchAllRows<RunActivityRow & { id: string }>((from, to) => db.from('athlete_activities')
      .select('id, activity_name, activity_type, start_time, distance, duration').eq('athlete_id', athleteId).order('id').range(from, to)),
    loadPrLaps(db, athleteId), readPrOverrides(db, athleteId), readPrExclusions(db, athleteId),
    readContext(db, athleteId),
  ]);
  // `club_result_approval` (off = null): what takes the place of a marked run is public only by the club table's own rule. Not read = not kept.
  if (approval && !approval.known) throw new Error('result approvals not read');
  const open = applyPrLaps(withoutMarked(acts, marks), laps);
  const { excluded, overrides } = approval ? publicView(approval, athleteId, { runs: open, excluded: takenOut, overrides: stated }) : { excluded: takenOut, overrides: stated };
  const known = snapshot.buckets.flatMap((b) => b.entries).find((e) => e.athleteId === athleteId);
  const athlete: ClubRecordAthlete = { id: athleteId, name: known?.name ?? '', groupId: known?.groupId ?? null, gender: known?.gender ?? null };
  const table = computeClubRecords({
    athletes: known ? [athlete] : [], runsByAthlete: new Map([[athleteId, open]]),
    overridesByAthlete: new Map([[athleteId, overrides]]), exclusionsByAthlete: new Map([[athleteId, excluded]]),
  });
  return {
    entries: new Map(table.flatMap((b) => b.entries.map((e) => [b.key, e] as const))),
    breaks: new Map(PR_BUCKETS.map((b) => [b.key, realBreaks(recordBreaks(open, b.key, excluded))
      .map((x) => ({ date: x.date, seconds: x.seconds, activityId: x.activityId, activityName: x.activityName }))])),
  };
}
