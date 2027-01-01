'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { apiHeaders } from '@/lib/api';
import { BackNav, Button, Card, EmptyState, LoadError, LoadingBlock, SaveFailed } from '@/components/ui';
import { TRENDS, type Trend } from '@/lib/feedback/pain';

interface Report {
  id: string; athleteId: string; area: string; areaLabel: string; severity: number; note: string | null;
  status: 'open' | 'resolved' | 'withdrawn'; createdAt: string;
  checkins: Array<{ id: string; trend: Trend; createdAt: string }>;
  messages: Array<{ id: string; body: string; createdAt: string; fromStaff: boolean; senderName: string | null }>;
}

/**
 * A runner's own pain report on the website: what they wrote, what the coach answered, and "how is it now?".
 * Read with a plain fetch and never through useApi: that cache rests on the phone (lib/swr-persist.ts), and this is health.
 * The server decides who may read and who may answer; the question is only drawn for whoever wrote the report.
 */
export function OwnPainReport({ id, askFirst = false }: { id: string; askFirst?: boolean }) {
  const t = useTranslations('ownPain');
  const locale = useLocale();
  const [report, setReport] = useState<Report | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed' | 'none'>('loading');
  const [sending, setSending] = useState<Trend | null>(null);
  const [sent, setSent] = useState<Trend | null>(null);
  const [notSaved, setNotSaved] = useState(false);
  const [me, setMe] = useState<string | null>(null);
  const url = `/api/pain-reports/${encodeURIComponent(id)}`;

  const load = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch(url, { headers: await apiHeaders() });
      if (res.status === 403 || res.status === 404) { setState('none'); return; }
      const body = res.ok ? await res.json() : null;
      if (!body?.report) { setState('failed'); return; }
      setReport(body.report); setState('ready');
    } catch { setState('failed'); }
  }, [url]);
  useEffect(() => { setMe(localStorage.getItem('athlete_id')); void load(); }, [load]);

  const answer = async (trend: Trend) => {
    setSending(trend); setNotSaved(false);
    try {
      const res = await fetch(`${url}/checkin`, {
        method: 'POST', headers: { ...(await apiHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ trend }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setSent(trend);
      if (trend === 'gone') setReport((r) => (r ? { ...r, status: 'resolved' } : r));
    } catch { setNotSaved(true); } finally { setSending(null); }
  };

  const day = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'Asia/Jerusalem' });
  const mine = !!report && report.athleteId === me;

  const question = report && mine && (report.status === 'open' || sent) ? (
    <Card key="ask">
      {sent ? <p role="status" className="text-sm text-ink-700">{t(sent === 'gone' ? 'thanksGone' : 'thanks')}</p> : (
        <>
          <h2 className="text-base font-bold text-ink-900">{t('ask')}</h2>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {TRENDS.map((x) => (
              <Button key={x} variant="secondary" disabled={!!sending} aria-busy={sending === x} onClick={() => void answer(x)}>{t(`trend_${x}`)}</Button>
            ))}
          </div>
          {notSaved && <SaveFailed className="mt-3" />}
        </>
      )}
    </Card>
  ) : null;

  const answers = report ? (
    <Card key="answers">
      <h2 className="text-base font-bold text-ink-900">{t('answers')}</h2>
      {report.messages.length === 0 && <p className="mt-2 text-sm text-ink-500">{t('noAnswer')}</p>}
      <ul className="mt-2 space-y-3">
        {report.messages.map((m) => (
          <li key={m.id}>
            <p className="text-xs text-ink-500"><bdi>{m.senderName ?? t('coach')}</bdi> · {day(m.createdAt)}</p>
            <p dir="auto" className="mt-0.5 whitespace-pre-wrap break-words text-sm text-ink-900">{m.body}</p>
          </li>
        ))}
      </ul>
    </Card>
  ) : null;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <BackNav label={t('back')} href="/dashboard/notifications" />
      <h1 className="text-xl font-bold text-ink-900">{t('title')}</h1>
      {state === 'loading' && <LoadingBlock />}
      {state === 'failed' && <LoadError onRetry={() => void load()} />}
      {state === 'none' && <EmptyState title={t('none')} />}
      {state === 'ready' && report && (
        <>
          <Card>
            <p className="text-base font-bold text-ink-900">{locale === 'he' ? report.areaLabel : report.area.replace(/_/g, ' ')}</p>
            <p className="mt-1 text-sm text-ink-500">{t('facts', { date: day(report.createdAt), severity: report.severity })}</p>
            {report.note && <p dir="auto" className="mt-2 whitespace-pre-wrap break-words text-sm text-ink-700">{report.note}</p>}
            {report.status !== 'open' && !sent && <p className="mt-2 text-sm text-ink-500">{t('closed')}</p>}
          </Card>
          {askFirst ? [question, answers] : [answers, question]}
        </>
      )}
    </div>
  );
}
