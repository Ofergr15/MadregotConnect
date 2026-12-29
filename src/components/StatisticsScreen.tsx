'use client';

import { Flame } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { useWeekPlan, weekPlanUrl } from '@/lib/week-choice-client';
import { BigStat, PartialNote, SkeletonCard } from '@/components/ui';
import { ProfileBest } from '@/components/ProfileBest';
import { PersonalRecords } from '@/components/PersonalRecords';
import { RaceHistory } from '@/components/RaceHistory';
import { VolumeHistory } from '@/components/VolumeHistory';
import { ActivityHeatmap } from '@/components/ActivityHeatmap';

interface SummaryData {
  totalKm: number;
  totalHours: number;
  totalRuns: number;
  weekStreak: number;
  longestStreak: number;
  activeWeeksRatio: { active: number; total: number } | null;
}

/**
 * Profile → Statistics — the Strava/Garmin-style "your numbers" hub (roadmap:
 * native-iOS redesign, Batch 1). Absorbs what used to be two separate Profile
 * rows (Records, Weekly Volume) into one screen: all-time hero totals,
 * consistency/streaks, volume trend, auto-detected PRs, race history, and the
 * academy benchmark board — each sub-section is an existing, already-built
 * component reused wholesale, not rebuilt.
 */
export function StatisticsScreen({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const t = useTranslations('statisticsScreen');
  const { data, error, mutate } = useApi<SummaryData>(
    weekPlanUrl(athleteId ? `/api/athletes/summary?athleteId=${encodeURIComponent(athleteId)}` : null, useWeekPlan()),
  );

  const ratio = data?.activeWeeksRatio;
  const ratioPct = ratio && ratio.total > 0 ? Math.round((ratio.active / ratio.total) * 100) : 0;

  return (
    <div className="space-y-4">
      {/* All-time hero numbers */}
      {error && !data ? (
        <PartialNote onRetry={() => { void mutate(); }} />
      ) : !data ? (
        <SkeletonCard className="h-24" />
      ) : (
        <div className="rounded-card bg-card/80 border border-page/50 p-5">
          <div className="grid grid-cols-3 gap-2">
            <BigStat value={data.totalKm.toLocaleString()} label={t('totalKm')} />
            <BigStat value={data.totalHours} label={t('totalHours')} />
            <BigStat value={data.totalRuns} label={t('totalRuns')} />
          </div>
        </div>
      )}

      {/* Consistency: current + longest streak, active-weeks ratio */}
      {data && (data.weekStreak > 0 || data.longestStreak > 0 || ratio) && (
        <div className="rounded-card bg-card/80 border border-page/50 p-5">
          <div className="flex items-center gap-2 mb-4">
            <Flame className="h-4 w-4 text-band-3" />
            <h2 className="text-sm font-semibold text-ink-700 uppercase tracking-wider">{t('consistency')}</h2>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-page/50 rounded-xl p-3">
              <BigStat value={data.weekStreak} label={t('currentStreak')} valueClassName="text-2xl text-ink-700" />
            </div>
            <div className="bg-page/50 rounded-xl p-3">
              <BigStat value={data.longestStreak} label={t('longestStreak')} valueClassName="text-2xl text-ink-700" />
            </div>
          </div>
          {ratio && (
            <div className="mt-3 bg-page/50 rounded-xl p-3">
              <div className="flex items-center justify-between text-xs text-ink-400 mb-1.5">
                <span>{t('activeWeeks')}</span>
                <span className="font-bold text-ink-700 tabular-nums">{ratio.active}/{ratio.total}</span>
              </div>
              <div className="h-2 rounded-full bg-page overflow-hidden">
                <div className="h-full bg-brand-600 rounded-full" style={{ width: `${ratioPct}%` }} />
              </div>
            </div>
          )}
        </div>
      )}

      <VolumeHistory athleteId={athleteId} />
      <ActivityHeatmap athleteId={athleteId} />
      <PersonalRecords athleteId={athleteId} />
      <RaceHistory athleteId={athleteId} />
      <ProfileBest athleteId={athleteId} athleteName={athleteName} />
    </div>
  );
}
