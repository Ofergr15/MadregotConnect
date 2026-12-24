'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronLeft, Trophy } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useApi } from '@/lib/api';
import { Sheet, Spinner } from '@/components/ui';
import { EMPTY_GOAL, readGoal, type Goal } from '@/lib/academy/goal';
import { GoalSheet, goalSummary } from '@/components/academy/completion/GoalSheet';
import { sendJson } from '@/components/academy/completion/shared';

// "4 שאלות קצרות" (migration plan, screen t5): the part of the characterization call an
// existing trainee never had — which days, roughly how many km a week, the goal, and any
// limitations. On the trainee's academy home until it is answered; the answers land on their
// card's characterization, where the plan composer already reads them, and their coaches are told.

interface SelfAnswers { availableDays: number[]; weeklyKm: number | null; limitations: string | null; answered: boolean; suggestedWeeklyKm: number | null }
interface GoalRead { goal: Goal }

const DAY_KEYS = ['day0', 'day1', 'day2', 'day3', 'day4', 'day5', 'day6'] as const;

const ltr = (c: ReactNode) => <bdi dir="ltr">{c}</bdi>;

export function QuickQuestionsCard({ athleteId }: { athleteId: string }) {
  const t = useTranslations('academyQuickQuestions');
  const { data, mutate } = useApi<SelfAnswers>('/api/academy/characterization/self');
  const { data: goalRead, error: goalReadError, mutate: mutateGoal } = useApi<GoalRead>(`/api/academy/goal?athleteId=${encodeURIComponent(athleteId)}`);
  const [open, setOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalBusy, setGoalBusy] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [days, setDays] = useState<number[]>([]);
  const [km, setKm] = useState('');
  const [limits, setLimits] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !data) return;
    setDays(data.availableDays);
    setKm(data.weeklyKm != null ? String(data.weeklyKm) : data.suggestedWeeklyKm != null ? String(data.suggestedWeeklyKm) : '');
    setLimits(data.limitations ?? '');
    setError(null);
  }, [open, data]);

  if (!data || data.answered) return null;
  const goal = goalRead?.goal ? readGoal(goalRead.goal as unknown as Record<string, unknown>) : EMPTY_GOAL;
  const goalText = goalSummary(goal);
  const kmNum = km.trim() ? Number(km.replace(',', '.')) : NaN;
  const kmOk = Number.isFinite(kmNum) && kmNum >= 0 && kmNum <= 400;

  const save = async () => {
    setBusy(true); setError(null);
    try {
      await sendJson('PUT', '/api/academy/characterization/self', { availableDays: days, weeklyKm: kmNum, limitations: limits, clearLimitations: !limits.trim() && !!data.limitations });
      setOpen(false);
      await mutate();
    } catch (e) {
      setError((e as Error).message || t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const saveGoal = async (g: Goal) => {
    setGoalBusy(true); setGoalError(null);
    try {
      await sendJson('PUT', '/api/academy/goal', { athleteId, ...g });
      setGoalOpen(false);
      await mutateGoal();
    } catch {
      setGoalError(t('saveFailed'));
    } finally {
      setGoalBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="flex w-full min-h-[64px] items-center gap-3 rounded-[22px] bg-white px-4 py-3 text-start shadow-[0_1px_2px_rgba(20,22,40,.04),0_8px_22px_rgba(20,22,40,.06)]">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600/10 text-lg" aria-hidden>📝</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-extrabold text-ink-900">{t('title')}</span>
          <span className="block text-xs text-ink-400">{t('subtitle')}</span>
        </span>
        <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
      </button>

      <Sheet open={open} onOpenChange={setOpen} title={t('title')}
        footer={(
          <div className="px-4 pb-3 pt-1">
            <button type="button" onClick={() => void save()} disabled={busy || !days.length || !kmOk}
              className="flex w-full min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-brand-600 text-base font-extrabold text-white disabled:opacity-50">
              {busy && <Spinner size={16} tone="ink" />}{t('send')}
            </button>
            {error && <p className="px-1 pt-1 text-[13px] font-bold text-accent-red-ink" role="alert">{error}</p>}
          </div>
        )}>
        <div className="space-y-4" dir="rtl">
          <p className="px-1 text-[13px] leading-relaxed text-ink-400">{t('intro')}</p>
          <div>
            <p className="mb-2 px-1 text-[15px] font-bold text-ink-900">{t('daysQ')}</p>
            <div className="flex gap-1.5" role="group" aria-label={t('daysLabel')}>
              {DAY_KEYS.map((dk, i) => {
                const on = days.includes(i);
                return (
                  <button key={dk} type="button" aria-pressed={on} onClick={() => setDays((v) => (on ? v.filter((x) => x !== i) : [...v, i].sort()))}
                    className={cn('flex h-11 flex-1 items-center justify-center rounded-xl text-[14px] font-extrabold', on ? 'bg-brand-600 text-white' : 'bg-[#F0F0F4] text-ink-500')}>
                    {t(dk)}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <p className="mb-2 px-1 text-[15px] font-bold text-ink-900">{t('kmQ')}</p>
            <div className="flex min-h-[50px] items-center gap-2 rounded-xl bg-[#F0F0F4] px-3">
              <input value={km} onChange={(e) => setKm(e.target.value)} inputMode="decimal" dir="ltr" placeholder="40"
                className="h-11 w-24 bg-transparent text-end text-[18px] font-extrabold text-ink-900 placeholder:text-ink-300 focus:outline-none" />
              <span className="text-sm font-bold text-ink-500">{t('kmUnit')}</span>
            </div>
            {data.suggestedWeeklyKm != null && (
              <p className="mt-1 px-1 text-[12px] text-ink-400">{t.rich('watchHint', { km: data.suggestedWeeklyKm, num: ltr })}</p>
            )}
          </div>
          <div>
            <p className="mb-2 px-1 text-[15px] font-bold text-ink-900">{t('goalHeading')}</p>
            {/* The sheet saves the whole goal, so it opens only on one that was read. Until then: wait, or try again. */}
            <button type="button" disabled={!goalRead && !goalReadError}
              onClick={() => { if (goalRead) { setGoalError(null); setGoalOpen(true); } else void mutateGoal(); }}
              className="flex w-full min-h-[56px] items-center gap-3 rounded-xl bg-[#F0F0F4] px-3 text-start disabled:opacity-60">
              <Trophy className="h-5 w-5 shrink-0 text-brand-600" />
              <span className="min-w-0 flex-1 truncate text-[14.5px] font-bold text-ink-900" dir="auto">{!goalRead && goalReadError ? t('goalUnread') : goalText || t('goalPick')}</span>
              <span className="text-[13px] font-extrabold text-brand-600">{!goalRead && goalReadError ? t('goalRetry') : goalText ? t('goalChange') : t('goalChoose')}</span>
            </button>
          </div>
          <div>
            <p className="mb-2 px-1 text-[15px] font-bold text-ink-900">{t('limitsQ')} <span className="font-normal text-ink-400">{t('optional')}</span></p>
            <textarea value={limits} onChange={(e) => setLimits(e.target.value)} rows={2} maxLength={500} placeholder={t('limitsPlaceholder')} dir="auto"
              className="w-full resize-none rounded-xl bg-[#F0F0F4] px-3 py-2.5 text-[15px] text-ink-900 placeholder:text-ink-300 focus:outline-none" />
          </div>
        </div>
      </Sheet>
      <GoalSheet open={goalOpen} onOpenChange={setGoalOpen} goal={goal} busy={goalBusy} error={goalError} athleteId={athleteId} onDone={(g) => void saveGoal(g)} />
    </>
  );
}
