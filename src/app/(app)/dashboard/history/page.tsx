'use client';

import { useState, useEffect } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { WatchNotes, type WatchNoteSource } from '@/components/WatchNotes';
import { Calendar, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PlanDetail } from '@/components/PlanDetail';
import { Card, Button, EmptyState, SkeletonList } from '@/components/ui';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { weekBadge } from '@/lib/watch/delivered';
import { gotNoAnswer } from '@/lib/no-answer';

// No `original_input` / `parsed_workouts`: the list response deliberately no
// longer carries them (see /api/plans/history). PlanDetail loads both from the
// `?planId=` branch when a card is actually opened.
interface PlanHistory {
  id: string;
  week_start_date: string;
  status: 'draft' | 'pushed' | 'partial';
  created_at: string;
  delivery_stats: {
    total: number;
    success: number;
    failed: number;
    pending: number;
  };
  /** Something of it reached a watch; null = not read. */
  delivered: boolean | null;
  workout_count: number;
}

const statusConfig = {
  draft: { icon: Clock, color: 'text-band-3-ink', bg: 'bg-band-3/10' },
  pushed: { icon: CheckCircle2, color: 'text-accent-900', bg: 'bg-accent-600/10' },
  published: { icon: CheckCircle2, color: 'text-accent-900', bg: 'bg-accent-600/10' },
  publishedUnknown: { icon: AlertCircle, color: 'text-band-3-ink', bg: 'bg-band-3/10' },
  partial: { icon: AlertCircle, color: 'text-band-3-ink', bg: 'bg-band-3/10' },
};

