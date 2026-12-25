/**
 * "Is this a run?" — the one answer every server reader uses.
 *
 * There used to be six: PR_RUN_TYPES (pr-buckets), REPORT_RUN_TYPES (seven-day report), a
 * local RUN_TYPES in eight routes (each a slightly different list: some had
 * `road_running`, some `street_running`, some `virtual_run`), academy/load's isRunType
 * (the widest), activities/similar's `/run/i`, and kinds.ts' "anything that isn't
 * strength". The last one is how a ride or a swim would have reached the feed, the
 * boards and the km totals the day a sync let one in. Both syncs still filter to runs
 * (plus strength) on the way in, so today this is a guard, not a cleanup.
 *
 * The rule is an ALLOW-list, the union of every list above so no run changes answer:
 *   - a NULL / empty type is a legacy run (rows from before the column was filled);
 *   - a known run type (RUN_TYPES), or Garmin's ultra / obstacle / short-form subtypes;
 *   - any other Garmin `*_running` key, so a new running subtype is never dropped.
 * Everything else — strength_training, cycling, swimming, walking, hiking — is not a run.
 */

/** Every run `activity_type` we know of. For a DB-side `.in(...)`; prefer runsOnly() there. */
export const RUN_TYPES: readonly string[] = [
  'running',
  'road_running',
  'street_running',
  'trail_running',
  'track_running',
  'treadmill_running',
  'indoor_running',
  'virtual_run',
  'virtual_running',
  'ultra_run',
  'obstacle_run',
  'track_run',
  'trail_run',
];

const RUN_SET = new Set(RUN_TYPES);

export function isRunType(type: string | null | undefined): boolean {
  if (!type) return true;
  const t = type.toLowerCase();
  return RUN_SET.has(t) || /_running$/.test(t);
}

/** Row form, for `.filter(isRunRow)`. */
export function isRunRow(a: { activity_type?: string | null }): boolean {
  return isRunType(a.activity_type ?? null);
}

/** Runs whose distance the watch did not measure over ground (no GPS): never a distance record. */
export const UNMEASURED_RUN_TYPES: readonly string[] = ['treadmill_running', 'virtual_run', 'indoor_running'];

export function isUnmeasuredRunType(type: string | null | undefined): boolean {
  return !!type && UNMEASURED_RUN_TYPES.includes(type);
}

/**
 * The same rule as a PostgREST filter: `.or(RUNS_ONLY_OR)`. NULL is listed explicitly —
 * `in`/`like` never match NULL in SQL, and the legacy rows are runs.
 */
export const RUNS_ONLY_OR =
  `activity_type.is.null,activity_type.eq.,activity_type.in.(${RUN_TYPES.join(',')}),activity_type.like.*_running`;

/** Apply the runs-only filter to any PostgREST builder that supports `.or`. */
export function runsOnly<Q extends { or: (filters: string) => Q }>(q: Q): Q {
  return q.or(RUNS_ONLY_OR);
}
