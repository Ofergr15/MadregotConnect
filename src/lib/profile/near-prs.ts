import { PR_BUCKETS, bucketEffort, filterQualifyingRuns, measuredRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { isExcluded, type PrExclusions } from '@/lib/prs/exclusions-store';
import { activityLocalDateStr, addDaysToDateStr } from '@/lib/utils';

// ── Profile v5, שיאים "מאמצים טובים": the near-PRs ────────────────────────────
//
// HANDOFF §3.2.4 / §10.3 (owner default): the last 30 days, efforts within 60 s of the PR,
// at most 3, ranked by closeness (then newest). An effort is a run's `bucketEffort` — its
// fastest continuous stretch of the distance, or the whole run in the window — the same
// arithmetic as the record, over the same runs (measured, exclusions applied). The PR is
// the one the tile shows (`records`, i.e. recordBests: a believable hand-entered time
// counts). One row per run, its closest bucket, so the three rows are three runs. The run
// that holds the record is not a row: it is the record.

export const NEAR_PR_WINDOW_DAYS = 30;
export const NEAR_PR_WITHIN_SEC = 60;
export const NEAR_PR_LIMIT = 3;

export interface NearPrEffort {
  bucket: string;
  meters: number;
  seconds: number;
  prSeconds: number;
  gapSec: number;
  activityId: string | null;
  activityName: string | null;
  date: string;
  sourceMeters: number;
  fromSegment: boolean;
}

export function nearPrs(
  runs: RunActivityRow[],
  opts: { today: string; records: Array<{ key: string; seconds: number | null; activityId: string | null }>; excluded?: PrExclusions },
): NearPrEffort[] {
  const since = addDaysToDateStr(opts.today, -NEAR_PR_WINDOW_DAYS);
  const recent = measuredRuns(filterQualifyingRuns(runs)).filter((r) => {
    const d = activityLocalDateStr(r.start_time);
    return d > since && d <= opts.today;
  });
  const out: NearPrEffort[] = [];
  for (const r of recent) {
    let best: NearPrEffort | null = null;
    for (const b of PR_BUCKETS) {
      const rec = opts.records.find((x) => x.key === b.key);
      if (!rec?.seconds) continue;
      if (r.id && rec.activityId === r.id) continue;
      if (isExcluded(opts.excluded, r.id, b.key)) continue;
      const e = bucketEffort(r, b);
      if (!e) continue;
      const gap = e.seconds - rec.seconds;
      if (gap < 0 || gap > NEAR_PR_WITHIN_SEC) continue;
      if (!best || gap < best.gapSec) {
        best = {
          bucket: b.key, meters: b.meters, seconds: e.seconds, prSeconds: rec.seconds, gapSec: gap,
          activityId: r.id ?? null, activityName: r.activity_name ?? null, date: activityLocalDateStr(r.start_time),
          sourceMeters: r.distance, fromSegment: e.fromSegment,
        };
      }
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => a.gapSec - b.gapSec || b.date.localeCompare(a.date)).slice(0, NEAR_PR_LIMIT);
}
