'use client';

import { useState } from 'react';
import { ChevronLeft, ChevronRight, UserCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { LoadError } from '@/components/ui';
import { cn, israelToday } from '@/lib/utils';
import { StaffBack } from '@/components/staff/StaffBack';
import { AthleteLink } from '@/components/AthleteLink';
import { confirmAllBody, hhmm, markBody, rowState, shiftDate, type DayView } from '@/lib/attendance/day-view';

// ═════════════════════════════════════════════════════════════════════════════
// ניהול ← כלי צוות ← נוכחות לפי יום (task 255) over GET /api/attendance/checkins (#301):
// one day, every member who checked themselves in beside the coach's own mark, the
// unconfirmed first. "הגיע" / "לא הגיע" write the coach's mark through the existing
// PUT /api/attendance/presence; "לאשר את כולם" confirms every waiting check-in at once.
// A check-in is a claim; the coach's mark is the record. Staff only.
// ═════════════════════════════════════════════════════════════════════════════

const STATE_TONE = {
  toConfirm: 'bg-[#FFF1EB] text-[#C2410C]',
  present: 'bg-[#DCFCE7] text-[#15803d]',
  absent: 'bg-[#f1f1f3] text-ink-500',
  selfAbsent: 'bg-[#FEE2E2] text-[#b91c1c]',
} as const;

export default function AttendanceDayPage() {
  const t = useTranslations('staffAttendance');
  const th = useTranslations('staffHub');
  const today = israelToday();
  const [date, setDate] = useState(today);
  const { data, error, mutate } = useApi<DayView>(`/api/attendance/checkins?date=${date}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const status = (error as { status?: number } | undefined)?.status;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const [, m, d] = date.split('-');

  const put = async (body: unknown) => {
    setBusy(true); setErr(null);
    try {
      const res = await fetch('/api/attendance/presence', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify(body) });
      if (!res.ok) setErr(res.status === 403 || res.status === 401 ? t('err_forbidden') : t('err_failed'));
      else void mutate();
    } catch {
      setErr(t('err_failed'));
    } finally {
      setBusy(false);
    }
  };

  const all = data ? confirmAllBody(data) : null;
  return (
    <div className="pb-10" dir="rtl">
      <StaffBack />
      <div className="flex items-center gap-3 pb-3">
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] bg-[#16A34A] text-white"><UserCheck className="h-6 w-6" aria-hidden /></span>
        <h1 className="text-[28px] font-extrabold tracking-[-0.4px] text-ink-900">{t('title')}</h1>
      </div>

      <div className="flex items-center gap-1 rounded-[16px] bg-card p-1.5">
        <button type="button" aria-label={t('prev')} onClick={() => setDate(shiftDate(date, -1, today))} className="grid h-11 w-11 place-items-center rounded-xl active:bg-page">
          <ChevronRight className="h-5 w-5 text-ink-700" aria-hidden />
        </button>
        <p className="min-w-0 flex-1 text-center text-[15px] font-extrabold text-ink-900">{t('dateLabel', { dow: t(`dow_${dow}`), date: `${Number(d)}.${Number(m)}` })}</p>
        {date !== today && <button type="button" onClick={() => setDate(today)} className="min-h-[44px] px-2 text-[13px] font-bold text-brand-600">{t('today')}</button>}
        <button type="button" aria-label={t('next')} disabled={date >= today} onClick={() => setDate(shiftDate(date, 1, today))} className="grid h-11 w-11 place-items-center rounded-xl active:bg-page disabled:opacity-30">
          <ChevronLeft className="h-5 w-5 text-ink-700" aria-hidden />
        </button>
      </div>

      {error && !data && (
        status === 403 || status === 401
          ? <p role="alert" className="mt-3 rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-600">{th('staffOnly')}</p>
          : <LoadError title={th('loadFailed')} onRetry={() => { void mutate(); }} />
      )}
      {!data && !error && <div className="mt-3 h-40 animate-pulse rounded-[16px] bg-card" />}

      {data && (
        <>
          {data.migrationPending && <p className="mt-3 rounded-[12px] bg-[#FEF3C7] px-3 py-2 text-[13px] text-ink-700">{t('pending')}</p>}
          <div className="flex items-center gap-2 px-1 pb-2 pt-3">
            <p className="min-w-0 flex-1 text-[14px] font-bold text-ink-700">{t('summary', { checkedIn: data.checkedIn, needs: data.needsConfirm })}</p>
            {all && (
              <button type="button" disabled={busy} onClick={() => put(all)} className="min-h-[44px] rounded-full bg-brand-600 px-4 text-[13.5px] font-bold text-white disabled:opacity-40">
                {t('confirmAll', { n: all.marks.length })}
              </button>
            )}
          </div>
          {err && <p role="alert" className="mb-2 rounded-[12px] bg-[#FEF2F2] px-3 py-2 text-[13px] text-[#b91c1c]">{err}</p>}
          {data.rows.length === 0 ? <p className="rounded-[16px] bg-card px-4 py-4 text-[14px] text-ink-500">{t('empty')}</p> : (
            <ul className="overflow-hidden rounded-[16px] bg-card">
              {data.rows.map((r) => {
                const st = rowState(r);
                const time = r.selfCheckedInAt ? hhmm(r.selfCheckedInAt) : '';
                return (
                  <li key={r.athleteId} data-athlete={r.athleteId} data-state={st} className="flex flex-wrap items-center gap-2 border-t-[0.5px] border-black/[0.07] px-3 py-2.5 first:border-t-0">
                    <span className="min-w-0 flex-1">
                      <AthleteLink athleteId={r.athleteId} name={r.name ?? undefined} className="block truncate text-[14px] font-bold text-ink-900">{r.name || '—'}</AthleteLink>
                      <span className={cn('mt-0.5 inline-block rounded-full px-2 py-0.5 text-[11.5px] font-bold', STATE_TONE[st])}>
                        {st === 'toConfirm' ? t('st_toConfirm', { time }) : st === 'selfAbsent' ? t('st_selfAbsent', { time }) : t(`st_${st}`)}
                        {st === 'present' && time ? ` · ${t('selfAt', { time })}` : ''}
                      </span>
                    </span>
                    {r.coachMark !== true && (
                      <button type="button" disabled={busy} onClick={() => put(markBody(data, r.athleteId, true))} className="min-h-[44px] rounded-full bg-[#16A34A] px-3.5 text-[13px] font-bold text-white disabled:opacity-40">{t('confirm')}</button>
                    )}
                    {r.coachMark !== false && (
                      <button type="button" disabled={busy} onClick={() => put(markBody(data, r.athleteId, false))} className="min-h-[44px] rounded-full bg-page px-3.5 text-[13px] font-bold text-ink-700 disabled:opacity-40">{t('absent')}</button>
                    )}
                    {r.coachMark !== null && (
                      <button type="button" disabled={busy} onClick={() => put(markBody(data, r.athleteId, null))} className="min-h-[44px] px-2 text-[12.5px] text-ink-500 disabled:opacity-40">{t('undo')}</button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
