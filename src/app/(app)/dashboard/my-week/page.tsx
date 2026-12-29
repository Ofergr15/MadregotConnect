'use client';

/**
 * /dashboard/my-week — the weekly summary on the web (task 247), matching the app's card: one
 * week from GET /api/week-story/card (#312), Sunday–Saturday with the app's switch and Monday–Sunday
 * without it (lib/week-choice-client.ts). `?week=<its first day>` picks a
 * week (default: the last closed one); ‹ › step a week, never past the current one.
 * Behind week_summary, the app's own flag. Self only (the route ignores another athleteId for
 * a runner).
 */

import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useApi } from '@/lib/api';
import { useFeatureState } from '@/lib/features/use-feature';
import { israelNow, israelToday, MONDAY_WEEK, SUNDAY_WEEK } from '@/lib/utils';
import { useWeekPlan, weekPlanUrl } from '@/lib/week-choice-client';
import { lastClosedWindow } from '@/lib/week-story/summary';
import { LoadError, SkeletonList } from '@/components/ui';
import { WeekSummaryCard } from '@/components/week-story/WeekSummaryCard';
import { cleanWeekParam, nextWeek, prevWeek, type WeekCard } from '@/lib/week-story/web-card';

function MyWeek() {
  const t = useTranslations('weekCard');
  const on = useFeatureState('week_summary');
  const weekPlan = useWeekPlan();
  const startDay = weekPlan ? SUNDAY_WEEK : MONDAY_WEEK;
  const week = cleanWeekParam(useSearchParams().get('week'), israelToday(), startDay);
  const { data, error, mutate } = useApi<{ card: WeekCard | null }>(weekPlanUrl(on ? `/api/week-story/card${week ? `?weekStart=${week}` : ''}` : null, weekPlan));

  if (on === false) return <p className="p-6 text-center text-ink-400">{t('off')}</p>;
  const shown = week ?? lastClosedWindow(israelToday(), israelNow().hour, startDay).weekStart;
  const next = nextWeek(shown, israelToday(), startDay);

  return (
    <div className="mx-auto max-w-xl pb-8">
      <div className="flex items-center gap-2 py-3">
        <h1 className="flex-1 text-[30px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
        <Link href={`?week=${prevWeek(shown)}`} aria-label={t('prev')} className="grid h-11 w-11 place-items-center rounded-full text-brand active:bg-page">
          <ChevronRight className="h-5 w-5" aria-hidden />
        </Link>
        {next ? (
          <Link href={`?week=${next}`} aria-label={t('next')} className="grid h-11 w-11 place-items-center rounded-full text-brand active:bg-page">
            <ChevronLeft className="h-5 w-5" aria-hidden />
          </Link>
        ) : <span className="h-11 w-11" aria-hidden />}
      </div>
      {(on === null || (!data && !error)) && <SkeletonList count={3} />}
      {error && (data
        ? <p className="text-sm font-bold text-accent-red-ink">{t('loadFail')}</p>
        : <LoadError onRetry={() => { void mutate(); }} />)}
      {data && !data.card && <p className="rounded-2xl bg-card px-4 py-6 text-center text-ink-400">{t('empty')}</p>}
      {data?.card && <WeekSummaryCard card={data.card} />}
    </div>
  );
}

export default function MyWeekPage() {
  return <div dir="rtl"><Suspense><MyWeek /></Suspense></div>;
}
