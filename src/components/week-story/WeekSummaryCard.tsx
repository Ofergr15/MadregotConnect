'use client';

import { useTranslations } from 'next-intl';
import { dayBars, durationLabel, kmLabel, paceLabel, planPct, signedPct, vsLastWeekPct, type WeekCard } from '@/lib/week-story/web-card';
import { cn, resolveGroup } from '@/lib/utils';

/**
 * The weekly summary card on the web (task 247) — the same card the app shows, from the same read
 * (GET /api/week-story/card): km, runs, vs plan, best of the week, the pack comparison and the trend.
 * The comparison never names anyone: the group's average and median, and the member's own place.
 */
export function WeekSummaryCard({ card }: { card: WeekCard }) {
  const t = useTranslations('weekCard');
  const bars = dayBars(card.dayKm);
  // The bars begin on the week's own first day: Monday, or Sunday with `week=plan`.
  const firstDow = new Date(`${card.weekStart}T12:00:00Z`).getUTCDay();
  const vsLast = vsLastWeekPct(card.km, card.lastWeekKm);
  const { vsPlan, best, group, trend } = card;
  const ltr = (s: string) => <bdi dir="ltr">{s}</bdi>;

  return (
    <article className="flex flex-col gap-3" aria-label={t('aria', { start: card.weekStart, end: card.weekEnd })}>
      <section className="rounded-2xl bg-card p-4">
        <p className="text-[13px] font-semibold text-ink-400">{t('range', { start: card.weekStart.slice(5).split('-').reverse().join('.'), end: card.weekEnd.slice(5).split('-').reverse().join('.') })}</p>
        <div className="mt-1 flex items-end gap-4">
          <p className="text-[44px] font-extrabold leading-none text-brand" data-testid="week-km">{ltr(kmLabel(card.km))}<span className="ms-1 text-[16px] font-bold text-ink-500">{t('km')}</span></p>
          <dl className="flex gap-4 pb-1 text-[13px] text-ink-500">
            <div><dt className="sr-only">{t('runsLabel')}</dt><dd>{t('runs', { n: card.runs })}</dd></div>
            <div><dt className="sr-only">{t('timeLabel')}</dt><dd>{ltr(durationLabel(card.seconds))}</dd></div>
            {card.paceSeconds != null && <div><dt className="sr-only">{t('paceLabel')}</dt><dd>{ltr(paceLabel(card.paceSeconds))} {t('perKm')}</dd></div>}
          </dl>
        </div>
        {vsLast != null && <p className="mt-1 text-[13px] text-ink-500">{t('vsLastWeek', { pct: signedPct(vsLast) })}</p>}
        <ol className="mt-3 flex h-20 items-end gap-1.5" aria-label={t(firstDow === 0 ? 'daysAriaSun' : 'daysAria')}>
          {bars.map((h, i) => (
            <li key={i} className="flex flex-1 flex-col items-center gap-1">
              <span className={cn('w-full rounded-md', h > 0 ? 'bg-brand' : 'bg-page')} style={{ height: `${Math.max(h * 56, 4)}px` }}
                title={`${kmLabel(card.dayKm[i] ?? 0)} ${t('km')}`} aria-hidden />
              <small className="text-[11px] text-ink-400">{t(`dow.${(i + firstDow) % 7}`)}</small>
              {/* The bar's km lived only in a hover title: a screen reader heard the day letters alone (task 262). */}
              <span className="sr-only">{`${kmLabel(card.dayKm[i] ?? 0)} ${t('km')}`}</span>
            </li>
          ))}
        </ol>
      </section>

      {vsPlan && (
        <section className="rounded-2xl bg-card p-4" data-testid="week-plan">
          <h2 className="text-[15px] font-bold text-ink-900">{t('vsPlan')}</h2>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-page">
            <div className="h-full rounded-full bg-orange" style={{ width: `${Math.min(planPct(vsPlan.share), 100)}%` }} />
          </div>
          <p className="mt-1.5 text-[13px] text-ink-500">
            {t('planPct', { pct: planPct(vsPlan.share) })}
            {vsPlan.sessionsPlanned != null && vsPlan.sessionsDone != null && <> · {t('sessions', { done: vsPlan.sessionsDone, planned: vsPlan.sessionsPlanned })}</>}
          </p>
          {vsPlan.missed.length > 0 && (
            <p className="mt-1 text-[13px] text-ink-400">{t('missed', { days: vsPlan.missed.map((m) => t(`dow.${m.dayOfWeek}`)).join(', ') })}</p>
          )}
        </section>
      )}

      <section className="grid grid-cols-2 gap-3">
        {best.longestRun && (
          <div className="rounded-2xl bg-card p-3.5"><p className="text-[12px] text-ink-400">{t('longest')}</p>
            <p className="text-[20px] font-extrabold text-ink-900">{ltr(kmLabel(best.longestRun.km))} {t('km')}</p></div>
        )}
        {best.fastestKm && (
          <div className="rounded-2xl bg-card p-3.5"><p className="text-[12px] text-ink-400">{t('fastestKm')}</p>
            <p className="text-[20px] font-extrabold text-ink-900">{ltr(paceLabel(best.fastestKm.seconds))}</p></div>
        )}
        {best.weekStreak > 1 && (
          <div className="rounded-2xl bg-card p-3.5"><p className="text-[12px] text-ink-400">{t('weekStreakLabel')}</p>
            <p className="text-[20px] font-extrabold text-ink-900">{best.weekStreak >= 9 ? t('weekStreakMany') : t('weekStreak', { n: best.weekStreak })}</p></div>
        )}
        {best.dayStreak > 1 && (
          <div className="rounded-2xl bg-card p-3.5"><p className="text-[12px] text-ink-400">{t('dayStreakLabel')}</p>
            <p className="text-[20px] font-extrabold text-ink-900">{t('dayStreak', { n: best.dayStreak })}</p></div>
        )}
      </section>

      {group && (
        <section className="rounded-2xl bg-card p-4" data-testid="week-group">
          <h2 className="flex items-center gap-2 text-[15px] font-bold text-ink-900">
            <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: resolveGroup(group.name).hex }} />
            {t('pack', { name: resolveGroup(group.name).displayName })}
          </h2>
          <p className="mt-1 text-[13px] text-ink-500">{t('packAvg', { avg: kmLabel(group.avgKm), median: kmLabel(group.medianKm), runners: group.runners })}</p>
          {group.myRank != null && <p className="mt-1 text-[13px] text-ink-500">{t('packRank', { rank: group.myRank, runners: group.runners })}</p>}
          {group.vsAvgPct != null && <p className="mt-1 text-[13px] text-ink-500">{t('packVsAvg', { pct: signedPct(group.vsAvgPct) })}</p>}
        </section>
      )}

      {trend.direction && trend.avg4Km != null && (
        <p className="px-1 text-[13px] text-ink-500" data-testid="week-trend">{t(`trend.${trend.direction}`, { avg: kmLabel(trend.avg4Km) })}</p>
      )}
      {card.highlight.text && <p dir="auto" className="rounded-2xl bg-card px-4 py-3 text-[14px] font-semibold text-ink-900">{card.highlight.text}</p>}
    </article>
  );
}
