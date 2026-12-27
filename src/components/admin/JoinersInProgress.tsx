'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { reminderWent } from '@/lib/onboarding/approve-mail';
import { cn } from '@/lib/utils';
import { Spinner } from '@/components/ui';
import { AthleteLink } from '@/components/AthleteLink';
import type { InProgressBoard, InProgressPerson, WorldList } from '@/lib/onboarding/in-progress';

// Owner 13.12 F2 (joiners_in_progress): the list behind the "on the way in" count on
// /dashboard/onboarding-funnel — everyone, by step, each with the stage's reminder (once a day).
// Adults and youth are separate lists and a reminder is always one person (U21 closed world).

export const IN_PROGRESS_URL = '/api/admin/joiners/in-progress';

/** The tile at the top: the count, and the button that opens the list. */
export function useInProgressBoard(on: boolean) {
  return useApi<InProgressBoard & { at: string }>(on ? IN_PROGRESS_URL : null);
}

export function JoinersInProgressList({ board, dur, onSent }: {
  board: InProgressBoard;
  dur: (h: number | null) => string;
  onSent: () => void;
}) {
  const t = useTranslations('onbFunnel.ip');
  if (board.total === 0) return <p className="py-6 text-center text-sm text-ink-500">{t('empty')}</p>;
  return (
    <div className="space-y-4" data-testid="joiners-in-progress">
      {board.lists.map((l) => <WorldSection key={l.world} list={l} many={board.lists.length > 1} dur={dur} onSent={onSent} />)}
    </div>
  );
}

function WorldSection({ list, many, dur, onSent }: { list: WorldList; many: boolean; dur: (h: number | null) => string; onSent: () => void }) {
  const t = useTranslations('onbFunnel.ip');
  return (
    <section data-world={list.world}>
      {many && <h3 className="mb-1 text-sm font-bold text-ink-700">{t(`world.${list.world}`)} · {list.total}</h3>}
      {list.steps.filter((s) => s.count > 0).map((s) => (
        <div key={s.step} className="mt-2">
          <p className="text-13 font-bold text-ink-500">
            {t(`step.${s.step}`)} · {s.count}{s.stuck > 0 && <span className="text-accent-red-ink"> · {t('stuckN', { n: s.stuck })}</span>}
          </p>
          {s.people.map((p) => <Row key={p.key} p={p} dur={dur} onSent={onSent} />)}
        </div>
      ))}
    </section>
  );
}

function Row({ p, dur, onSent }: { p: InProgressPerson; dur: (h: number | null) => string; onSent: () => void }) {
  const t = useTranslations('onbFunnel.ip');
  const stage = useTranslations('onbFunnel.j.club');
  const [state, setState] = useState<'busy' | 'ok' | 'limited' | 'fail' | null>(null);
  // Tried here and it did not go: today's one reminder may be spent all the same, so a later "limited" is not "reminded".
  const [missed, setMissed] = useState(false);
  const remind = async () => {
    setState('busy');
    try {
      const res = await fetch('/api/admin/joiners/remind', { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify({ key: p.key }) });
      if (res.ok && !reminderWent(await res.json().catch(() => null))) { setMissed(true); setState('fail'); return; }
      setState(res.ok ? 'ok' : res.status === 429 && !missed ? 'limited' : 'fail');
      if (res.ok) setMissed(false);
      if (res.ok) onSent();
    } catch { setState('fail'); }
  };
  const sentToday = !missed && (p.remindedToday || state === 'ok' || state === 'limited');
  return (
    <div className="flex items-center gap-3 border-t border-page py-2.5 first:border-t-0">
      <div className="min-w-0 flex-1">
        {p.athleteId
          ? <AthleteLink athleteId={p.athleteId} name={p.name} className="font-bold text-ink-700"><span dir="auto">{p.name}</span></AthleteLink>
          : <b className="text-ink-700" dir="auto">{p.name}</b>}
        {p.stuck && <span className="ms-1.5 rounded-pill bg-accent-red/10 px-2 py-0.5 text-2xs font-bold text-accent-red-ink">{t('stuck')}</span>}
        <p className="text-13 text-ink-500">{t('line', { stage: stage(p.stage as never), wait: dur(p.waitingHours) })}</p>
        {state === 'fail' && <p className="text-2xs font-bold text-accent-red-ink">{t('failed')}</p>}
      </div>
      {p.reminder === null ? (
        <span className="shrink-0 text-2xs font-semibold text-ink-400">{t('staffStep')}</span>
      ) : sentToday ? (
        <span className="shrink-0 text-2xs font-bold text-accent-900">✓ {t('sentToday')}</span>
      ) : (
        <button type="button" disabled={state === 'busy'} onClick={remind}
          className={cn('inline-flex shrink-0 rounded-xl bg-brand-600 px-3 py-2 text-13 font-bold text-white disabled:opacity-60')}>
          {state === 'busy' ? <Spinner size={14} /> : t(p.reminder === 'join_link' ? 'remindLink' : 'remind')}
        </button>
      )}
    </div>
  );
}
