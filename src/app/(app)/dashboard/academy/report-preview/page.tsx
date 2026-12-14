'use client';

import { Suspense, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { apiHeaders } from '@/lib/api';
import { addDaysToDateStr as addDaysStr } from '@/lib/utils';
import { previewWeekStart } from '@/lib/academy/report-preview';

/**
 * The academy weekly report, previewed for staff (task 306). Dry run: GET /api/academy/report-preview
 * builds the same mail the cron sends and this page only draws it — nothing is sent from here.
 * `?weekStart=` picks another week; the API decides who may look (academy managers).
 */
interface Preview {
  weekStart: string;
  weekEnd: string;
  reportDay: number;
  recipients: { list: string[]; fallback: boolean };
  athletes: number;
  wouldSend: boolean;
  reason: 'no academy athletes' | 'no planned workouts' | null;
  subject: string | null;
  html: string | null;
}

type State = { kind: 'loading' } | { kind: 'forbidden' } | { kind: 'error' } | { kind: 'ok'; data: Preview };

const fmt = (d: string) => { const [, m, day] = d.split('-'); return `${Number(day)}.${Number(m)}`; };

function ReportPreview() {
  const t = useTranslations('academyReportPreview');
  const params = useSearchParams();
  const router = useRouter();
  const latest = previewWeekStart(null);
  const weekStart = previewWeekStart(params.get('weekStart'));
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    (async () => {
      try {
        const res = await fetch(`/api/academy/report-preview?weekStart=${weekStart}`, { headers: await apiHeaders(), cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 401 || res.status === 403) { setState({ kind: 'forbidden' }); return; }
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as Preview;
        if (!cancelled) setState({ kind: 'ok', data });
      } catch {
        if (!cancelled) setState({ kind: 'error' });
      }
    })();
    return () => { cancelled = true; };
  }, [weekStart]);

  const go = (ws: string) => router.replace(`/dashboard/academy/report-preview?weekStart=${ws}`);
  const days = t.raw('days') as string[];

  return (
    <main className="mx-auto max-w-3xl space-y-3 p-3" dir="rtl" aria-busy={state.kind === 'loading'}>
      <button type="button" onClick={() => (window.history.length > 1 ? router.back() : router.push('/dashboard/academy'))}
        className="inline-flex min-h-[44px] items-center text-[17px] text-[#007aff]">‹ {t('back')}</button>
      <h1 className="text-[22px] font-extrabold text-ink-900">{t('title')}</h1>
      <p className="rounded-xl bg-card px-3 py-2 text-[14px] text-ink-700">{t('dryRun')}</p>

      <nav aria-label={t('weekNav')} className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => go(addDaysStr(weekStart, -7))}
          className="min-h-[44px] rounded-full bg-card px-4 text-[15px] font-bold text-brand">{t('prevWeek')}</button>
        <span className="text-[15px] font-bold text-ink-900" aria-live="polite">
          {t('week', { from: fmt(weekStart), to: fmt(addDaysStr(weekStart, 6)) })}
        </span>
        <button type="button" onClick={() => go(addDaysStr(weekStart, 7))} disabled={weekStart >= latest}
          className="min-h-[44px] rounded-full bg-card px-4 text-[15px] font-bold text-brand disabled:opacity-40">{t('nextWeek')}</button>
      </nav>

      {state.kind === 'loading' && <p role="status" className="py-6 text-center text-ink-400">{t('loading')}</p>}
      {state.kind === 'forbidden' && <p role="alert" className="py-6 text-center font-bold text-ink-700">{t('forbidden')}</p>}
      {state.kind === 'error' && <p role="alert" className="py-6 text-center font-bold text-accent-red-ink">{t('loadFail')}</p>}
      {state.kind === 'ok' && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-card p-3 text-[14px]">
            <dt className="text-ink-400">{t('sendDay')}</dt>
            <dd className="text-ink-900">{days[state.data.reportDay] ?? ''}</dd>
            <dt className="text-ink-400">{t('to')}</dt>
            <dd className="break-all text-ink-900" dir="auto">
              {state.data.recipients.fallback ? t('toDefault') : state.data.recipients.list.join(', ')}
            </dd>
            <dt className="text-ink-400">{t('trainees')}</dt>
            <dd className="text-ink-900">{state.data.athletes}</dd>
            {state.data.subject && (<><dt className="text-ink-400">{t('subject')}</dt><dd className="text-ink-900">{state.data.subject}</dd></>)}
          </dl>
          {state.data.wouldSend && state.data.html ? (
            // sandbox with no permissions: the mail's HTML is drawn, never run, and its links stay inert here.
            <iframe title={t('frameTitle')} srcDoc={state.data.html} sandbox=""
              className="h-[760px] w-full rounded-2xl border-0 bg-white" />
          ) : (
            <p className="rounded-xl bg-card px-3 py-6 text-center text-ink-700">
              {state.data.reason === 'no academy athletes' ? t('skipNoTrainees') : t('skipNoPlanned')}
            </p>
          )}
        </>
      )}
    </main>
  );
}

export default function AcademyReportPreviewPage() {
  return <Suspense fallback={null}><ReportPreview /></Suspense>;
}
