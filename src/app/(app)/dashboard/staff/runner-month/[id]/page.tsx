'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useApi } from '@/lib/api';
import { cn, memberPackName } from '@/lib/utils';
import { useFeatureState } from '@/lib/features/use-feature';
import { teammateHref } from '@/lib/athletes/profile-link';
import { COMPLIANCE_HEX } from '@/lib/academy/compliance';
import { shiftMonth } from '@/lib/academy/board';
import { WEEKDAY_KEYS } from '@/components/trainee/ui';
import { FeedAvatar } from '@/components/FeedAvatar';
import {
  MONTH_COLORS, cellTone, dayNumber, km, monthErrorKey, monthKey, plannedSoFar, summaryChips,
  type MonthCell, type RunnerMonthPayload,
} from '@/lib/coach/runner-month-view';

// ═════════════════════════════════════════════════════════════════════════════
// כלי צוות ← לוח חודשי של רץ (TP §2 rank 3, F-09): one club runner's month for staff.
// Whole plan weeks, Sunday first — the page is RTL, so א׳ is the rightmost column —
// each day coloured exactly like the compliance grid (the route grades it, through the
// grid's own gridCells), and under each week its planned km / done km / sessions.
//
// Reads only GET /api/coach/athlete/[id]/month (staff scope, flag `coach_runner_month`).
// The flag is read first: while it is off nothing is fetched and the screen says so.
// ═════════════════════════════════════════════════════════════════════════════

function monthWord(month: string, locale: string): string {
  return new Date(`${month}-15T12:00:00Z`).toLocaleDateString(locale === 'he' ? 'he-IL' : 'en-US', { month: 'long', timeZone: 'UTC' });
}

export default function RunnerMonthPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('staffRunnerMonth');
  const th = useTranslations('staffHub');
  const on = useFeatureState('coach_runner_month');
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, isLoading } = useApi<RunnerMonthPayload>(on && id ? monthKey(id, month) : null, { keepPreviousData: true });
  const status = (error as { status?: number } | undefined)?.status;
  const back = teammateHref(id) ?? '/dashboard/manage/staff';

  if (on === null) return <div data-testid="month-loading" className="h-64 animate-pulse rounded-[16px] bg-card" />;

  return (
    <div className="pb-10" dir="rtl">
      <Link href={back} className="inline-flex min-h-[44px] items-center gap-1 px-1 text-[16px] text-brand-600">
        <ChevronRight className="h-4 w-4" aria-hidden />{data ? <bdi>{data.runner.name}</bdi> : t('back')}
      </Link>

      {!on || (error && !data && monthErrorKey(status) === 'off') ? (
        <p role="status" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{t('off')}</p>
      ) : error && !data ? (
        <p role="alert" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">
          {monthErrorKey(status) === 'forbidden' ? t('forbidden') : monthErrorKey(status) === 'staffOnly' ? th('staffOnly') : th('loadFailed')}
        </p>
      ) : isLoading && !data ? (
        <div data-testid="month-loading" className="h-64 animate-pulse rounded-[16px] bg-card" />
      ) : data ? (
        <MonthView data={data} onMonth={setMonth} />
      ) : null}
    </div>
  );
}

