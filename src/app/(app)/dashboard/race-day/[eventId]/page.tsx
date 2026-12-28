'use client';

import { use, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import { cn } from '@/lib/utils';
import { Spinner, LoadError } from '@/components/ui';
import { ageLabel } from '@/lib/race-live/viewer';
import type { PreflightCheck } from '@/lib/race-live/preflight';
import type { RaceDayStatus } from '@/lib/race-live/status';

// Race-day status for staff (task 241): one screen with the preflight (#323), every sharing
// runner's line (the same rules as the members' viewer), stale / finished counts and the race
// errors of the last 10 min. Staff-only: the layout gate (lib/auth/staff-pages) draws the lock,
// and both APIs answer 403 to a member on their own.

interface Preflight { ready: boolean; windowOpen: boolean; checks: PreflightCheck[] }
interface Status extends RaceDayStatus { windowOpen: boolean; checkedAt: string }

const LEVEL_CLASS: Record<PreflightCheck['level'], string> = {
  ok: 'bg-brand/10 text-brand',
  warn: 'bg-orange/15 text-band-3-ink',
  fail: 'bg-accent-red/15 text-accent-red-ink',
};

export default function RaceDayStatusPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = use(params);
  const t = useTranslations('raceDay');
  const id = encodeURIComponent(eventId);
  const pre = useApi<Preflight>(`/api/race-live/${id}/preflight`, { refreshInterval: 60_000 });
  const st = useApi<Status>(`/api/race-live/${id}/status`, { refreshInterval: 20_000 });
  const [now, setNow] = useState(() => Date.now());
  // R12: "pull now" — one race-live tick for this race (POST /api/admin/race-live/pull), only while the
  // Vercel cron flag is on (the route answers 404 otherwise, so the button is not drawn).
  const pullOn = useFeature('race_live_vercel_cron');
  const [pull, setPull] = useState<{ busy: boolean; msg: string | null }>({ busy: false, msg: null });
  async function pullNow() {
    setPull({ busy: true, msg: null });
    try {
      const res = await fetch('/api/admin/race-live/pull', {
        method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ eventId }),
      });
      const body = await res.json().catch(() => ({}));
      setPull({ busy: false, msg: res.ok ? t('pullDone', { polled: body.polled ?? 0, changed: body.changed ?? 0 }) : t('pullFailed', { code: String(body.code || res.status) }) });
      if (res.ok) { void st.mutate(); void pre.mutate(); }
    } catch {
      setPull({ busy: false, msg: t('pullFailed', { code: 'network' }) });
    }
  }
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(i); }, []);

  if (pre.error && st.error && !pre.data && !st.data) return <LoadError title={t('loadFailed')} onRetry={() => { void pre.mutate(); void st.mutate(); }} />;
  if (!pre.data && !st.data) return <div className="flex justify-center py-16"><Spinner /></div>;

  const s = st.data;
  const tiles: Array<[string, number | undefined, boolean]> = [
    [t('countRunning'), s?.counts.running, false],
    [t('countStale'), s?.counts.stale, (s?.counts.stale ?? 0) > 0],
    [t('countFinished'), s ? s.counts.finished + s.counts.gpsFinished : undefined, false],
    [t('countNotStarted'), s?.counts.notStarted, false],
  ];
  const checkedAgo = s?.checkedAt ? Math.max(0, Math.round((now - Date.parse(s.checkedAt)) / 1000)) : null;

  return (
    <div dir="rtl" className="mx-auto max-w-2xl space-y-4 px-4 pb-24 pt-2">
      <header className="flex items-end justify-between gap-3">
        <h1 className="text-[26px] font-black text-ink-900">{t('title')}</h1>
        <div className="flex items-center gap-2">
          {checkedAgo !== null && <span className="text-13 text-ink-500">{t('updated', { ago: ageLabel(checkedAgo) })}</span>}
          {pullOn && (
            <button type="button" onClick={pullNow} disabled={pull.busy}
              className="min-h-11 rounded-pill bg-brand px-4 text-13 font-bold text-white disabled:opacity-60">
              {pull.busy ? t('pulling') : t('pullNow')}
            </button>
          )}
        </div>
      </header>
      {pull.msg && <p role="status" className="text-13 text-ink-700">{pull.msg}</p>}

      <section aria-labelledby="rd-pre" className="rounded-card bg-card p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="rd-pre" className="text-[17px] font-bold text-ink-900">{t('preflight')}</h2>
          {pre.data && (
            <span className={cn('rounded-pill px-3 py-1 text-13 font-bold', pre.data.ready ? LEVEL_CLASS.ok : LEVEL_CLASS.fail)}>
              {pre.data.ready ? t('ready') : t('notReady')}
            </span>
          )}
        </div>
        {pre.error && <p className="text-13 text-ink-500">{t('loadFailed')}</p>}
        <ul className="space-y-1.5">
          {(pre.data?.checks ?? []).map((c) => (
            <li key={c.key} className="flex items-start gap-2 text-13" data-level={c.level}>
              <span className={cn('shrink-0 rounded-pill px-2 py-0.5 font-bold', LEVEL_CLASS[c.level])}>{t(`level.${c.level}`)}</span>
              <span className="font-bold text-ink-900">{t(`check.${c.key}`)}</span>
              <bdi dir="ltr" className="min-w-0 break-words text-ink-500">{c.reason}</bdi>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t('counts')} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map(([label, n, alert]) => (
          <div key={label} className={cn('rounded-card bg-card px-3 py-3 text-center', alert && 'ring-2 ring-orange')}>
            <p className="text-[24px] font-black tabular-nums text-ink-900">{n ?? '–'}</p>
            <p className="text-13 text-ink-500">{label}</p>
          </div>
        ))}
      </section>
      {s && s.counts.optedOut > 0 && <p className="text-13 text-ink-500">{t('optedOut', { count: s.counts.optedOut })}</p>}

      <section aria-labelledby="rd-err" className="rounded-card bg-card p-4">
        <h2 id="rd-err" className="mb-2 text-[17px] font-bold text-ink-900">{t('errors')}</h2>
        {s && s.errors.length === 0 && <p className="text-13 text-ink-500">{t('noErrors')}</p>}
        <ul className="space-y-1.5">
          {(s?.errors ?? []).map((e, i) => (
            <li key={`${e.source}-${e.athleteId ?? ''}-${i}`} className="text-13">
              <span className="font-bold text-accent-red-ink">{e.source === 'poller' ? t('errPoller') : t('errLiveTrack', { name: e.name ?? '' })}</span>
              {' · '}<bdi dir="ltr" className="text-ink-500">{e.message}</bdi>
              {' · '}<span className="text-ink-400">{ageLabel(Math.max(0, Math.round((now - Date.parse(e.at)) / 1000)))}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="rd-run">
        <h2 id="rd-run" className="mb-2 text-[17px] font-bold text-ink-900">{t('runners')}</h2>
        {s && s.runners.length === 0 && <p className="rounded-card bg-card px-4 py-6 text-center text-ink-500">{t('noRunners')}</p>}
        <ul className="overflow-hidden rounded-card bg-card">
          {(s?.runners ?? []).map((r) => (
            <li key={r.athleteId} className="flex min-h-[52px] items-center gap-3 border-b border-page px-4 py-2 last:border-0" data-kind={r.line.kind} data-stale={r.line.stale ? '1' : '0'}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-bold text-ink-900">{r.name}{r.bib && <span className="text-ink-400"> · #{r.bib}</span>}</p>
                <p className={cn('text-13 tabular-nums', r.line.stale ? 'text-ink-400' : 'text-ink-700')}><bdi>{r.line.text}</bdi></p>
              </div>
              {r.line.kind === 'position' && r.line.stale && (
                <span className="shrink-0 rounded-pill bg-orange/15 px-2 py-0.5 text-13 font-bold text-band-3-ink">{t('stale', { ago: ageLabel(r.line.ageSec) })}</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

