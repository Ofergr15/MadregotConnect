'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronLeft, ChevronRight, MessageCircle } from 'lucide-react';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { waShareUrl } from '@/lib/academy/manage';
import { MIGRATION_STEPS, remindMissed, type MigrationStep } from '@/lib/academy/migration';
import type { MigrationBoardRow } from '@/lib/academy/migration-server';
import { BarButton, CARD, FlowOverlay, FlowScreen, initials } from './book/ui';
import { Avatar, sendJson } from './completion/shared';
import { SaveFailed } from '@/components/ui';
import { useConfirm } from '@/components/ui/ConfirmStrip';

// "מעבר האקדמיה" (migration plan, screen A): everybody moving in from the academy that existed
// before the app, and how far each has got — moved · signed in · watch · test · 4 questions ·
// first week. The stuck first. A reminder for the stuck in one tap (their own step each), the
// invite link again on WhatsApp for whoever has not opened it. The move is over when every row
// has a first week.

interface Board { rows: MigrationBoardRow[]; summary: { done: number; onTheWay: number; stuck: number } }

type T = ReturnType<typeof useTranslations<'academyMigrationBoard'>>;

const STEP_KEY = {
  moved: 'stepMoved', joined: 'stepJoined', watch: 'stepWatch', test: 'stepTest', questions: 'stepQuestions', firstWeek: 'stepFirstWeek',
} as const satisfies Record<MigrationStep, string>;

function where(r: MigrationBoardRow, t: T): { text: string; tone: 'ok' | 'info' | 'warn' | 'mute' } {
  if (r.step === 'done') return { text: t('whereDone'), tone: 'ok' };
  if (r.step === 'joined') return { text: t('whereJoined'), tone: r.stuck ? 'warn' : 'mute' };
  if (r.step === 'watch') return { text: t('whereWatch'), tone: r.stuck ? 'warn' : 'mute' };
  if (r.step === 'test') return r.owner === 'coach' ? { text: t('whereTestPending'), tone: 'info' } : { text: t('whereNoTest'), tone: r.stuck ? 'warn' : 'mute' };
  if (r.step === 'questions') return { text: t('whereQuestions'), tone: r.stuck ? 'warn' : 'mute' };
  return { text: t('whereCoachBuilding'), tone: 'info' };
}

function Track({ at }: { at: number }) {
  return (
    <div className="mt-2 flex gap-1" aria-hidden>
      {MIGRATION_STEPS.map((s, k) => (
        <span key={s} className={cn('h-1.5 flex-1 rounded-full', k < at ? 'bg-accent-600' : k === at ? 'bg-brand-600' : 'bg-page')} />
      ))}
    </div>
  );
}