function MonthView({ data, onMonth }: { data: RunnerMonthPayload; onMonth: (m: string) => void }) {
  const t = useTranslations('staffRunnerMonth');
  const tw = useTranslations('trainee.month.weekdays');
  const th = useTranslations('staffHub');
  const locale = useLocale();
  const shown = data.month;
  const word = monthWord(shown, locale);
  const year = shown.slice(0, 4);
  const isCurrent = data.today.startsWith(shown);
  const chips = summaryChips(data.summary);
  const planned = plannedSoFar(data.summary);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <FeedAvatar name={data.runner.name} url={data.runner.avatarUrl} px={44} className="h-11 w-11" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[22px] font-extrabold tracking-[-0.3px] text-ink-900"><bdi>{data.runner.name}</bdi></h1>
          <small className="block text-[12.5px] text-ink-400">
            <bdi>{data.runner.pack ? memberPackName(data.runner.pack) : th('noPack')}</bdi> · {t('subtitle')}
          </small>
        </div>
      </div>

      <div className="flex items-center justify-between rounded-[16px] bg-card px-1">
        <button type="button" onClick={() => onMonth(shiftMonth(shown, -1))} aria-label={t('prev')}
          className="grid h-11 w-11 place-items-center rounded-full text-brand-600">
          <ChevronRight className="h-6 w-6" aria-hidden />
        </button>
        <h2 className="text-[17px] font-extrabold text-ink-900">{t('title', { month: word, year })}</h2>
        <button type="button" onClick={() => onMonth(shiftMonth(shown, 1))} aria-label={t('next')}
          className="grid h-11 w-11 place-items-center rounded-full text-brand-600">
          <ChevronLeft className="h-6 w-6" aria-hidden />
        </button>
      </div>

      {/* Sunday first; the page is RTL, so the first column is the rightmost. */}
      <div role="table" aria-label={t('gridLabel', { month: word, year })} className="space-y-2">
        <div role="row" className="grid grid-cols-7 gap-1 text-center">
          {WEEKDAY_KEYS.map((k) => <div role="columnheader" key={k} className="text-[11px] font-extrabold text-ink-400">{tw(k)}</div>)}
        </div>
        {data.weeks.map((w) => (
          <div key={w.week} data-week={w.week} className="rounded-[14px] bg-card p-1.5">
            <div role="row" className="grid grid-cols-7 gap-1">
              {w.days.map((d) => <DayCell key={d.date} d={d} />)}
            </div>
            <p data-week-line className="px-1 pt-1.5 text-[12px] text-ink-500">
              {t('weekLine', { planned: km(w.plannedKm), done: km(w.doneKm), sessionsDone: w.done, sessions: w.sessions })}
            </p>
          </div>
        ))}
      </div>

      <div className="rounded-[16px] bg-card px-3.5 py-3">
        <b className="block text-[14.5px] font-extrabold text-ink-900">
          {t(isCurrent ? 'monthSoFar' : 'monthWhole', { done: km(data.doneKm), planned: km(data.plannedKm) })}
        </b>
        {planned > 0 ? (
          <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label={t('countsLabel')}>
            {chips.map((c) => (
              <li key={c.color} data-count={c.color} className="flex items-center gap-1 rounded-full bg-page px-2.5 py-1 text-[12.5px] font-bold text-ink-700">
                <i aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ background: COMPLIANCE_HEX[c.color] }} />
                {t(`count.${c.color}`, { n: c.n })}
              </li>
            ))}
          </ul>
        ) : (
          <small className="mt-0.5 block text-[12.5px] text-ink-400">{t('noSessions')}</small>
        )}
      </div>

      <ul className="flex flex-wrap gap-x-3 gap-y-1 px-1 text-[11.5px] text-ink-400" aria-label={t('legendLabel')}>
        {MONTH_COLORS.map((c) => (
          <li key={c} className="flex items-center gap-1">
            <i aria-hidden className="h-[5px] w-4 rounded-[3px]" style={{ background: COMPLIANCE_HEX[c] }} />{t(`tone.${c}`)}
          </li>
        ))}
        <li className="flex items-center gap-1"><i aria-hidden className="h-[5px] w-4 rounded-[3px] border border-dashed border-ink-400" />{t('tone.unplanned')}</li>
      </ul>
    </div>
  );
}

function DayCell({ d }: { d: MonthCell }) {
  const t = useTranslations('staffRunnerMonth');
  const tone = cellTone(d);
  const n = dayNumber(d.date);
  const label = [
    t(`day.${tone}`, { day: n }),
    d.name,
    d.optional ? t('day.optional') : null,
    d.plannedKm != null ? t('day.plannedKm', { km: km(d.plannedKm) }) : null,
    d.doneKm != null ? t('day.doneKm', { km: km(d.doneKm) }) : null,
    d.pct != null ? t('day.pct', { pct: d.pct }) : null,
    d.today ? t('day.today') : null,
  ].filter(Boolean).join(' · ');
  return (
    <div role="cell" aria-label={label} title={label} data-date={d.date} data-tone={tone}
      className={cn(
        'relative h-[54px] rounded-[10px] bg-page text-center text-[12.5px] font-bold text-ink-900',
        !d.inMonth && 'opacity-[.38]',
        d.today && 'outline outline-2 outline-brand-600',
      )}>
      <span className="absolute inset-x-0 top-[4px] tabular-nums">{n}</span>
      {d.doneKm != null && (
        <small dir="ltr" className="absolute inset-x-0 top-[21px] text-[10.5px] font-semibold tabular-nums text-ink-500">{km(d.doneKm)}</small>
      )}
      {tone !== 'rest' && tone !== 'unplanned' && (
        <i aria-hidden className={cn('absolute bottom-1.5 left-1/2 h-[5px] w-5 -translate-x-1/2 rounded-[3px]', d.optional && 'opacity-60')}
          style={{ background: COMPLIANCE_HEX[tone] }} />
      )}
      {tone === 'unplanned' && (
        <i aria-hidden className="absolute bottom-1.5 left-1/2 h-[5px] w-5 -translate-x-1/2 rounded-[3px] border border-dashed border-ink-400" />
      )}
      {d.caret && <span aria-hidden className="absolute end-[3px] top-0.5 text-[9px] leading-none text-ink-500">{d.caret === 'up' ? '▲' : '▼'}</span>}
    </div>
  );
}
