'use client';

import { useTranslations } from 'next-intl';
import { TrendingUp, TrendingDown } from 'lucide-react';
import { Card, BigStat, PartialNote } from '@/components/ui';
import { cn } from '@/lib/utils';

/**
 * The coach's slim stat strip on /dashboard (everything else lives in Coach Pulse and
 * the roster). Split out of the page and loaded with next/dynamic: it renders for the
 * one coach only, so a runner never downloads it.
 */
export function CoachStatStrip({ weekly, stats, failed, onRetry }: {
  weekly: { weekTotalMin: number; weekTotalMax: number; weekDelta: number; trainingDays: number } | undefined;
  stats: { athleteCount: number | null; groupCount: number | null; deliverySuccessRate: number | null; deliveryCount?: number | null } | undefined;
  /** One of the two was not read. Its numbers are "—", never 0. */
  failed: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations('dashboard');
  const tc = useTranslations('common');
  // The route answers with null for a count it could not read.
  const countUnread = !!stats && (stats.athleteCount === null || stats.groupCount === null || stats.deliveryCount === null);
  const hasData = weekly && weekly.weekTotalMax > 0;
  return (
    <>
      {(failed || countUnread) && <PartialNote onRetry={onRetry} />}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        <Card variant="muted">
          <BigStat
            value={hasData ? <>{Math.round(weekly!.weekTotalMin)}–{Math.round(weekly!.weekTotalMax)}<span className="text-sm font-medium text-ink-400"> {tc('km')}</span></> : '—'}
            label={t('weeklyVolume')}
          />
          {weekly?.weekDelta !== 0 && weekly?.weekDelta !== undefined && (
            <div className="flex items-center justify-center gap-1 mt-2">
              {weekly.weekDelta > 0 ? <TrendingUp className="h-3.5 w-3.5 text-accent-600" /> : <TrendingDown className="h-3.5 w-3.5 text-band-3" />}
              <span className={cn('text-sm font-semibold', weekly.weekDelta > 0 ? 'text-accent-900' : 'text-band-3-ink')}>
                {weekly.weekDelta > 0 ? '+' : ''}{weekly.weekDelta}%
              </span>
            </div>
          )}
        </Card>
        <Card variant="muted">
          <BigStat value={stats?.athleteCount ?? '—'} label="Athletes" />
          <p className="text-sm text-ink-400 mt-1 text-center">{stats?.groupCount ?? '—'} groups</p>
        </Card>
        <Card variant="muted">
          <BigStat
            value={stats?.deliverySuccessRate == null ? '—' : <>{stats.deliverySuccessRate}<span className="text-sm font-medium text-ink-400">%</span></>}
            label={t('delivery')}
          />
          <p className="text-sm text-ink-400 mt-1 text-center">{t('successRate')}</p>
        </Card>
        <Card variant="muted">
          <BigStat
            value={weekly ? <>{weekly.trainingDays || 0}<span className="text-sm font-medium text-ink-400">/7</span></> : '—'}
            label={t('trainingDays')}
          />
          <p className="text-sm text-ink-400 mt-1 text-center">{t('thisWeek')}</p>
        </Card>
      </section>
    </>
  );
}
