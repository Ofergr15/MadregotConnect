import type { createServerClient } from '@/lib/supabase/server';
import type { ClubRecordAthlete, ClubRecordBucket, ClubRecordEntry } from '@/lib/prs/club-records';
import type { ClubRecordsSnapshot, ClubSnapshotBreak } from '@/lib/prs/club-records-store';
import { isExcluded, type PrExclusions } from '@/lib/prs/exclusions-store';
import type { PrOverride } from '@/lib/prs/overrides';
import { bucketEffort, filterQualifyingRuns, measuredRuns, PR_BUCKETS, startMs, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { isBelievableOverride } from '@/lib/prs/record-bests';
import {
  fastest, matchDecision, placesOf, runKey, sexOf, slowest, splitPublic, stillApproved, statedKey, toAsk, TOP,
  type Candidate, type Decision, type Runner, type Split,
} from './rule';
import { privateRuns, withdraw, writeAsks, type Ask } from './store';

/** The records table (5k, 10k, hm, fm) under the approval rule. The rule is in rule.ts; this turns runs into candidates and back. */

type Db = ReturnType<typeof createServerClient>;

/** `app_settings` key of what only the runners themselves see. Never part of the club snapshot: its routes send the snapshot on. */
export const HELD_KEY = 'club_records_held';

export interface RecordsInput {
  athletes: ClubRecordAthlete[];
  runsByAthlete: Map<string, RunActivityRow[]>;
  overridesByAthlete: Map<string, PrOverride[]>;
  exclusionsByAthlete?: Map<string, PrExclusions>;
}

/** One runner's results at one distance, in the order recordBests would show them: a stated time first, then the fastest run. */
export function recordCandidates(athleteId: string, runs: RunActivityRow[], bucketKey: string, opts: { excluded?: PrExclusions; overrides?: PrOverride[]; official?: Map<string, { bucket: string; seconds: number }> }): Candidate[] {
  const bucket = PR_BUCKETS.find((b) => b.key === bucketKey);
  if (!bucket) return [];
  const stated = (opts.overrides ?? []).filter(isBelievableOverride).find((o) => o.bucketKey === bucketKey);
  if (stated && (stated.hidden || stated.seconds == null)) return [];
  const list = measuredRuns(filterQualifyingRuns(runs)).flatMap((r) => {
    if (!r.id || isExcluded(opts.excluded, r.id, bucketKey)) return [];
    const effort = bucketEffort(r, bucket);
    if (!effort) return [];
    const official = opts.official?.get(r.id);
    return [{
      resultKey: runKey(r.id), seconds: effort.seconds, activityId: r.id, startAt: r.start_time, distanceM: r.distance, durationSec: r.duration,
      fromSegment: effort.fromSegment, officialSeconds: official?.bucket === bucketKey ? official.seconds : null,
    } satisfies Candidate];
  }).sort((a, b) => a.seconds - b.seconds || startMs(a.startAt) - startMs(b.startAt) || (a.activityId < b.activityId ? -1 : 1));
  if (!stated) return list;
  return [{ resultKey: statedKey(athleteId, stated.seconds!, stated.achievedOn), seconds: stated.seconds!, activityId: null, startAt: null, distanceM: null, durationSec: null, fromSegment: false }, ...list];
}

export interface RecordsUnderApproval {
  buckets: ClubRecordBucket[];
  /** bucket → athlete id → the runs that may be in no history others see. */
  off: Map<string, Map<string, Set<string>>>;
  asks: Ask[];
}

/**
 * Runs that are no candidate, so no admin is asked: their runner stated a slower time, or hid the distance. They would still stand in
 * the histories. Without an approval, one that would be in a top 10 is in none that others see.
 */
export function neverAsked(key: string, input: Pick<RecordsInput, 'runsByAthlete' | 'overridesByAthlete' | 'exclusionsByAthlete'>, runners: Runner[], split: Split, o: { decisions: Decision[]; official?: Map<string, { bucket: string; seconds: number }> }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of runners) {
    if (!(input.overridesByAthlete.get(r.id) ?? []).filter(isBelievableOverride).some((x) => x.bucketKey === key)) continue;
    const best = split.public.get(r.id);
    if (best ? best.activityId : r.candidates.length) continue; // their runs were asked about one by one
    const mine = o.decisions.filter((d) => d.bucket === key && d.athleteId === r.id);
    const shown = runners.flatMap((x) => { const c = x.id !== r.id && x.visible ? split.public.get(x.id) : undefined; return c ? [{ sex: x.sex, seconds: slowest(c) }] : []; });
    const runs = recordCandidates(r.id, input.runsByAthlete.get(r.id) ?? [], key, { excluded: input.exclusionsByAthlete?.get(r.id), official: o.official }).filter((c) => {
      if ((best && fastest(c) >= best.seconds) || stillApproved(c, matchDecision(c, mine))) return false;
      const places = placesOf(fastest(c), r.sex, shown);
      return places.all <= TOP || (places.sex != null && places.sex <= TOP);
    });
    if (runs.length) out.set(r.id, runs.map((c) => c.activityId!));
  }
  return out;
}

