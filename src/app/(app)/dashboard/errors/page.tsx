'use client';

import { Bug } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { TopError } from '@/lib/observability/error-groups';
import type { StatusReport } from '@/lib/status/collect';
import { StravaCheck } from '@/components/admin/StravaCheck';
import { BackNav } from '@/components/ui';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← שגיאות השרת (task 261): the server's errors of the last 7 days, grouped by
// shape (lib/observability/error-groups.ts, migration 397) — most frequent first, a bar
// per day, "חדש" for a group that started this week. A row is an error's shape only:
// ids, numbers and quoted text were replaced before anything was stored.
// ═════════════════════════════════════════════════════════════════════════════

interface ErrorsResponse { ready: boolean; days: string[]; total: number; groups: TopError[] }

const when = (iso: string) => new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
const dayLabel = (d: string) => `${Number(d.slice(8, 10))}.${Number(d.slice(5, 7))}`;

function DayBars({ byDay, days }: { byDay: number[]; days: string[] }) {
  const max = Math.max(1, ...byDay);
  return (
    <span className="flex h-6 items-end gap-[3px]" dir="ltr" role="img" aria-label={byDay.map((n, i) => `${dayLabel(days[i] ?? '')}: ${n}`).join(', ')}>
      {byDay.map((n, i) => (
        <i key={i} className={cn('block w-[6px] rounded-sm', n ? 'bg-[#FF5315]' : 'bg-[#e5e7eb]')} style={{ height: `${n ? Math.max(15, (n / max) * 100) : 12}%` }} />
      ))}
    </span>
  );
}

export default function ServerErrorsPage() {
  const t = useTranslations('serverErrors');
  const { data } = useApi<ErrorsResponse>('/api/admin/errors?days=7', { refreshInterval: 120_000 });
  const { data: status } = useApi<Pick<StatusReport, 'stravaNotifications' | 'queues'>>('/api/admin/status');
  const groups = data?.groups ?? [];
  const fresh = groups.filter((g) => g.isNew).length;
  return (
    <div className="pb-10" dir="rtl">
      <BackNav label={t('back')} href="/dashboard/coach-tools" />
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-[#1D1E26] text-white"><Bug className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      </div>
      {status?.stravaNotifications?.state === 'silent' && (
        <p role="status" className="mb-3 rounded-[16px] bg-card px-4 py-3 text-[14px] font-bold text-ink-900">{t('stravaSilent')}</p>
      )}
      {!!status?.queues?.planPublishLate && (
        <p role="status" className="mb-3 rounded-[16px] bg-card px-4 py-3 text-[14px] font-bold text-ink-900">{t('planLate', { count: status.queues.planPublishLate })}</p>
      )}
      {/* The errors answer is admins' only, so having it is what shows the check. */}
      {data && <StravaCheck />}
      {!data && <div className="h-48 animate-pulse rounded-[16px] bg-card" />}
      {data && !data.ready && (
        <p className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{t('waiting')}</p>
      )}
      {data?.ready && (
        <>
          <section className="rounded-[16px] bg-card p-3.5">
            <p className="text-[12.5px] font-bold text-ink-500">{t('window')}</p>
            <p className="text-[40px] font-black leading-tight tracking-[-1px] text-ink-900">
              <bdi dir="ltr">{data.total}</bdi> <span className="text-[15px] font-bold text-ink-500">{t('summary', { groups: groups.length })}</span>
            </p>
            {fresh > 0 && <p className="mt-1 text-[13px] font-bold text-[#b91c1c]">{t('fresh', { count: fresh })}</p>}
            <p className="mt-1 text-[12px] text-ink-400">{t('privacy')}</p>
          </section>

          <p className="px-1 pb-1.5 pt-4 text-[12.5px] font-extrabold text-ink-500">{t('top')}</p>
          <ul className="overflow-hidden rounded-[16px] bg-card">
            {groups.map((g) => (
              <li key={g.fingerprint} className="flex items-start gap-2.5 border-t-[0.5px] border-black/[0.07] px-3 py-2.5 first:border-t-0">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <b dir="ltr" className="truncate text-[14px] text-ink-900">{g.source}</b>
                    {g.isNew && <span className="shrink-0 rounded-full bg-[#FEE2E2] px-2 py-0.5 text-[11px] font-extrabold text-[#b91c1c]">{t('new')}</span>}
                  </span>
                  <small dir="ltr" className="block break-words text-start text-[12px] text-ink-600">{g.errorName}{g.message ? `: ${g.message}` : ''}</small>
                  <small className="block text-[11.5px] text-ink-400">{t('lastSeen', { when: when(g.lastSeen) })}{g.sampleRequestId ? <> · <bdi dir="ltr">{g.sampleRequestId}</bdi></> : null}</small>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <b className="text-[16px] font-black tabular-nums text-ink-900"><bdi dir="ltr">{g.total}</bdi></b>
                  <DayBars byDay={g.byDay} days={data.days} />
                </span>
              </li>
            ))}
            {groups.length === 0 && <li className="px-3.5 py-3.5 text-13 text-ink-400">{t('empty')}</li>}
          </ul>
        </>
      )}
    </div>
  );
}
