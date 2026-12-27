import { areTwins } from '@/lib/academy/twins';

/**
 * "A result that would enter a top 10 of the club waits for an admin" (backlog 135, design/patrick/RESULT-APPROVAL-27-12.md
 * on ops-plan). The pure half: which results are public, which are held, and which decision belongs to which run. Nothing here
 * reads a database.
 *
 * THE PROMISE: no result stands at place TOP or better in any of its lists without an approval.
 * place = 1 + the faster PUBLIC results of that list. A held result is in nobody's place, and the runner's next result is asked
 * the same question.
 */

/** Places that need an approval. */
export const TOP = 10;
/** An approved run that comes back this much faster (a new sync, a corrected distance) is still the approved one. */
export const FASTER_SLACK_SEC = 3;

export type ApprovalTable = 'records' | 'champions' | 'test2000';
export type ApprovalStatus = 'waiting' | 'approved' | 'rejected' | 'withdrawn';

/** One row of `result_approvals`, in app shape. */
export interface Decision {
  id: string;
  version: number;
  table: ApprovalTable;
  bucket: string;
  /** Null: a club runner who is not in the app (champions), named by `runnerName`. */
  athleteId: string | null;
  runnerName: string | null;
  resultKey: string;
  activityId: string | null;
  startAt: string | null;
  distanceM: number | null;
  durationSec: number | null;
  seconds: number;
  fromSegment: boolean;
  status: ApprovalStatus;
  origin: 'new' | 'baseline';
  waitingSince: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

/** One result that could stand in a list. */
export interface Candidate {
  resultKey: string;
  /** The seconds the list shows. */
  seconds: number;
  /** The run behind it; null for a stated time and for a result with no run. */
  activityId: string | null;
  startAt: string | null;
  distanceM: number | null;
  durationSec: number | null;
  fromSegment: boolean;
  /** An official time some viewers see instead (race_results_v2). The rule holds whichever of the two is shown. */
  officialSeconds?: number | null;
}

export interface Runner {
  id: string;
  sex: 'm' | 'f' | null;
  /** False: opted out of the boards or hides pace. They are in nobody's place, and nobody is asked about them. */
  visible: boolean;
  /** In the order they would be shown: the first one that may be public is. */
  candidates: Candidate[];
}

export type HeldWhy = 'waiting' | 'rejected';
export interface Held { runnerId: string; candidate: Candidate; why: HeldWhy; decision: Decision | null; visible: boolean }
export interface Split {
  /** runner id → the result everybody sees. Absent: none of theirs may be shown. */
  public: Map<string, Candidate>;
  held: Held[];
  /** runner id → every result of theirs that may not be shown anywhere to others: held ones, their copies, and old ones turned down. */
  off: Map<string, Candidate[]>;
}

export const runKey = (activityId: string) => `run:${activityId}`;
export const statedKey = (athleteId: string, seconds: number, date: string | null) => `stated:${athleteId}:${seconds}:${date ? date.slice(0, 10) : '-'}`;
export const raceKey = (id: string) => `race:${id}`;
export const testKey = (id: string) => `test:${id}`;

type RunShape = Pick<Candidate, 'activityId' | 'startAt' | 'distanceM' | 'durationSec'>;

/** The same run under two ids: the watch's own and its Strava copy, or a run that was synced again. */
export function sameRun(a: RunShape, b: RunShape): boolean {
  if (a.activityId && a.activityId === b.activityId) return true;
  if (!a.startAt || !b.startAt) return false;
  return areTwins(
    { id: 'a', start_time: a.startAt, distance: a.distanceM, duration: a.durationSec },
    { id: 'b', start_time: b.startAt, distance: b.distanceM, duration: b.durationSec },
  );
}

const decidedMs = (d: Decision) => Date.parse(d.decidedAt ?? d.waitingSince) || 0;

/** The decision about this result: its own key or run first, then a copy's; the latest one when there are several. */
export function matchDecision(c: Candidate, decisions: readonly Decision[]): Decision | null {
  const latest = (list: Decision[]) => list.sort((a, b) => decidedMs(b) - decidedMs(a) || a.id.localeCompare(b.id))[0] ?? null;
  const own = decisions.filter((d) => d.resultKey === c.resultKey || (!!c.activityId && d.activityId === c.activityId));
  const copies = c.activityId ? decisions.filter((d) => !own.includes(d) && !!d.activityId && sameRun(c, d)) : [];
  // A run turned down does not come back through its copy, whichever of the two was asked about.
  const refused = latest(copies.filter((d) => d.status === 'rejected'));
  const mine = latest(own);
  if (refused && (!mine || mine.status === 'waiting' || mine.status === 'withdrawn' || decidedMs(refused) > decidedMs(mine))) return refused;
  // Withdrawn = nobody is asked about it now; a decision about its copy says more.
  return (mine?.status === 'withdrawn' ? latest(copies) : null) ?? mine ?? latest(copies);
}

/** Is it approved at the time it now shows? */
export function stillApproved(c: Candidate, d: Decision | null): boolean {
  return d?.status === 'approved' && fastest(c) >= d.seconds - FASTER_SLACK_SEC;
}

/** The faster of the two times it can show: what is decided about, and what is stored with the decision. */
export const fastest = (c: Candidate) => Math.min(c.seconds, c.officialSeconds ?? c.seconds);
export const slowest = (c: Candidate) => Math.max(c.seconds, c.officialSeconds ?? c.seconds);

/**
 * One table and distance: who is public and what is held. `decisions` are those of this table and distance.
 * Whoever is fastest is asked first, so every public result faster than the one being asked about is already known.
 */
export function splitPublic(runners: readonly Runner[], decisions: readonly Decision[]): Split {
  const byRunner = new Map<string, Decision[]>();
  for (const d of decisions) {
    const id = d.athleteId ?? d.runnerName;
    if (id) byRunner.set(id, [...(byRunner.get(id) ?? []), d]);
  }
  const out: Split = { public: new Map(), held: [], off: new Map() };
  const putOff = (id: string, c: Candidate) => { out.off.set(id, [...(out.off.get(id) ?? []), c]); };
  const shown: Array<{ sex: 'm' | 'f' | null; slowest: number }> = [];
  const queue = runners.map((runner) => ({ runner, at: 0, off: [] as Candidate[] })).filter((q) => q.runner.candidates.length > 0);

  while (queue.length) {
    let i = 0;
    for (let k = 1; k < queue.length; k += 1) {
      if (fastest(queue[k].runner.candidates[queue[k].at]) < fastest(queue[i].runner.candidates[queue[i].at])) i = k;
    }
    const q = queue[i];
    const { runner } = q;
    const c = runner.candidates[q.at];
    const mine = byRunner.get(runner.id) ?? [];
    const d = matchDecision(c, mine);
    let verdict: 'public' | 'skip' | HeldWhy;
    if (q.off.some((o) => sameRun(o, c))) verdict = 'skip'; // the copy of a run that is already held
    else if (d?.status === 'rejected') verdict = 'rejected';
    else if (stillApproved(c, d)) verdict = 'public';
    else if (d?.status === 'approved' && c.activityId && d.activityId !== c.activityId && runner.candidates.some((o) => o.activityId === d.activityId)) verdict = 'skip'; // a faster copy of an approved run: the approved time stands
    else {
      const t = fastest(c);
      const ahead = shown.filter((s) => s.slowest < t);
      const sexAhead = runner.sex ? ahead.filter((s) => s.sex === runner.sex).length : TOP;
      verdict = ahead.length < TOP || sexAhead < TOP ? 'waiting' : 'public';
    }
    if (verdict === 'public') {
      out.public.set(runner.id, c);
      if (runner.visible) shown.push({ sex: runner.sex, slowest: slowest(c) });
      // A slower one that was turned down, or still waits, is in no history either.
      if (mine.length) for (const o of runner.candidates.slice(q.at + 1)) {
        const was = matchDecision(o, mine)?.status;
        if (was === 'rejected' || was === 'waiting' || q.off.some((x) => sameRun(x, o))) putOff(runner.id, o);
      }
      queue.splice(i, 1);
      continue;
    }
    putOff(runner.id, c);
    if (verdict !== 'skip') {
      out.held.push({ runnerId: runner.id, candidate: c, why: verdict, decision: d, visible: runner.visible });
      q.off.push(c);
    }
    q.at += 1;
    if (q.at >= runner.candidates.length) queue.splice(i, 1);
  }
  return out;
}

/** Only a runner's fastest waiting result is asked about: approving it settles the slower ones. */
export function toAsk(split: Split): Held[] {
  const seen = new Set<string>();
  return split.held.filter((h) => {
    if (h.why !== 'waiting' || !h.visible || seen.has(h.runnerId)) return false;
    seen.add(h.runnerId);
    return true;
  });
}

/** A result row of a table without runs' history: champions, the 2000 m test. */
export interface PlainRow { resultKey: string; personId: string; sex: 'm' | 'f' | null; visible: boolean; seconds: number; activityId?: string | null; /** ISO day; orders a tie. */ date?: string | null; /** Lists it stands in besides everyone / women / men, such as the year. */ scopes?: string[] }

/**
 * The rows that may be shown, for a table whose lists are cut in several ways (this year and all time). A row held in one cut is
 * held in all of them, so the rule is asked again until nothing more is held.
 */
export function splitRows<T extends PlainRow>(rows: readonly T[], decisions: readonly Decision[]): { public: T[]; held: Array<{ row: T; why: HeldWhy; decision: Decision | null }>; ask: Array<{ row: T; decision: Decision | null }> } {
  const held = new Map<string, { row: T; why: HeldWhy; decision: Decision | null }>();
  const ask = new Map<string, { row: T; decision: Decision | null }>();
  const cuts = [null, ...new Set(rows.flatMap((r) => r.scopes ?? []))];
  for (let more = true; more;) {
    more = false;
    for (const cut of cuts) {
      const left = rows.filter((r) => !held.has(r.resultKey) && (cut === null || r.scopes?.includes(cut)));
      const people = new Map<string, T[]>();
      for (const r of left) people.set(r.personId, [...(people.get(r.personId) ?? []), r]);
      const split = splitPublic([...people].map(([id, list]) => ({
        id, sex: list[0].sex, visible: list[0].visible,
        candidates: list.sort((a, b) => a.seconds - b.seconds || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.resultKey.localeCompare(b.resultKey))
          .map((r) => ({ resultKey: r.resultKey, seconds: r.seconds, activityId: null, startAt: null, distanceM: null, durationSec: null, fromSegment: false })),
      })), decisions);
      const asked = new Set(toAsk(split).map((h) => h.candidate.resultKey));
      for (const h of split.held) {
        const row = left.find((r) => r.resultKey === h.candidate.resultKey)!;
        held.set(row.resultKey, { row, why: h.why, decision: h.decision });
        if (asked.has(row.resultKey)) ask.set(row.resultKey, { row, decision: h.decision });
        more = true;
      }
    }
  }
  return { public: rows.filter((r) => !held.has(r.resultKey)), held: [...held.values()], ask: [...ask.values()] };
}

/** "Would be 4th": the place among the public results of everybody and of the runner's own sex. */
export function placesOf(seconds: number, sex: 'm' | 'f' | null, shown: ReadonlyArray<{ seconds: number; sex: 'm' | 'f' | null }>): { all: number; sex: number | null } {
  const ahead = shown.filter((s) => s.seconds < seconds);
  return { all: ahead.length + 1, sex: sex ? ahead.filter((s) => s.sex === sex).length + 1 : null };
}

export const sexOf = (gender: string | null | undefined): 'm' | 'f' | null => (gender === 'male' ? 'm' : gender === 'female' ? 'f' : null);