export function MigrationBoard({ onClose, onSelect }: { onClose: () => void; onSelect: (athleteId: string) => void }) {
  const t = useTranslations('academyMigrationBoard');
  const ti = useTranslations('academyImportFlow');
  const { data, error, mutate } = useApi<Board>('/api/academy/migration');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [missed, setMissed] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const { ask, confirmUi } = useConfirm();
  const s = data?.summary;
  const stuckInApp = (data?.rows ?? []).filter((r) => r.stuck && ['watch', 'test', 'questions'].includes(r.step));

  /** To exactly the people this screen counted, so the number that was agreed to is the number that goes out. */
  const remind = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const r = await sendJson<{ reminded: number; athleteIds?: string[] }>('POST', '/api/academy/migration/remind', { athleteIds: stuckInApp.map((r) => r.athleteId) });
      setSent(r.reminded);
      setMissed(remindMissed(stuckInApp, r.athleteIds).map((x) => x.name));
      await mutate();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FlowOverlay label={t('title')}>
      <FlowScreen title={t('title')} leading={<BarButton onClick={onClose}><ChevronRight className="h-5 w-5" />{t('back')}</BarButton>}>
        <p className="px-1 text-[13px] leading-relaxed text-ink-400">{t('intro')}</p>
        {!data && !error && <div className="h-[120px] animate-pulse rounded-[22px] bg-white/70" aria-busy="true" />}
        {error && <p className="px-1 text-[14px] font-bold text-accent-red-ink" role="alert">{t('loadError')}</p>}

        {s && (
          <div className="grid grid-cols-3 gap-2">
            {[[t('summaryDone'), s.done, false], [t('summaryOnTheWay'), s.onTheWay, false], [t('summaryStuck'), s.stuck, true]].map(([label, n, warn]) => (
              <div key={label as string} className={cn('rounded-[18px] p-3 text-center', warn && (n as number) > 0 ? 'bg-band-3/10' : CARD)}>
                <p className={cn('text-[24px] font-black tabular-nums', warn && (n as number) > 0 ? 'text-band-3-ink' : 'text-ink-900')}>{n as number}</p>
                <p className={cn('text-xs font-bold', warn && (n as number) > 0 ? 'text-band-3-ink' : 'text-ink-400')}>{label as string}</p>
              </div>
            ))}
          </div>
        )}

        {data && data.rows.length === 0 && (
          <p className={cn(CARD, 'px-4 py-5 text-center text-sm text-ink-400')}>{t('empty')}</p>
        )}

        {data && data.rows.length > 0 && (
          <>
            <div className="flex justify-between gap-1.5 px-1 text-center text-xs font-bold text-ink-400">
              {MIGRATION_STEPS.map((st) => <span key={st}>{t(STEP_KEY[st])}</span>)}
            </div>
            <div className={cn(CARD, 'overflow-hidden divide-y divide-[#EFEFF4]')}>
              {data.rows.map((r) => {
                const w = where(r, t);
                const firstName = (r.name || '').trim().split(/\s+/)[0];
                return (
                  <div key={r.athleteId} className="px-4 py-3">
                    <button type="button" onClick={() => onSelect(r.athleteId)} className="flex w-full items-center gap-3 text-start">
                      <Avatar text={initials(r.name)} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[15px] font-semibold text-ink-900" dir="auto">{r.name}</span>
                          {r.step !== 'done' && r.daysSinceMove != null && r.owner === 'trainee' && (
                            <span className={cn('shrink-0 text-xs font-bold', r.stuck ? 'text-band-3-ink' : 'text-ink-400')}>{t('days', { n: r.daysSinceMove })}</span>
                          )}
                        </span>
                        <span className={cn('mt-1 inline-block rounded-md px-1.5 py-0.5 text-xs font-bold',
                          w.tone === 'ok' ? 'bg-accent-600/10 text-accent-900' : w.tone === 'info' ? 'bg-band-2/15 text-band-2-ink' : w.tone === 'warn' ? 'bg-band-3/10 text-band-3-ink' : 'bg-page text-ink-500')}>
                          {w.text}{r.step === 'done' && <> <Check className="inline h-3.5 w-3.5 align-[-2px]" strokeWidth={3} aria-hidden /></>}
                        </span>
                      </span>
                      <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" />
                    </button>
                    <Track at={r.at} />
                    {r.inviteUrl && (
                      <a href={waShareUrl(r.phone, t('waInvite', { name: firstName, url: r.inviteUrl }) + (r.email ? t('waEmail', { email: r.email }) : ''))}
                        target="_blank" rel="noopener noreferrer"
                        className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-pill bg-[#1FA55B]/10 px-3 text-[12.5px] font-extrabold text-[#137A41]">
                        <MessageCircle className="h-4 w-4" />{t('resendLink')}
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
            <button type="button" onClick={() => (stuckInApp.length > 1 ? ask(t('remindConfirm', { n: stuckInApp.length }), () => void remind(), t('remindSend')) : void remind())} disabled={busy || stuckInApp.length === 0}
              className="flex w-full min-h-[50px] items-center justify-center rounded-2xl bg-brand-600 text-[15px] font-extrabold text-white disabled:opacity-50">
              {sent != null ? t('reminded', { n: sent }) : stuckInApp.length === 1 ? t('remindOne', { name: (stuckInApp[0].name || '').trim().split(/\s+/)[0] }) : stuckInApp.length ? t('remindMany', { n: stuckInApp.length }) : t('noStuck')}
            </button>
            {failed && <SaveFailed text={ti('remindFailed')} className="px-1" />}
            {missed.length > 0 && <p className="px-1 text-[13px] font-bold leading-relaxed text-band-3-ink" role="status">{t('remindMissed', { names: missed.join(', ') })}</p>}
            <p className="px-1 text-[12px] leading-relaxed text-ink-400">{t('remindHint')}</p>
          </>
        )}
      </FlowScreen>
      {confirmUi}
    </FlowOverlay>
  );
}
