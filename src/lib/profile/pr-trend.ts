import { PR_BUCKETS, bucketEffort, filterQualifyingRuns, measuredRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { isExcluded, type PrExclusions } from '@/lib/prs/exclusions-store';
import { activityLocalDateStr } from '@/lib/utils';

// ── Profile v5, שיאים "מגמה": best-to-date per month ──────────────────────────
//
// HANDOFF §3.2.3 / §5: a line of the best-to-date per month, January → this month. Each
// point is the athlete's all-time best in the bucket up to the end of that month (so it can
// only fall), from the same `bucketEffort` the record is the minimum of, over the same runs:
// measured (outdoor) runs, the athlete's exclusions applied — record-history.ts's rules. A
// hand-entered time has no run behind it and is not a point.

export interface PrTrendPoint { month: string; bestSec: number | null }
export interface PrTrendBucket {
  key: string;
  meters: number;
  series: PrTrendPoint[];
  currentSec: number | null;
  /** Best at 31.12 last year (or, with none, the first best of this year) − current. */
  improvedThisYearSec: number | null;
}

/** "2026-01" … `thisMonth` ("2026-12"), inclusive. */
export function monthsOfYearTo(thisMonth: string): string[] {
  const [y, m] = thisMonth.split('-').map(Number);
  return Array.from({ length: m }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
}

export function prTrend(runs: RunActivityRow[], opts: { today: string; excluded?: PrExclusions }): { year: number; buckets: PrTrendBucket[] } {
  const thisMonth = opts.today.slice(0, 7);
  const year = Number(opts.today.slice(0, 4));
  const months = monthsOfYearTo(thisMonth);
  const ordered = measuredRuns(filterQualifyingRuns(runs))
    .map((r) => ({ r, day: activityLocalDateStr(r.start_time) }))
    .filter((x) => x.day <= opts.today)
    .sort((a, b) => a.day.localeCompare(b.day));

  const buckets = PR_BUCKETS.map((b): PrTrendBucket => {
    let best: number | null = null;
    let beforeYear: number | null = null;
    let firstThisYear: number | null = null;
    const bestAtMonthEnd = new Map<string, number | null>();
    let i = 0;
    for (const month of months) {
      for (; i < ordered.length && ordered[i].day.slice(0, 7) <= month; i++) {
        const { r, day } = ordered[i];
        if (isExcluded(opts.excluded, r.id, b.key)) continue;
        const e = bucketEffort(r, b);
        if (!e) continue;
        if (day.slice(0, 4) < String(year)) {
          if (beforeYear == null || e.seconds < beforeYear) beforeYear = e.seconds;
        } else if (firstThisYear == null) {
          firstThisYear = e.seconds;
        }
        if (best == null || e.seconds < best) best = e.seconds;
      }
      bestAtMonthEnd.set(month, best);
    }
    const baseline = beforeYear ?? firstThisYear;
    return {
      key: b.key,
      meters: b.meters,
      series: months.map((month) => ({ month, bestSec: bestAtMonthEnd.get(month) ?? null })),
      currentSec: best,
      improvedThisYearSec: best != null && baseline != null ? Math.max(0, baseline - best) : null,
    };
  });
  return { year, buckets };
}