/** `base`: the same table without the rule. Everybody whose first result is public keeps the very same row. */
export function applyToRecords(base: ClubRecordBucket[], input: RecordsInput, o: { decisions: Decision[]; hidden: Set<string>; official?: Map<string, { bucket: string; seconds: number }> }): RecordsUnderApproval {
  const out: RecordsUnderApproval = { buckets: [], off: new Map(), asks: [] };
  for (const bucket of base) {
    const candidates = new Map(input.athletes.map((a) => [a.id, recordCandidates(a.id, input.runsByAthlete.get(a.id) ?? [], bucket.key, {
      excluded: input.exclusionsByAthlete?.get(a.id), overrides: input.overridesByAthlete.get(a.id), official: o.official,
    })]));
    const runners: Runner[] = input.athletes.map((a) => ({ id: a.id, sex: sexOf(a.gender), visible: !o.hidden.has(a.id), candidates: candidates.get(a.id)! }));
    const split: Split = splitPublic(runners, o.decisions.filter((d) => d.bucket === bucket.key));
    const was = new Map(bucket.entries.map((e) => [e.athleteId, e]));
    const entries: ClubRecordEntry[] = [];
    for (const a of input.athletes) {
      const c = split.public.get(a.id);
      if (!c) continue;
      const first = was.get(a.id);
      if (first && c === candidates.get(a.id)![0]) { entries.push(first); continue; }
      const run = (input.runsByAthlete.get(a.id) ?? []).find((r) => r.id === c.activityId);
      entries.push({
        athleteId: a.id, name: a.name, groupId: a.groupId ?? null, gender: a.gender ?? null, seconds: c.seconds, date: c.startAt,
        activityId: c.activityId, activityName: run?.activity_name ?? null, fromSegment: c.fromSegment, source: 'auto', note: null,
      });
    }
    entries.sort((a, b) => a.seconds - b.seconds || (a.date || '').localeCompare(b.date || ''));
    out.buckets.push({ ...bucket, entries });
    const off = new Map([...split.off].map(([id, list]) => [id, new Set(list.flatMap((c) => (c.activityId ? [c.activityId] : [])))]));
    for (const [id, runs] of neverAsked(bucket.key, input, runners, split, o)) off.set(id, new Set([...(off.get(id) ?? []), ...runs]));
    out.off.set(bucket.key, off);
    for (const h of toAsk(split)) out.asks.push({ table: 'records', bucket: bucket.key, athleteId: h.runnerId, candidate: h.candidate, decision: h.decision });
  }
  return out;
}

/** What stood in the table when the switch went on, as decisions. Whatever has a row already keeps it. */
export function baselineOf(buckets: ClubRecordBucket[], input: RecordsInput, decisions: Decision[], at: string, official?: Map<string, { bucket: string; seconds: number }>): { asks: Array<Omit<Ask, 'decision'>>; decisions: Decision[] } {
  const asks: Array<Omit<Ask, 'decision'>> = [];
  for (const b of buckets) for (const e of b.entries) {
    const run = e.activityId ? (input.runsByAthlete.get(e.athleteId) ?? []).find((r) => r.id === e.activityId) : null;
    if (e.activityId && !run) continue; // the run is gone since
    const time = e.activityId ? official?.get(e.activityId) : undefined;
    const candidate: Candidate = {
      resultKey: e.activityId ? runKey(e.activityId) : statedKey(e.athleteId, e.seconds, e.date), seconds: e.seconds, activityId: e.activityId,
      startAt: run?.start_time ?? null, distanceM: run?.distance ?? null, durationSec: run?.duration ?? null, fromSegment: e.fromSegment,
      officialSeconds: time?.bucket === b.key ? time.seconds : null,
    };
    if (matchDecision(candidate, decisions.filter((d) => d.bucket === b.key && d.athleteId === e.athleteId))) continue;
    asks.push({ table: 'records', bucket: b.key, athleteId: e.athleteId, candidate });
  }
  return {
    asks,
    decisions: asks.map((a) => ({
      id: `baseline:${a.bucket}:${a.candidate.resultKey}`, version: 1, table: a.table, bucket: a.bucket, athleteId: a.athleteId, runnerName: null,
      resultKey: a.candidate.resultKey, activityId: a.candidate.activityId, startAt: a.candidate.startAt, distanceM: a.candidate.distanceM,
      durationSec: a.candidate.durationSec, seconds: Math.round(fastest(a.candidate)), fromSegment: a.candidate.fromSegment,
      status: 'approved', origin: 'baseline', waitingSince: at, decidedAt: at, decidedBy: null,
    })),
  };
}

