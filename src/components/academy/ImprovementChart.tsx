'use client';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { TrendingUp } from 'lucide-react';
import { formatPace } from '@/components/activity/format';
import { useChartWidth } from '@/components/charts/useChartWidth';
import { cn } from '@/lib/utils';
import type { Direction, TrendPoint, TrendSeries } from '@/lib/academy/tests';

// ── The improvement graph ────────────────────────────────────────────────────
//
// Section 5, and Ofer's own reason for wanting it: "it would be very cool to have an
// improvement graph; that is something very hard to do by hand unless you have two or
// three trainees." The numbers already arrive — the club tests at intake and every few
// months. Nothing here is hard except that they live in a spreadsheet nobody plots.
//
// FASTER IS HIGHER on this chart, which is the opposite of the way the mockup sketched
// it (5:10 at the top, 4:45 at the bottom, labelled "lower = better"). The app's own pace
// chart already inverts — `charts.tsx` builds its planned band with "upper edge (fastest
// = smaller sec)" — and two pace charts in one app that read in opposite directions is a
// worse defect than either direction is. It is also the reading that cannot be
// misinterpreted at a glance: the line goes up as the athlete gets faster, so nobody has
// to consult an axis label to know whether seven months went well.
//
// Every verdict and delta comes from `lib/academy/tests.ts`, which is pure and tested.
// Nothing here decides whether a change counts as improvement — in particular the noise
// floor, below which a couple of seconds per km is wind and GPS rather than progress.

const PAD = { top: 14, right: 12, bottom: 22, left: 40 };
const HEIGHT = 168;

/** Green when faster, red when slower, neutral when it is inside the noise floor. */
const DIRECTION_TONE: Record<Direction, string> = {
  improved: 'text-accent-900',
  regressed: 'text-accent-red-ink',
  same: 'text-ink-500',
};

/**
 * A delta in seconds per km, as a person says it: "-6" / "+7" / "±0".
 *
 * LTR-isolated because it is a signed number inside Hebrew, and a bare minus sign at an
 * RTL boundary lands on the wrong end of the digits.
 */
function DeltaText({ sec }: { sec: number }) {
  const rounded = Math.round(sec);
  if (rounded === 0) return <bdi dir="ltr">±0</bdi>;
  return <bdi dir="ltr">{rounded < 0 ? '−' : '+'}{Math.abs(rounded)}</bdi>;
}

/** Keys into `improvementChart.months`, January first. */
export const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

/**
 * `2026-09-14` → `ספט׳ 26`, for an axis where only month and year fit. `months` is the
 * twelve localized short names, January first (`improvementChart.months`).
 *
 * NAMED and not `09.26`, which is what this was. The table three centimetres below prints
 * the same test as `15.09.26`, so the screen had two dot-separated dates in two different
 * orders — and read as day.month, the axis put a seven-month history inside one week. A
 * month name cannot be mistaken for a day.
 */
export function monthLabel(date: string, months: readonly string[]): string {
  const [year, month] = date.split('-');
  return `${months[Number(month) - 1] ?? month} ${year.slice(2)}`;
}

/**
 * Which x labels to draw, given where the points landed.
 *
 * Labelling every point is fine at four tests and unreadable at nine: the club tests three
 * times a year, so a two-year history overlaps its own labels, and two tests in one month
 * print the same text twice side by side. The ends always survive — they are the span the
 * headline is quoted over — and the interior is thinned to whatever fits.
 */
const MIN_LABEL_GAP = 48;
export function labelledIndexes(xs: number[]): Set<number> {
  const keep = new Set<number>();
  if (xs.length === 0) return keep;
  const last = xs.length - 1;
  keep.add(0);
  keep.add(last);
  let lastX = xs[0];
  for (let i = 1; i < last; i++) {
    if (xs[i] - lastX >= MIN_LABEL_GAP && xs[last] - xs[i] >= MIN_LABEL_GAP) {
      keep.add(i);
      lastX = xs[i];
    }
  }
  return keep;
}

/**
 * The line itself. Straight segments, not a spline: four tests over seven months are four
 * measurements, and a curve through them draws a trajectory between tests that nobody
 * measured — on a chart whose whole claim is "this is what happened".
 */
