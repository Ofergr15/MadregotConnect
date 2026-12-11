import { computeDistanceBests, filterQualifyingRuns, type RunActivityRow } from './pr-buckets';
import { applyPrOverrides, type MergedPr, type PrOverride } from './overrides';
import type { PrExclusions } from './exclusions-store';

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
 * Not applied here, on purpose: who appears on the club table (opt-out, hidden pace,
 * test accounts — lib/records/board.ts, club-records-store.ts) and the podium's
 * plausibility gate on hand-entered times (lib/records/podium.ts). Those decide
 * whether a record is SHOWN on a shared board, never what the record IS.
 */
export function recordBests<T extends RunActivityRow>(
  runs: T[],
  opts: { excluded?: PrExclusions; overrides?: PrOverride[] } = {},
): MergedPr[] {
  return applyPrOverrides(
    computeDistanceBests(filterQualifyingRuns(runs), { excluded: opts.excluded }),
    opts.overrides ?? [],
  );
}