/** After the table was stored: ask about what is held, let go of what waits for nothing. Returns the rows that wait since now. */
export async function settleAsks(db: Db, asks: Ask[], decisions: Decision[]): Promise<Decision[]> {
  const secret = await privateRuns(db, asks.flatMap((a) => (a.candidate.activityId ? [a.candidate.activityId] : [])));
  const open = asks.filter((a) => !a.candidate.activityId || !secret.has(a.candidate.activityId));
  const fresh = await writeAsks(db, open);
  // Loaded here: the club table is read by routes that send nothing.
  if (fresh.length) await (await import('./notify')).tellAdmins(db, fresh);
  const kept = new Set(open.flatMap((a) => (a.decision ? [a.decision.id] : [])));
  await withdraw(db, decisions.filter((d) => d.status === 'waiting' && !kept.has(d.id)));
  return fresh;
}

// ── the runner's own screens ────────────────────────────────────────────────

export type OwnState = { state: 'waiting' | 'not_in_table' | 'private'; publicSeconds: number | null } | null;

/**
 * What the runner (and an admin) is told about their own best at one distance. `entries`: that distance in the stored club table;
 * `hidden`: ids that are in nobody's place. Computed on the spot, so a run from a minute ago already says that it waits.
 */
export function ownState(best: { seconds: number | null; date: string | null; activityId: string | null; distanceM?: number | null; durationSec?: number | null }, o: {
  athleteId: string; sex: 'm' | 'f' | null; decisions: Decision[]; entries: Array<{ athleteId: string; seconds: number; gender?: 'male' | 'female' | null }>;
  hidden: Set<string>; privateRun?: boolean;
}): OwnState {
  if (best.seconds == null || o.hidden.has(o.athleteId)) return null;
  const c: Candidate = {
    resultKey: best.activityId ? runKey(best.activityId) : statedKey(o.athleteId, best.seconds, best.date), seconds: best.seconds, activityId: best.activityId,
    startAt: best.activityId ? best.date : null, distanceM: best.distanceM ?? null, durationSec: best.durationSec ?? null, fromSegment: false,
  };
  const publicSeconds = o.entries.find((e) => e.athleteId === o.athleteId)?.seconds ?? null;
  const d = matchDecision(c, o.decisions);
  if (d?.status === 'rejected') return { state: 'not_in_table', publicSeconds };
  if (stillApproved(c, d) || publicSeconds === c.seconds) return null;
  const places = placesOf(c.seconds, o.sex, o.entries.filter((e) => e.athleteId !== o.athleteId && !o.hidden.has(e.athleteId)).map((e) => ({ seconds: e.seconds, sex: sexOf(e.gender) })));
  if (places.all > TOP && (places.sex == null || places.sex > TOP)) return null;
  return { state: o.privateRun ? 'private' : 'waiting', publicSeconds };
}

export interface HeldBreaks { computedAt: string; breaks: Record<string, Record<string, ClubSnapshotBreak[]>> }

/** Bucket → the runner's OWN record history with what is held, for their own screens only. A distance with nothing held is absent. Throws when not read. */
export async function readOwnBreaks(db: Db, athleteId: string): Promise<Record<string, ClubSnapshotBreak[]>> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', HELD_KEY).maybeSingle();
  if (error) throw error;
  if (!data?.value) return {};
  const held = JSON.parse(data.value) as HeldBreaks;
  return Object.fromEntries(Object.entries(held.breaks ?? {}).flatMap(([k, by]) => (by[athleteId] ? [[k, by[athleteId]]] : [])));
}

/** The stored table without these results, at once: the old table is what readers get when a computation fails. */
export function withoutResults(snapshot: ClubRecordsSnapshot, gone: Array<Pick<Decision, 'bucket' | 'athleteId' | 'activityId' | 'seconds'>>): ClubRecordsSnapshot {
  const hit = (bucket: string, athleteId: string, activityId: string | null, seconds: number) => gone.some((g) => g.bucket === bucket && g.athleteId === athleteId
    && (g.activityId ? g.activityId === activityId : !activityId && g.seconds === seconds));
  return {
    ...snapshot,
    buckets: snapshot.buckets.map((b) => ({ ...b, entries: b.entries.filter((e) => !hit(b.key, e.athleteId, e.activityId, e.seconds)) })),
    ...(snapshot.breaks ? {
      breaks: Object.fromEntries(Object.entries(snapshot.breaks).map(([k, by]) => [k, Object.fromEntries(Object.entries(by).map(([id, list]) => [id, list.filter((x) => !hit(k, id, x.activityId, x.seconds))]))])),
    } : {}),
  };
}
