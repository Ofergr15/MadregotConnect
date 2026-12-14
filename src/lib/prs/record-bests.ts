import { computeDistanceBests, filterQualifyingRuns, type RunActivityRow } from './pr-buckets';
import { applyPrOverrides, type MergedPr, type PrOverride } from './overrides';
import type { PrExclusions } from './exclusions-store';
import { PR_BUCKETS } from './pr-buckets';
import { handEnteredTimeProblem } from './plausible-time';

/**
 * ONE athlete's personal records, as every screen shows them: qualifying runs only,
 * the runs they took out of their records left out (migration 146), then any time
 * they stated by hand swapped in (athlete_pr_overrides).
 *
 * The one function behind every record a person can compare (d0112 item 7):
 *   • GET /api/athletes/prs          — the athlete's own profile (web + native)
 *   • GET /api/athletes/[id]/stats   — `prs` on a teammate's profile
 *   • computeClubRecords             — the club table (GET /api/club/records) and its podium
 *   • GET /api/activities/analysis   — the run screen's "record" chips
 *
 * They used to each spell out `applyPrOverrides(computeDistanceBests(…))` with their
 * own run list in their own order, and computeDistanceBests let the first row win a
 * tie — so two equal 5K times put one run on the profile and the other in the club
 * table. The tie rule now lives in computeDistanceBests (earlier run wins, any order),
 * and this wrapper is the only place the three steps are put together.
 *
 * A stated time that fails the one plausibility rule (lib/prs/plausible-time.ts: faster than
 * the world record, or slower than a walk — d0112 item 4) is IGNORED here, so the derived best
 * shows instead, on the profile and in the club table alike. Such a row can only exist from
 * before the entry form checked it, or from when the bounds were looser. A hidden bucket is not
 * a time and is always honoured. Synced runs keep pr-buckets' own rules.
 *
 * Not applied here, on purpose: who appears on the club table (opt-out, hidden pace,
 * test accounts — lib/records/board.ts, club-records-store.ts). That decides whether a
 * record is SHOWN on a shared board, never what the record IS.
 */
export function recordBests<T extends RunActivityRow>(
  runs: T[],
  opts: { excluded?: PrExclusions; overrides?: PrOverride[] } = {},
): MergedPr[] {
  return applyPrOverrides(
    computeDistanceBests(filterQualifyingRuns(runs), { excluded: opts.excluded }),
    (opts.overrides ?? []).filter(isBelievableOverride),
  );
}

/** Hidden: always kept. A stated time: kept only when the shared rule believes it. */
export function isBelievableOverride(o: PrOverride): boolean {
  if (o.hidden || o.seconds == null) return true;
  return handEnteredTimeProblem(PR_BUCKETS.find((b) => b.key === o.bucketKey)?.meters, o.seconds) == null;
}
