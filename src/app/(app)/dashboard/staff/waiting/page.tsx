'use client';

import Link from 'next/link';
import { HeartPulse, Inbox } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { cn, memberPackName } from '@/lib/utils';
import { StaffBack } from '@/components/staff/StaffBack';
import { waitingRows, type ManagerHome } from '@/lib/admin/waiting-view';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← כלי צוות ← מחכה לך (task 250): everything waiting for a manager in one place —
// join requests, pain no coach has answered, unpaid orders — each row with the one action
// that clears it (the screen that already does that job). Below: this activity week by
// pack, ran / not yet. Data: GET /api/admin/manager-home (#248), admin / academy
// manager / super user only; anyone else gets 403 and sees no names.
// ═════════════════════════════════════════════════════════════════════════════

export default function WaitingPage() {
  const t = useTranslations('staffWaiting');
  const th = useTranslations('staffHub');
  const { data, error, isLoading } = useApi<ManagerHome>('/api/admin/manager-home', { refreshInterval: 60_000 });
  const status = (error as { status?: number } | undefined)?.status;
  // TP #7: the pain triage list (staff/pain-triage), drawn only with web_pain_triage on.
  const triage = useFeature('web_pain_triage');
  return (
    <div className="pb-10" dir="rtl">
      <StaffBack />
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-brand-600 text-white"><Inbox className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      </div>

      {triage && (
        <Link href="/dashboard/staff/pain-triage" data-testid="pain-triage-link"
          className="mb-3 flex min-h-[52px] items-center gap-2.5 rounded-[16px] bg-card px-3.5 text-[15px] font-bold text-ink-900">
          <HeartPulse className="h-5 w-5 text-accent-red" aria-hidden />{t('triageLink')}
        </Link>
      )}

      {isLoading && !data && <div data-testid="waiting-loading" className="h-48 animate-pulse rounded-[16px] bg-card" />}
      {error && !data && (
        <p role="alert" className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">
          {status === 403 || status === 401 ? th('managersOnly') : th('loadFailed')}
        </p>
      )}

      {data && (
        <>
          <p className="px-1 pb-2 text-[15px] font-bold text-ink-700">{t('headline', { count: data.waiting.total })}</p>
          <ul className="space-y-2">
            {waitingRows(data).map((r) => (
              <li key={r.kind} data-kind={r.kind} className="rounded-[16px] bg-card p-3.5">
                <div className="flex items-center gap-3">
                  <span className={cn('grid h-10 min-w-[40px] place-items-center rounded-xl px-2 text-[18px] font-black tabular-nums',
                    r.count === 0 ? 'bg-page text-ink-400' : r.urgentNames.length ? 'bg-accent-red text-white' : 'bg-[#FFF1EB] text-[#C2410C]')}>
                    {r.count}
                  </span>
                  <span className="min-w-0 flex-1">
                    <b className="block text-[15px] text-ink-900">{t(`kind_${r.kind}`)}</b>
                    <small className="block text-[12px] text-ink-400">{r.oldestDays == null ? t('none') : t('oldest', { days: r.oldestDays })}</small>
                  </span>
                  {r.count > 0 && (
                    <Link href={r.href} className="inline-flex min-h-[44px] items-center rounded-full bg-brand-600 px-4 text-[14px] font-bold text-white active:opacity-80">
                      {t(`action_${r.kind}`)}
                    </Link>
                  )}
                </div>
                {r.urgentNames.length > 0 && (
                  <p className="mt-2 rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[12.5px] leading-snug text-ink-700">
                    <b className="text-[#b91c1c]">{t('tooLong')}</b>
                    <bdi>{r.urgentNames.join(', ')}</bdi>
                  </p>
                )}
              </li>
            ))}
          </ul>

          <p className="px-1 pb-1.5 pt-5 text-[12.5px] font-extrabold text-ink-500">{t('weekHeader')}</p>
          <div className="overflow-hidden rounded-[16px] bg-card">
            {data.week.groups.map((g) => (
              <div key={g.groupId ?? 'none'} className="flex items-center gap-2.5 border-t-[0.5px] border-black/[0.07] px-3 py-2.5 first:border-t-0">
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: g.hex }} aria-hidden />
                <b dir="auto" className="min-w-0 flex-1 truncate text-[14px] text-ink-900">{g.name ? memberPackName(g.name) : th('noPack')}</b>
                <span className="text-[13px] tabular-nums text-ink-600">{t('ran', { count: g.ran })}</span>
                <span className={cn('min-w-[64px] text-start text-[13px] font-bold tabular-nums', g.notYet ? 'text-[#C2410C]' : 'text-ink-400')}>{t('notYet', { count: g.notYet })}</span>
              </div>
            ))}
            {data.week.groups.length === 0 && <p className="px-3.5 py-3.5 text-13 text-ink-400">{t('noGroups')}</p>}
          </div>
        </>
      )}
    </div>
  );
}