function TrendLine({ points, months }: { points: TrendPoint[]; months: readonly string[] }) {
  const { boxRef, width } = useChartWidth();
  const plotted = points.filter((p): p is TrendPoint & { paceSec: number } => p.paceSec !== null);

  const chartW = Math.max(1, width - PAD.left - PAD.right);
  const chartH = HEIGHT - PAD.top - PAD.bottom;

  const paces = plotted.map(p => p.paceSec);
  const fastest = Math.min(...paces);
  const slowest = Math.max(...paces);
  // A floor on the range so two nearly identical tests do not get magnified into a cliff.
  // Ten seconds per km is twice the noise floor: inside it the line stays visibly flat,
  // which is the honest picture of an athlete who has not changed.
  const span = Math.max(slowest - fastest, 10);
  const middle = (slowest + fastest) / 2;
  const viewFast = middle - span / 2 - span * 0.15;
  const viewSlow = middle + span / 2 + span * 0.15;

  // Faster (smaller sec/km) is HIGHER. See the header.
  const toY = (pace: number) => PAD.top + ((pace - viewFast) / (viewSlow - viewFast)) * chartH;
  const toX = (i: number) =>
    PAD.left + (plotted.length === 1 ? chartW / 2 : (i / (plotted.length - 1)) * chartW);

  const coords = plotted.map((p, i) => ({ x: toX(i), y: toY(p.paceSec), point: p }));
  const line = coords.map((c, i) => `${i ? 'L' : 'M'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const labelled = labelledIndexes(coords.map(c => c.x));

  const ticks = [viewFast + span * 0.15, middle, viewSlow - span * 0.15];

  return (
    <div ref={boxRef}>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        width={width}
        height={HEIGHT}
        // The page is RTL and an SVG inherits it: without this, textAnchor="end" resolves
        // to the LEFT edge and every y-axis label draws into the plot. Same fix, and the
        // same reason, as the activity charts.
        direction="ltr"
        className="max-w-full"
      >
        {ticks.map(pace => (
          <g key={pace}>
            <line
              x1={PAD.left} x2={PAD.left + chartW} y1={toY(pace)} y2={toY(pace)}
              className="stroke-ink-100" strokeWidth={1}
            />
            <text
              x={PAD.left - 6} y={toY(pace) + 3} textAnchor="end"
              className="fill-ink-400 text-3xs tabular-nums"
            >
              {formatPace(pace)}
            </text>
          </g>
        ))}

        {plotted.length > 1 && (
          <path d={line} fill="none" className="stroke-brand-600" strokeWidth={2} strokeLinejoin="round" />
        )}

        {coords.map(({ x, y, point }) => (
          <circle
            key={point.testId} cx={x} cy={y} r={4}
            className="fill-card stroke-brand-600" strokeWidth={2}
          />
        ))}

        {/* The END labels are anchored to their own edge, not centred on their point.
            Centred, the last one hung ~9px past the card and WebKit clipped the first
            letter: `ספט׳ 26` rendered as `פט׳ 26` at 375px — a truncated month on the axis
            whose span the headline ("over 7 months") is quoting. PAD.right is 12px, and no
            label fits in 12px, so this is a layout rule and not a padding number to grow. */}
        {coords.map(({ x, point }, i) => (
          labelled.has(i) && (
            <text
              key={point.testId}
              x={x} y={HEIGHT - 6}
              textAnchor={i === 0 ? 'start' : i === coords.length - 1 ? 'end' : 'middle'}
              className="fill-ink-400 text-3xs"
            >
              {monthLabel(point.date, months)}
            </text>
          )
        ))}
      </svg>
    </div>
  );
}

/**
 * The pure view. Mounted directly by the preview so the audit sees the real component.
 *
 * `heading` exists for the same reason `FeedbackCard`'s does: this card is read by the
 * trainee ("השיפור שלך") and by the coach looking at that trainee, and a component reused
 * by two seats cannot hard-code the second person.
 */
export function ImprovementChart({
  trend,
  heading,
  subtitle,
  className,
}: {
  trend: TrendSeries;
  heading?: string;
  subtitle?: string;
  className?: string;
}) {
  const t = useTranslations('improvementChart');
  const { points, totalDeltaSec, totalDirection, spanDays, excluded } = trend;
  const num = (chunks: ReactNode) => <bdi dir="ltr">{chunks}</bdi>;

  if (points.length === 0) {
    return (
      <div className={cn('rounded-card bg-card p-4 text-center', className)} dir="rtl">
        <p className="text-xs text-ink-400">{t('empty')}</p>
      </div>
    );
  }

  const months = MONTH_KEYS.map(k => t(`months.${k}`));

  return (
    <div className={cn('rounded-card bg-card p-4 space-y-3', className)} dir="rtl">
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-ink-900">{heading ?? t('heading')}</h3>
          {subtitle && <p className="text-[11px] text-ink-400">{subtitle}</p>}
        </div>
        {/* The headline number, and only when there are two tests to compare. One test
            is a baseline, and quoting it as a change would invent a comparison. */}
        {totalDeltaSec !== null && totalDirection && (
          <span className={cn('shrink-0 text-lg font-bold tabular-nums', DIRECTION_TONE[totalDirection])}>
            <DeltaText sec={totalDeltaSec} />
            <span className="ms-1 text-[11px] font-semibold">{t('secPerKm')}</span>
          </span>
        )}
      </div>

      {/* Says what is plotted AND which way is good, because a pace axis is the one
          chart where a reader can be confidently wrong. */}
      <p className="flex items-center gap-1.5 text-[11px] text-ink-500">
        <TrendingUp className="h-3 w-3 shrink-0" />
        {t('axisNote', { protocol: trend.protocol === '30min' ? t('protocol30min') : trend.protocol })}
      </p>

      <TrendLine points={points} months={months} />

      {/* The table under the graph. The graph shows the shape; this is where the coach
          reads the actual numbers, and the mockup asks for both. */}
      <div className="space-y-1">
        <div className="grid grid-cols-[1fr_auto_auto_auto] gap-2 px-1 text-3xs font-semibold text-ink-400">
          {/* The unit is on the header, because the cell is `6.42` and the form that
              produced it asked for METRES. A coach who typed 6420 and reads a bare 6.42
              next to a pace in minutes per kilometre has to guess which one changed. */}
          <span>{t('colDate')}</span><span className="text-end">{t('colDistance')}</span>
          <span className="text-end">{t('colPace')}</span><span className="text-end">{t('colChange')}</span>
        </div>
        {/* Newest first — the opposite of the graph, which is drawn oldest-to-newest.
            Deliberate: a line is read left to right, a table is read from the top, and
            the row anybody wants first is the most recent test. */}
        {[...points].reverse().map(point => (
          <div
            key={point.testId}
            className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2 rounded-pill bg-page px-2 py-1.5 text-[11px] tabular-nums"
          >
            <span className="text-ink-700"><bdi dir="ltr">{isoToShort(point.date)}</bdi></span>
            <span className="text-end text-ink-500">
              <bdi dir="ltr">{(point.distanceM / 1000).toFixed(2)}</bdi>
            </span>
            <span className="text-end font-semibold text-ink-900">
              <bdi dir="ltr">{point.paceSec === null ? '—' : formatPace(point.paceSec)}</bdi>
            </span>
            <span className={cn('text-end font-semibold', point.directionPrev ? DIRECTION_TONE[point.directionPrev] : 'text-ink-400')}>
              {point.deltaPrevSec === null ? t('baseline') : <DeltaText sec={point.deltaPrevSec} />}
            </span>
          </div>
        ))}
      </div>

      {/* Named, never silently dropped: a graph missing a test the coach knows he
          recorded looks like data loss, and the reason is what makes it readable later. */}
      {excluded.length > 0 && (
        <div className="rounded-card bg-band-2/10 px-3 py-2">
          <p className="text-[11px] text-band-2-ink">
            {excluded.length === 1 ? t('excludedOne') : t.rich('excludedMany', { count: String(excluded.length), num })}
            {': '}
            {excluded.map(e => `${isoToShort(e.date)} — ${e.reason}`).join(' · ')}
          </p>
        </div>
      )}

      {points.length > 1 && spanDays !== null && totalDeltaSec !== null && (
        <p className="text-[11px] leading-relaxed text-ink-500">
          {t.rich(totalDeltaSec < 0 ? 'summaryFaster' : 'summarySlower', {
            sec: String(Math.abs(Math.round(totalDeltaSec))),
            months: String(Math.round(spanDays / 30)),
            tests: String(points.length),
            num,
          })}
        </p>
      )}
    </div>
  );
}

/** `2026-09-14` → `14.09.26`. */
function isoToShort(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}.${month}.${year.slice(2)}`;
}
