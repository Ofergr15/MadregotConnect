import type { createServerClient } from '@/lib/supabase/server';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { noteSwallowed } from '@/lib/errors/swallowed';
import type { ClubRecordEntry } from '@/lib/prs/club-records';
import { readClubRecords, type ClubRecordsSnapshot, type ClubSnapshotBreak } from '@/lib/prs/club-records-store';
import type { PrExclusions } from '@/lib/prs/exclusions-store';
import type { PrOverride } from '@/lib/prs/overrides';
import { PR_BUCKETS, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { officialRecordTimes } from '@/lib/race-results/records';
import { readRoster } from '@/lib/records/server';
import { israelToday } from '@/lib/utils';
import type { YearStats } from '@/lib/birthday-year/stats';
import { clubHiddenIds } from '@/lib/youth/world';
import { neverAsked, ownState, readOwnBreaks, recordCandidates, type OwnState } from './apply';
import { FASTER_SLACK_SEC, matchDecision, placesOf, runKey, sexOf, splitPublic, statedKey, toAsk, TOP, type Candidate, type Decision, type Held, type Runner } from './rule';
import { approvalMode, privateRuns, readDecisions, writeAsks, type Ask } from './store';

/**
 * What the screens that show ONE runner's records may say while `club_result_approval` is on (design RESULT-APPROVAL-27-12, piece S3).
 * The runner and staff keep every time; everybody else gets the public results. Off, or its table is missing: readContext answers
 * null and the caller does exactly what it did before.
 *
 * NOT READ IS NOT PUBLIC: when the switch, the decisions or the roster could not be read (`known: false`), others see only what
 * already stands in the stored club table, and the runner is told nothing about waiting. Never throws.
 */

type Db = ReturnType<typeof createServerClient>;

export interface ApprovalContext {
  known: boolean;
  snapshot: ClubRecordsSnapshot | null;
  decisions: Decision[];
  /** Everybody the club table is about. Nobody is ever asked about a runner who is not in it, so their screens stay as they were. */
  members: Set<string>;
  /** Off the boards, or hiding pace: in nobody's place. */
  hidden: Set<string>;
  sex: Map<string, 'm' | 'f' | null>;
  official: Map<string, { bucket: string; seconds: number }>;
}

/** Null = off. `athleteId`: only this runner's decisions. */
export async function readContext(db: Db, athleteId?: string): Promise<ApprovalContext | null> {
  const mode = await approvalMode(db);
  if (mode === 'off') return null;
  const snapshot = await readClubRecords(db).catch(() => null);
  // The table everybody sees was made without approvals: a switch that was not read hides nothing of it.
  if (mode === 'unknown' && snapshot && !snapshot.approvals) return null;
  const unknown: ApprovalContext = { known: false, snapshot, decisions: [], members: new Set(), hidden: new Set(), sex: new Map(), official: new Map() };
  if (mode === 'unknown' || !snapshot) return unknown;
  try {
    const [decisions, roster, out, official] = await Promise.all([
      readDecisions(db, 'records', athleteId), readRoster(db, israelToday()), clubHiddenIds(db as never, testAccountIds(db as never)), officialRecordTimes(db as never),
    ]);
    const people = roster.filter((p) => !out.has(p.id));
    return {
      known: true, snapshot, decisions, official,
      members: new Set(people.map((p) => p.id)),
      hidden: new Set(people.filter((p) => p.optOut || p.hidesPace).map((p) => p.id)),
      sex: new Map(people.map((p) => [p.id, sexOf(p.gender)])),
    };
  } catch (err) {
    noteSwallowed('result-approval.context', err);
    return unknown;
  }
}

export interface PublicView {
  /** The runner's own exclusions with every run that may not be shown, for the functions that compute records. */
  excluded: PrExclusions;
  overrides: PrOverride[];
  /** Bucket → the runs of theirs that may not be shown as a result. */
  off: Map<string, Set<string>>;
  held: Array<Held & { bucket: string }>;
}

const entriesOf = (ctx: ApprovalContext, bucket: string): ClubRecordEntry[] => ctx.snapshot?.buckets.find((b) => b.key === bucket)?.entries ?? [];

/** Does this result already stand in the stored club table, or in its histories, at about this time? */
function stands(ctx: ApprovalContext, bucket: string, athleteId: string, c: Pick<Candidate, 'activityId' | 'seconds'>): boolean {
  const mine = entriesOf(ctx, bucket).filter((e) => e.athleteId === athleteId);
  if (!c.activityId) return mine.some((e) => !e.activityId && e.seconds === c.seconds);
  return [...mine, ...(ctx.snapshot?.breaks?.[bucket]?.[athleteId] ?? [])]
    .some((e) => e.activityId === c.activityId && c.seconds >= e.seconds - FASTER_SLACK_SEC);
}

/** A row of the stored table as an approved result: it is public already. `run`: its run, by which a copy is recognised. */
function stored(ctx: ApprovalContext, bucket: string, e: ClubRecordEntry, run?: RunActivityRow): { candidate: Candidate; decision: Decision } {
  const official = e.activityId ? ctx.official.get(e.activityId) : undefined;
  const officialSeconds = official?.bucket === bucket ? official.seconds : null;
  const shape = { startAt: run?.start_time ?? (e.activityId ? e.date : null), distanceM: run?.distance ?? null, durationSec: run?.duration ?? null };
  const candidate: Candidate = {
    resultKey: e.activityId ? runKey(e.activityId) : statedKey(e.athleteId, e.seconds, e.date), seconds: e.seconds, activityId: e.activityId,
    ...shape, fromSegment: e.fromSegment, officialSeconds,
  };
  return {
    candidate,
    decision: {
      id: `stored:${e.athleteId}`, version: 1, table: 'records', bucket, athleteId: e.athleteId, runnerName: null, resultKey: candidate.resultKey,
      activityId: e.activityId, ...shape, seconds: Math.min(e.seconds, officialSeconds ?? e.seconds), fromSegment: e.fromSegment,
      status: 'approved', origin: 'baseline', waitingSince: '', decidedAt: null, decidedBy: null,
    },
  };
}

/**
 * One runner's results under the same rule as the club table (splitPublic), against the table as it is stored: so a run of a minute
 * ago is already held. `part`: these are only some of their runs, so their row in the table counts beside them,
 * and `rows` has the runs behind it (tableRunIds).
 */
export function publicView(ctx: ApprovalContext, athleteId: string, o: { runs: RunActivityRow[]; excluded?: PrExclusions; overrides?: PrOverride[]; part?: boolean; rows?: RunActivityRow[] }): PublicView {
  const view: PublicView = { excluded: o.excluded ?? new Map(), overrides: o.overrides ?? [], off: new Map(), held: [] };
  if (ctx.known && !ctx.members.has(athleteId)) return view;
  const excluded: PrExclusions = new Map(view.excluded);
  for (const { key } of PR_BUCKETS) {
    const candidates = recordCandidates(athleteId, o.runs, key, { excluded: o.excluded, overrides: o.overrides, official: ctx.official });
    let gone: Candidate[];
    let quiet: string[] = [];
    if (!ctx.known) {
      // At a distance they hid no run is a candidate, and it is not public for that.
      const all = candidates.length ? candidates : recordCandidates(athleteId, o.runs, key, { excluded: o.excluded, official: ctx.official });
      gone = all.filter((c) => !stands(ctx, key, athleteId, c));
    } else {
      const entries = entriesOf(ctx, key);
      const others = entries.filter((e) => e.athleteId !== athleteId && ctx.members.has(e.athleteId) && !ctx.hidden.has(e.athleteId)).map((e) => ({ e, ...stored(ctx, key, e) }));
      const row = entries.find((e) => e.athleteId === athleteId);
      const mine = row && stored(ctx, key, row, row.activityId ? (o.rows ?? o.runs).find((r) => r.id === row.activityId) : undefined);
      const decisions = ctx.decisions.filter((d) => d.bucket === key && d.athleteId === athleteId);
      // Before the first table that was made with approvals, what stands in the old one is approved as it is (baselineOf).
      if (mine && (o.part || !ctx.snapshot?.approvals) && !decisions.some((d) => d.resultKey === mine.candidate.resultKey)) decisions.push(mine.decision);
      const list = o.part && mine && !candidates.some((c) => c.resultKey === mine.candidate.resultKey)
        ? [...candidates, mine.candidate].sort((a, b) => a.seconds - b.seconds) : candidates;
      const runners: Runner[] = [
        { id: athleteId, sex: ctx.sex.get(athleteId) ?? null, visible: !ctx.hidden.has(athleteId), candidates: list },
        ...others.map(({ e, candidate }) => ({ id: e.athleteId, sex: ctx.sex.get(e.athleteId) ?? null, visible: true, candidates: [candidate] })),
      ];
      const known = [...decisions, ...others.map((x) => x.decision)];
      const split = splitPublic(runners, known);
      gone = split.off.get(athleteId) ?? [];
      // Faster than the time they stated, or at a distance they hid: nobody is asked, and it is in no history others see (as in the table).
      const input = { runsByAthlete: new Map([[athleteId, o.runs]]), overridesByAthlete: new Map([[athleteId, o.overrides ?? []]]), exclusionsByAthlete: new Map([[athleteId, o.excluded ?? new Map()]]) };
      quiet = neverAsked(key, input, runners, split, { decisions: known, official: ctx.official }).get(athleteId) ?? [];
      for (const h of split.held) if (h.runnerId === athleteId) view.held.push({ ...h, bucket: key });
    }
    if (!gone.length && !quiet.length) continue;
    const ids = new Set([...gone.flatMap((c) => (c.activityId ? [c.activityId] : [])), ...quiet]);
    view.off.set(key, ids);
    for (const id of ids) excluded.set(id, new Set([...(excluded.get(id) ?? []), key]));
    if (gone.some((c) => !c.activityId)) view.overrides = view.overrides.filter((x) => x.bucketKey !== key);
  }
  if (view.off.size) view.excluded = excluded;
  return view;
}

/** The runs behind these runners' rows in the stored table. */
export function tableRunIds(ctx: ApprovalContext, athleteIds: string[]): string[] {
  return (ctx.snapshot?.buckets ?? []).flatMap((b) => b.entries.flatMap((e) => (e.activityId && athleteIds.includes(e.athleteId) ? [e.activityId] : [])));
}

/** What the runner and an admin are told about their best at one distance. Null: nothing to say. */
export async function ownApprovals(db: Db, ctx: ApprovalContext, athleteId: string, view: PublicView, bests: Array<{ key: string; seconds: number | null; date: string | null; activityId: string | null }>, runs: RunActivityRow[]): Promise<Map<string, OwnState>> {
  const out = new Map<string, OwnState>();
  const mine = bests.flatMap((b) => {
    const h = view.held.find((x) => x.bucket === b.key && x.candidate.activityId === b.activityId && x.candidate.seconds === b.seconds);
    return h ? [b] : [];
  });
  if (!mine.length) return out;
  const ids = mine.flatMap((b) => (b.activityId ? [b.activityId] : []));
  // Not read: it is held either way, only the reason is not known.
  const secret = ids.length ? await privateRuns(db, ids).catch(() => new Set<string>()) : new Set<string>();
  for (const b of mine) {
    const run = b.activityId ? runs.find((r) => r.id === b.activityId) : undefined;
    out.set(b.key, ownState({ ...b, distanceM: run?.distance ?? null, durationSec: run?.duration ?? null }, {
      athleteId, sex: ctx.sex.get(athleteId) ?? null, decisions: ctx.decisions.filter((d) => d.bucket === b.key && d.athleteId === athleteId),
      entries: entriesOf(ctx, b.key).filter((e) => ctx.members.has(e.athleteId)), hidden: ctx.hidden, privateRun: !!b.activityId && secret.has(b.activityId),
    }));
  }
  return out;
}

/**
 * Ask the admins now about runs that just came in, not at the table's next computation. Publishes nothing and withdraws nothing.
 * Only against a table made with approvals: before it, what stands there has no row yet and would be asked about.
 */
export async function askEarly(db: Db, ctx: ApprovalContext, view: PublicView, recent: (startAt: string) => boolean): Promise<Decision[]> {
  if (!ctx.known || !ctx.snapshot?.approvals) return [];
  const asks: Ask[] = PR_BUCKETS.flatMap(({ key }) => toAsk({ public: new Map(), off: new Map(), held: view.held.filter((h) => h.bucket === key) })
    .filter((h) => !!h.candidate.startAt && recent(h.candidate.startAt))
    .map((h) => ({ table: 'records' as const, bucket: key, athleteId: h.runnerId, candidate: h.candidate, decision: h.decision })));
  if (!asks.length) return [];
  const secret = await privateRuns(db, asks.flatMap((a) => (a.candidate.activityId ? [a.candidate.activityId] : [])));
  return writeAsks(db, asks.filter((a) => !a.candidate.activityId || !secret.has(a.candidate.activityId)));
}

/** The runner's own record histories where something is held, for their own screens. Empty when off or not read: then the public ones are shown. */
export async function ownBreaks(db: Db, athleteId: string): Promise<Record<string, ClubSnapshotBreak[]>> {
  try {
    const mode = await approvalMode(db);
    if (mode === 'off') return {};
    if (mode === 'unknown') {
      const snapshot = await readClubRecords(db);
      if (snapshot && !snapshot.approvals) return {};
    }
    return await readOwnBreaks(db, athleteId);
  } catch (err) {
    noteSwallowed('result-approval.own-breaks', err);
    return {};
  }
}

/**
 * May somebody else be shown that this stretch beat the runner's record? Not while this run, or its copy, waits at this distance or was
 * turned down. Else yes when the run stands in the club table there, or when the time would not enter a top 10.
 */
export function mayShowAsRecord(ctx: ApprovalContext, athleteId: string, bucket: string, c: { activityId: string; seconds: number; startAt: string; distanceM: number | null; durationSec: number | null }): boolean {
  const asked = matchDecision({ ...c, resultKey: runKey(c.activityId), fromSegment: false }, ctx.decisions.filter((d) => d.bucket === bucket && d.athleteId === athleteId));
  if (asked?.status === 'waiting' || asked?.status === 'rejected') return false;
  // By the run alone: the trace measures a stretch a little differently from the laps the table is made of.
  if ([...entriesOf(ctx, bucket).filter((e) => e.athleteId === athleteId), ...(ctx.snapshot?.breaks?.[bucket]?.[athleteId] ?? [])].some((e) => e.activityId === c.activityId)) return true;
  if (!ctx.known) return false;
  if (!ctx.members.has(athleteId)) return true;
  const shown = entriesOf(ctx, bucket).filter((e) => e.athleteId !== athleteId && ctx.members.has(e.athleteId) && !ctx.hidden.has(e.athleteId));
  const places = placesOf(c.seconds, ctx.sex.get(athleteId) ?? null, shown.map((e) => ({ seconds: e.seconds, sex: ctx.sex.get(e.athleteId) ?? null })));
  return places.all > TOP && (places.sex == null || places.sex > TOP);
}

/** A runner's year as a teammate may see it (the birthday story): without a best, or a run of the year, that is not public. The same object when nothing is left out. */
export async function publicYear(db: Db, athleteId: string, year: YearStats): Promise<YearStats> {
  const ctx = await readContext(db, athleteId);
  if (!ctx) return year;
  if (ctx.known && !ctx.members.has(athleteId)) return year;
  // The runs as they are stored: by its real start and length a copy is recognised. One that was not read is not public.
  const ids = [...new Set(year.bests.flatMap((b) => (b.activityId ? [b.activityId] : [])))];
  if (!ids.length) return year;
  const { data } = await db.from('athlete_activities').select('id, activity_name, activity_type, start_time, distance, duration, laps').in('id', [...new Set([...ids, ...tableRunIds(ctx, [athleteId])])]);
  const rows = (data ?? []) as RunActivityRow[];
  const runs = rows.filter((r) => ids.includes(r.id!));
  const { off } = publicView(ctx, athleteId, { runs, rows, part: true });
  const gone = (key: string, id: string | null | undefined) => {
    if (!id) return false;
    const run = runs.find((r) => r.id === id);
    if (!run || off.get(key)?.has(id)) return true;
    // The year counts it but the club table would not (no candidate, so the rule above said nothing): then by its decision and place.
    if (recordCandidates(athleteId, [run], key, { official: ctx.official }).length) return false;
    const seconds = year.bests.find((b) => b.key === key)?.seconds;
    return seconds == null || !mayShowAsRecord(ctx, athleteId, key, { activityId: id, seconds, startAt: run.start_time, distanceM: run.distance, durationSec: run.duration });
  };
  const bests = year.bests.filter((b) => !gone(b.key, b.activityId));
  const moment = year.moment && gone(year.moment.key, year.moment.activityId) ? null : year.moment;
  return bests.length === year.bests.length && moment === year.moment ? year : { ...year, bests, moment };
}
