'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, HeartPulse } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useFeatureState } from '@/lib/features/use-feature';
import { StaffBack } from '@/components/staff/StaffBack';
import {
  TRIAGE_CHIPS, areaKey, chipCount, detailHref, splitTriage, triageBadges, triageErrorKey, triageKey,
  type TriageChip, type TriageItem, type TriagePayload,
} from '@/lib/feedback/pain-triage-view';

// ═════════════════════════════════════════════════════════════════════════════
// כלי צוות ← דיווחי כאב (TP #7, F-11): the staff triage list over GET /api/coach/pain-triage.
// State chips (counts over the whole list), the reports waiting on staff first (the
// route sorts them: new, then the runner waiting; escalated / severe / worsening first
// inside each), and each row opens the existing report detail (/coach/pain/<id>).
//
// HEALTH DATA: the screen draws only name, area, side, severity, effect, the state and
// its flags, and the report's age. The key is in swr-persist's NEVER_PERSIST list, so
// nothing of it rests on the device. Behind `web_pain_triage`: nothing is fetched while
// the flag is off.
// ═════════════════════════════════════════════════════════════════════════════

export default function PainTriagePage() {
  const t = useTranslations('staffPainTriage');
  const th = useTranslations('staffHub');
  const on = useFeatureState('web_pain_triage');
  const [chip, setChip] = useState<TriageChip>('all');
  const { data, error, isLoading } = useApi<TriagePayload>(on ? triageKey(chip) : null, { refreshInterval: 60_000, keepPreviousData: true });
  const status = (error as { status?: number } | undefined)?.status;
  const errKey = error && !data ? triageErrorKey(status) : null;

  return (
    <div className="pb-10" dir="rtl">
      <StaffBack />
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-accent-red text-white"><HeartPulse className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      </div>

      {on === null || (on && isLoading && !data) ? (
        <div data-testid="triage-loading" className="h-48 animate-pulse rounded-[16px] bg-card" />
      ) : !on || errKey === 'off' ? (
        <p role="status" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{t('off')}</p>
      ) : errKey ? (
        <p role="alert" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{errKey === 'staffOnly' ? th('staffOnly') : th('loadFailed')}</p>
      ) : data ? (
        <TriageList data={data} chip={chip} onChip={setChip} />
      ) : null}
    </div>
  );
}

function TriageList({ data, chip, onChip }: { data: TriagePayload; chip: TriageChip; onChip: (c: TriageChip) => void }) {
  const t = useTranslations('staffPainTriage');
  if (data.migrationPending) return <p className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{t('pending')}</p>;
  const { waiting, rest } = splitTriage(data.items);
  return (
    <>
      <div role="radiogroup" aria-label={t('filter')} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-3">
        {TRIAGE_CHIPS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={chip === c} data-chip={c} onClick={() => onChip(c)}
            className={cn('min-h-[44px] shrink-0 rounded-full px-3.5 text-[13.5px] font-bold',
              chip === c ? 'bg-ink-900 text-white' : c === 'needsReply' && data.counts.needsReply > 0 ? 'bg-[#FEF2F2] text-[#b91c1c]' : 'bg-card text-ink-700')}>
            {t(`chip.${c}`)} <span className="tabular-nums opacity-70">{chipCount(data.counts, c)}</span>
          </button>
        ))}
      </div>

      <p className="px-1 pb-2 text-[15px] font-bold text-ink-700">
        {data.counts.needsReply === 0 ? t('noneWaiting') : t('headline', { count: data.counts.needsReply })}
      </p>

      {data.items.length === 0 && <p className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-400">{t('empty')}</p>}
      {waiting.length > 0 && <Section title={t('waitingHeader')} items={waiting} />}
      {rest.length > 0 && <Section title={t('restHeader')} items={rest} />}
      <p className="px-1 pt-2 text-[11.5px] text-ink-400">{t('privacy')}</p>
    </>
  );
}

function Section({ title, items }: { title: string; items: TriageItem[] }) {
  return (
    <section className="mb-3">
      <p className="px-1 pb-1.5 text-[12.5px] font-extrabold text-ink-500">{title}</p>
      <ul className="overflow-hidden rounded-[16px] bg-card">
        {items.map((r) => <Row key={r.id} r={r} />)}
      </ul>
    </section>
  );
}

function Row({ r }: { r: TriageItem }) {
  const t = useTranslations('staffPainTriage');
  const ak = areaKey(r.area);
  const area = ak ? t(`area.${ak}`) : r.areaLabel;
  const side = r.side === 'left' || r.side === 'right' || r.side === 'both' ? t(`side.${r.side}`) : null;
  const effect = ['none', 'altered', 'stopped', 'cannot_run'].includes(r.effect) ? t(`effect.${r.effect}`) : null;
  const age = r.triage.ageDays === 0 ? t('ageToday') : t('ageDays', { days: r.triage.ageDays });
  return (
    <li data-report={r.id} data-state={r.triage.state} className="border-t-[0.5px] border-black/[0.07] first:border-t-0">
      <Link href={detailHref(r.id)} className="flex min-h-[60px] items-center gap-2.5 px-3 py-2.5 active:bg-page">
        <span className={cn('grid h-10 min-w-[40px] place-items-center rounded-xl text-[16px] font-black tabular-nums',
          r.severe ? 'bg-accent-red text-white' : 'bg-[#FFF1EB] text-[#C2410C]')} aria-label={t('severity', { n: r.severity })}>
          {r.severity}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <b dir="auto" className="min-w-0 truncate text-[14.5px] text-ink-900">{r.athleteName ?? t('noName')}</b>
            <span data-state-chip className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-extrabold',
              r.triage.needsReply ? 'bg-[#FEF2F2] text-[#b91c1c]' : 'bg-page text-ink-500')}>{t(`state.${r.triage.state}`)}</span>
          </span>
          <small className="block truncate text-[12.5px] text-ink-500">
            {[area, side, effect].filter(Boolean).join(' · ')}
          </small>
          <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11.5px]">
            {triageBadges(r.triage).map((b) => (
              <span key={b} data-badge={b} className="rounded-full bg-[#FEF2F2] px-1.5 py-px font-bold text-[#b91c1c]">{t(`badge.${b}`)}</span>
            ))}
            <span className="text-ink-400">{age}</span>
          </span>
        </span>
        <ChevronLeft className="h-4 w-4 shrink-0 text-ink-300" aria-hidden />
      </Link>
    </li>
  );
}
