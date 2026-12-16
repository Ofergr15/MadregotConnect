'use client';

import { useEffect, useMemo, useRef } from 'react';
import { CalendarDays } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';

interface HeatmapDay { date: string; km: number }

// Bucket 0 is a day that HAPPENED with no run in it, so it has to be visible —
// `bg-card/60` over this card (`bg-card/80` over page, i.e. #F9F9F9) composites
// to #FDFDFD, which is 1.03:1 against its own surface. A whole year of rest days
// was rendering as blank card, indistinguishable from the `bg-transparent` we use
// for future days. `bg-page` is the ground instead, at 1.27:1 — a visible tint.
//
// Buckets 1-4 are a magnitude ramp, so they need monotone LIGHTNESS and not just
// rising opacity: at /60 /70 /85 /100 the adjacent OKLCH ΔL was 0.054 and 0.049,
// under the 0.06 floor, so the middle of the scale read as one flat slab. Re-stepped
// to /40 /55 /75 /100, which measures ΔL >= 0.06 at every step and keeps the light
// end at 2.18:1 against the card. Same token, same idiom, just spaced properly.
const CELL_COLORS = ['bg-page', 'bg-brand-600/40', 'bg-brand-600/55', 'bg-brand-600/75', 'bg-brand-600'];
const WEEKS_BACK = 53;

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Activity/rest pattern for the last ~53 weeks (GitHub-contribution-graph
// style) — a rolling year, weeks starting Sunday to match the rest of the
// app's Sun→Sat training-week model. Grid always flows oldest (left) to
// newest (right) regardless of locale — a time axis, not RTL prose.
export function ActivityHeatmap({ athleteId }: { athleteId: string }) {
  const { data } = useApi<{ days: HeatmapDay[] }>(
    athleteId ? `/api/athletes/heatmap?athleteId=${encodeURIComponent(athleteId)}` : null,
  );
  const t = useTranslations('activityHeatmap');
  const scrollRef = useRef<HTMLDivElement>(null);

  const { weeks, totalKm, activeDays } = useMemo(() => {
    const kmByDay = new Map((data?.days || []).map((d) => [d.date, d.km]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today);
    start.setDate(start.getDate() - (WEEKS_BACK * 7 - 1));
    start.setDate(start.getDate() - start.getDay()); // back up to the Sunday on/before start

    const maxKm = Math.max(1, ...Array.from(kmByDay.values()));
    const bucket = (km: number) => {
      if (km <= 0) return 0;
      const ratio = km / maxKm;
      if (ratio <= 0.25) return 1;
      if (ratio <= 0.5) return 2;
      if (ratio <= 0.75) return 3;
      return 4;
    };

    const cols: { iso: string; km: number | null; bucket: number; monthLabel: string | null }[][] = [];
    let cur = new Date(start);
    let lastMonth = -1;
    while (cur <= today) {
      const col: { iso: string; km: number | null; bucket: number; monthLabel: string | null }[] = [];
      for (let i = 0; i < 7; i++) {
        const iso = isoDay(cur);
        const isFuture = cur > today;
        const km = isFuture ? null : kmByDay.get(iso) || 0;
        const month = cur.getMonth();
        const monthLabel = !isFuture && i === 0 && month !== lastMonth ? t(`m${month}`) : null;
        if (monthLabel) lastMonth = month;
        col.push({ iso, km, bucket: km == null ? -1 : bucket(km), monthLabel });
        cur.setDate(cur.getDate() + 1);
      }
      cols.push(col);
    }

    let totalKm = 0;
    let activeDays = 0;
    for (const d of data?.days || []) {
      totalKm += d.km;
      if (d.km > 0) activeDays++;
    }

    return { weeks: cols, totalKm: Math.round(totalKm), activeDays };
  }, [data, t]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
  }, [data]);

  if (!data) return null;

  return (
    <div className="rounded-card bg-card/80 border border-page/50 p-5">
      <div className="flex items-center justify-between mb-4" dir="rtl">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-brand-600" />
          <h2 className="text-sm font-semibold text-ink-700 uppercase tracking-wider">{t('title')}</h2>
        </div>
        <span className="text-xs text-ink-400">{t('summary', { km: totalKm, days: activeDays })}</span>
      </div>

      <div ref={scrollRef} className="overflow-x-auto pb-1" dir="ltr">
        <div className="inline-flex flex-col gap-1 min-w-full">
          <div className="flex gap-[3px] h-3">
            {weeks.map((col, i) => (
              <div key={i} className="w-[11px] shrink-0 text-3xs text-ink-400 leading-none whitespace-nowrap">
                {col[0].monthLabel || ''}
              </div>
            ))}
          </div>
          <div className="flex gap-[3px]">
            {weeks.map((col, i) => (
              <div key={i} className="flex flex-col gap-[3px] shrink-0">
                {col.map((day, j) => (
                  <div
                    key={j}
                    className={`w-[11px] h-[11px] rounded-[3px] ${day.bucket === -1 ? 'bg-transparent' : CELL_COLORS[day.bucket]}`}
                    title={day.km != null ? t('dayTitle', { date: day.iso, km: day.km }) : undefined}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-1.5 mt-3" dir="rtl">
        <span className="text-2xs text-ink-400">{t('less')}</span>
        {CELL_COLORS.map((c, i) => (
          <span key={i} className={`w-[10px] h-[10px] rounded-[2px] ${c}`} />
        ))}
        <span className="text-2xs text-ink-400">{t('more')}</span>
      </div>
    </div>
  );
}
