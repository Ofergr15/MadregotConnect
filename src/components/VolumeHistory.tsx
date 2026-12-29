'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { useApi } from '@/lib/api';
import { useWeekPlan, weekPlanUrl } from '@/lib/week-choice-client';
import { PartialNote, SkeletonCard, SegmentedControl } from '@/components/ui';

type Granularity = 'week' | 'month' | 'year';

interface Week {
  weekStart: string;
  km: number;
  runs: number;
  durationSec: number;
  /**
   * That week's OWN target band, from the plan published for it. Absent on a
   * week with no parsed plan, and absent entirely at month/year granularity —
   * a month has no target of its own.
   */
  target?: { min: number; max: number };
}
interface Data {
  series: Week[];
  weeksReturned: number;
  peakKm: number;
  avgKm: number;
  /** Sent with Sunday to Saturday weeks only. */
  weekStartsOn?: 'sunday';
}

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

// Training-volume history — the athlete's km over the last N periods, bucketed
// server-side from their activities by week/month/year (NOT from
// weekly_km_snapshots, whose two week anchors drew this chart overlapping columns
// and rest weeks that never happened — see lib/athletes/weekly-volume.ts).
// Zero periods are real columns, so a rest week is visible. A hand-rolled SVG bar chart
// matching the app's chart style. Hidden until there's at least one period with
// a run, so it never shows an empty shell. Athlete-scoped via the same auth as
// /prs and /summary.
export function VolumeHistory({ athleteId }: { athleteId: string }) {
  const t = useTranslations('volumeHistory');
  const tl = useTranslations('loadError');
  const [granularity, setGranularity] = useState<Granularity>('week');
  const periods = granularity === 'week' ? 12 : granularity === 'month' ? 12 : 6;
  const query = granularity === 'week'
    ? `weeks=${periods}`
    : `granularity=${granularity}&periods=${periods}`;
  const { data, error, mutate } = useApi<Data>(
    weekPlanUrl(athleteId ? `/api/athletes/volume-history?athleteId=${encodeURIComponent(athleteId)}&${query}` : null, useWeekPlan()),
    // Months are not weeks: the last tab's bars never stand under the new tab's name.
    { keepPreviousData: false },
  );

  const series = data?.series || [];
  const ran = series.filter((w) => w.runs > 0);

  // This-period vs prior-period trend (last two entries in chronological order).
  const last = series[series.length - 1];
  const prev = series[series.length - 2];
  const delta = prev ? Math.round((last.km - prev.km) * 10) / 10 : 0;
  const TrendIcon = delta > 0.05 ? TrendingUp : delta < -0.05 ? TrendingDown : Minus;
  const trendColor = delta > 0.05 ? 'text-accent-900' : delta < -0.05 ? 'text-band-3-ink' : 'text-ink-400';

  // Chart geometry (viewBox; scales to container width).
  const W = 1000, H = 240;
  const pad = { top: 20, right: 16, bottom: 40, left: 40 };
  const chartW = W - pad.left - pad.right;
  const chartH = H - pad.top - pad.bottom;
  // The ceilings count towards the scale too: a week whose target sat above
  // anything the athlete ran would otherwise have its band clipped off the top
  // of the chart, i.e. hidden in exactly the weeks that fell short.
  const maxKm = Math.max(data?.peakKm || 0, ...series.map((w) => Math.max(w.km, w.target?.max || 0)), 1);
  const hasTargets = series.some((w) => w.target);
  const n = series.length;
  const slot = n ? chartW / n : chartW;
  const barW = Math.min(slot * 0.6, 46);
  const toY = (km: number) => pad.top + chartH - (km / maxKm) * chartH;

  // Y gridlines at 0 / half / peak.
  const gridVals = [0, Math.round(maxKm / 2), Math.round(maxKm)];
  const fmtPeriod = (key: string) => {
    if (granularity === 'year') return key;
    if (granularity === 'month') {
      const [, m] = key.split('-').map(Number);
      return t(`months.${MONTH_KEYS[m - 1]}`);
    }
    const d = new Date(key + 'T12:00:00Z');
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
  };
  // Label density: every period if ≤8, else every other.
  const labelEvery = n <= 8 ? 1 : 2;
  // A value on EVERY bar goes unread and turns twelve periods into a wall of
  // digits. Label the two that carry the story instead — the peak and the period
  // we're in — and let the peak/average line above and the axis carry the rest.
  const peakIdx = series.reduce((best, w, i) => (w.km > series[best].km ? i : best), 0);

  return (
    <div className="rounded-card bg-card/80 border border-page/50 p-5" dir="rtl">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-brand-600" />
          <h2 className="text-sm font-semibold text-ink-700 uppercase tracking-wider">{t(`title.${granularity}`)}</h2>
        </div>
        {series.length > 0 && (
          <span className={`inline-flex items-center gap-1 text-xs font-semibold ${trendColor}`}>
            <TrendIcon className="h-3.5 w-3.5" />
            {t('delta', { delta: `${delta > 0 ? '+' : ''}${delta}` })}
          </span>
        )}
      </div>

      <SegmentedControl
        value={granularity}
        onChange={setGranularity}
        options={[
          { value: 'week', label: t('tabs.week') },
          { value: 'month', label: t('tabs.month') },
          { value: 'year', label: t('tabs.year') },
        ]}
        className="mb-3"
      />

      {error && !data ? (
        <PartialNote onRetry={() => { void mutate(); }} text={tl('title')} />
      ) : !data ? (
        <SkeletonCard className="h-40" />
      ) : ran.length === 0 ? (
        <p className="text-sm text-ink-400 text-center py-8">{t('empty')}</p>
      ) : (
        <>
      <div className="flex items-baseline gap-4 mb-3">
        <span className="text-xs text-ink-400">{t.rich('peak', { km: String(data.peakKm), b: (chunks) => <b className="text-ink-700 tabular-nums">{chunks}</b> })}</span>
        <span className="text-xs text-ink-400">{t.rich('average', { km: String(data.avgKm), b: (chunks) => <b className="text-ink-700 tabular-nums">{chunks}</b> })}</span>
      </div>

      <div dir="ltr">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height: '220px' }}>
        {/* Solid hairlines. Dashing a gridline reads as "threshold" or "projected"
            when it is only a grid, and at 0.5px the dashes are mostly noise. */}
        {gridVals.map((v, i) => {
          const y = toY(v);
          return (
            <g key={i}>
              <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} stroke="#DFDFDF" strokeWidth="0.5" />
              <text x={pad.left - 6} y={y + 4} textAnchor="end" className="fill-ink-400" fontSize="11">{v}</text>
            </g>
          );
        })}
        {/* THE TARGET BAND, per week, behind the bars. One rect per slot rather
            than one across the chart: every week has its own plan, so a single
            band would judge a 78 km week against today's numbers when the plan
            it actually had asked for 70–85. Full slot width, so consecutive
            weeks with the same target merge into one ribbon and a week whose
            target changed reads as a step. The floor gets a line of its own —
            "did the bar reach the green" is the whole question. */}
        {series.map((w, i) =>
          w.target ? (
            <g key={`t-${w.weekStart}`}>
              <rect
                x={pad.left + slot * i}
                y={toY(w.target.max)}
                width={slot}
                height={Math.max(toY(w.target.min) - toY(w.target.max), 1)}
                fill="#22c55e"
                fillOpacity={0.18}
              />
              <line
                x1={pad.left + slot * i}
                x2={pad.left + slot * (i + 1)}
                y1={toY(w.target.min)}
                y2={toY(w.target.min)}
                stroke="#14532d"
                strokeOpacity={0.45}
                strokeWidth="1"
              />
            </g>
          ) : null,
        )}
        {series.map((w, i) => {
          const cx = pad.left + slot * i + slot / 2;
          const y = toY(w.km);
          const h = pad.top + chartH - y;
          const isLast = i === n - 1;
          // A rest period is a NOUGHT, not a gap. Skipping the rect entirely made a
          // zero week look like a week we have no data for, which is a different and
          // much worse claim — so every period draws, with a 2px floor so the zero
          // still reads as a mark sitting on the baseline.
          const isZero = w.km <= 0;
          return (
            <g key={w.weekStart}>
              <rect
                x={cx - barW / 2} y={isZero ? pad.top + chartH - 2 : y} width={barW}
                height={isZero ? 2 : Math.max(h, 2)} rx="3"
                // The emphasised bar is the DARKEST one. It used to be #159AFF, which
                // is lighter than the bars it was meant to stand out from (2.88:1 on
                // this card, under the 3:1 mark floor) and is also band-2's identity
                // colour, so the current period read as a דבוקה marker. Now: brand at
                // /55 for the series (3.04:1) and full brand for the current period
                // (7.28:1). The bold axis label below carries the same emphasis, so
                // it is never colour-alone.
                fill={isLast ? '#1525FF' : 'rgba(21, 37, 255, 0.55)'}
              />
              {(isLast || i === peakIdx) && w.km > 0 && (
                <text x={cx} y={y - 5} textAnchor="middle" className="fill-ink-500" fontSize="10" fontWeight="700">
                  {w.km}
                </text>
              )}
              {/* `|| isLast` because with 12 periods labelEvery is 2 and the last
                  index is odd, so the current period — the one the emphasis is
                  about — was the one label that never rendered. */}
              {(i % labelEvery === 0 || isLast) && (
                <text
                  x={cx} y={H - 22} textAnchor="middle" fontSize="10"
                  className={isLast ? 'fill-ink-700' : 'fill-ink-400'}
                  fontWeight={isLast ? 700 : undefined}
                >
                  {fmtPeriod(w.weekStart)}
                </text>
              )}
            </g>
          );
        })}
        <line x1={pad.left} x2={W - pad.right} y1={pad.top + chartH} y2={pad.top + chartH} stroke="#BBBBBB" strokeWidth="1" />
      </svg>
      </div>

      <p className="mt-2 text-2xs text-ink-400">
        {t(granularity === 'week' && data.weekStartsOn === 'sunday' ? 'footer.weekSun' : `footer.${granularity}`, { count: String(data.weeksReturned) })}
      </p>
      {/* Only when something is actually painted green — on a stretch of weeks
          with no parsed plan the sentence would point at nothing. */}
      {hasTargets && (
        <p className="mt-1 flex items-center gap-1.5 text-2xs text-ink-400">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-tile bg-accent-500/25 ring-1 ring-accent-900/25" />
          <span>{t('targetLegend')}</span>
        </p>
      )}
        </>
      )}
    </div>
  );
}