export default function HistoryPage() {
  const t = useTranslations('history');
  const tPlanner = useTranslations('planner');
  const tDoubt = useTranslations('publish'); // the one "no answer" sentence
  const locale = useLocale();
  const [plans, setPlans] = useState<PlanHistory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [repushError, setRepushError] = useState<string | null>(null);
  const [repushSaid, setRepushSaid] = useState<WatchNoteSource[]>([]);
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);

  useEffect(() => {
    loadPlans();
  }, []);

  const loadPlans = async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await fetch('/api/plans/history', { headers: await bearerHeaders(false) });

      if (!response.ok) {
        throw new Error('Failed to fetch plans');
      }

      const data = await response.json();
      setPlans(data.plans || []);
    } catch (err: any) {
      console.error('Error loading plans:', err);
      setError(err.message || 'Failed to load plans');
    } finally {
      setLoading(false);
    }
  };

  const handleTogglePlan = (planId: string) => {
    setExpandedPlanId(expandedPlanId === planId ? null : planId);
  };

  // `parsedWorkouts` arrives from PlanDetail rather than from the list row: the
  // list response no longer carries the workout JSON, and a repush is only
  // reachable from an expanded card, which has already loaded it.
  const handleRepush = async (
    planId: string,
    athleteIds: string[],
    parsedWorkouts: Record<string, any>,
  ) => {
    setRepushError(null);
    try {
      // Extract workouts from parsed_workouts — only the fallback now: for a plan
      // grouped by pace pack the server sends each athlete their own pack's copy
      // (`byAthleteGroup` below). This used to send group1 to everyone. Legacy flat
      // day-keyed plans (pre-grouping) are still supported.
      const group1 = (parsedWorkouts as any)?.group1;
      const workouts = Array.isArray(group1?.workouts)
        ? group1.workouts
        : Object.entries(parsedWorkouts || {})
            .filter(([_, workout]) => workout && typeof workout === 'object')
            .map(([day, workout]) => ({
              ...(workout as object),
              dayOfWeek: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(day.toLowerCase()),
            }))
            .filter((w: any) => w.dayOfWeek >= 0);

      const response = await fetch('/api/garmin/push-workouts', {
        method: 'POST',
        headers: await bearerHeaders(),
        body: JSON.stringify({
          planId,
          workouts,
          athleteIds,
          // Each athlete gets their own pack's copy, picked on the server from the
          // saved plan; `workouts` is only the fallback for a flat (pre-pack) plan.
          byAthleteGroup: true,
          // Still a list-row field — only the two heavy JSON/text columns moved
          // to the detail fetch.
          weekStartDate: plans.find((p) => p.id === planId)?.week_start_date,
        }),
      }).catch(() => null);
      const answer: unknown = await response?.json().catch(() => null);
      if (!response || gotNoAnswer(response, answer)) {
        setRepushError(tDoubt('noAnswer'));
        await loadPlans(); // what did arrive
        return;
      }

      if (!response.ok) {
        throw new Error((answer as { code?: string } | null)?.code === 'draft_not_sent' ? tPlanner('errors.draftNotSent') : (answer as { error?: string } | null)?.error || 'Failed to re-push workouts');
      }

      setRepushSaid((answer as { results?: WatchNoteSource[] } | null)?.results ?? []);
      // Reload plans to refresh delivery status
      await loadPlans();
    } catch (err: any) {
      console.error('Error re-pushing workouts:', err);
      setRepushError(t('repushFailed', { error: err.message }));
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">{t('title')}</h1>
          <p className="text-ink-400 mt-1">{t('subtitle')}</p>
        </div>
        <SkeletonList count={4} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">{t('title')}</h1>
          <p className="text-ink-400 mt-1">{t('subtitle')}</p>
        </div>
        <EmptyState
          icon={AlertCircle}
          title={t('errorLoading')}
          description={error}
          action={<Button onClick={loadPlans}>{t('tryAgain')}</Button>}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <p className="text-ink-400 mt-1">{t('subtitle')}</p>
      </div>

      <WatchNotes results={repushSaid} />
      {repushError && (
        <div className="bg-accent-red/10 border border-accent-red/30 rounded-lg p-4 text-accent-red-ink text-sm">
          {repushError}
        </div>
      )}

      {plans.length > 0 ? (
        <div className="space-y-3">
          {plans.map((plan) => {
            const badge = weekBadge(plan.status, plan.delivered);
            const config = statusConfig[badge];
            const StatusIcon = config.icon;
            const isExpanded = expandedPlanId === plan.id;

            return (
              <Card key={plan.id} className="hover:border-ink-300 transition-colors">
                {/* The only way to open a plan, and until now a bare
                    `<div onClick>`: no role, no tabIndex, no key handler, no
                    aria-expanded. A coach on a keyboard could not open a single
                    card on this page, a screen reader announced the whole header
                    as static text, and the UI audit reported zero tap findings
                    here precisely because there was nothing it could recognise
                    as a control to measure.
                    `role="button"` + `tabIndex` + Enter/Space is the idiom
                    InsetList.tsx already documents for this exact case — a real
                    <button> is wrong here because the expanded body it controls
                    (PlanDetail) contains its own buttons, and because this header
                    is a two-line block, not a label. */}
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  className="flex items-center justify-between cursor-pointer"
                  onClick={() => handleTogglePlan(plan.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleTogglePlan(plan.id); }
                  }}
                >
                  <div className="flex items-center gap-4">
                    <div className="bg-page p-2 rounded-lg">
                      <Calendar className="h-5 w-5 text-brand-600" />
                    </div>
                    <div>
                      <p className="font-medium">
                        {t('weekOf')} {new Date(plan.week_start_date).toLocaleDateString(locale === 'he' ? 'he-IL' : 'en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric'
                        })}
                      </p>
                      <p className="text-sm text-ink-400">
                        {plan.workout_count} {t('workouts')}{plan.delivered === null ? '' : ` · ${plan.delivery_stats.total > 0
                          ? `${plan.delivery_stats.total} ${t('deliveries')}`
                          : t('notDelivered')}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    {plan.delivery_stats.total > 0 && (
                      <span className="text-sm text-ink-400">
                        {plan.delivery_stats.success}/{plan.delivery_stats.total} {t('delivered')}
                        {plan.delivery_stats.failed > 0 && (
                          <span className="text-accent-red"> · {plan.delivery_stats.failed} {t('failed')}</span>
                        )}
                      </span>
                    )}
                    <div className={cn('flex items-center gap-1 px-2 py-1 rounded-full text-xs', config.bg, config.color)}>
                      <StatusIcon className="h-3 w-3" />
                      {tPlanner(badge)}
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <PlanDetail
                    planId={plan.id}
                    weekStartDate={plan.week_start_date}
                    onRepush={(athleteIds, parsedWorkouts) => handleRepush(plan.id, athleteIds, parsedWorkouts)}
                  />
                )}
              </Card>
            );
          })}
        </div>
      ) : (
        <EmptyState icon={Clock} title={t('emptyState')} />
      )}
    </div>
  );
}
