'use client';

import { use, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Spinner, LoadError } from '@/components/ui';
import { FeedAvatar } from '@/components/FeedAvatar';
import { formatClock } from '@/lib/race-live/core';
import { boardPhase, resultsOrder, viewerLine, type ViewerLine, type ViewerRunnerInput } from '@/lib/race-live/viewer';
import { boardFreshness, staleDetail } from '@/lib/race-live/viewerStale';
import { ageParts, connection, pointKey, rowUpdatedAt } from '@/lib/race-live/viewerPolish';

// Live tracking viewer (web, night task 61). Reads the same board as the native app
// (GET /api/race-live/[eventId] — member-gated, race_live flag, opted-out runners absent)
// and degrades row by row: no GPS → last split; a position older than 3 min is shown
// as stale with its age instead of pretending to be live (lib/race-live/viewer.ts), with the
// last official split under it, and a board-wide "updated X ago" once every position is stale
// (viewerStale.ts, task 147). Task 242: Hebrew + English (messages/raceLive), every row on the
// course says how fresh it is, and an offline banner keeps the last answer on screen.

interface BoardRunner extends ViewerRunnerInput {
  athleteId: string;
  name: string;
  avatarUrl: string | null;
  bib: string | null;
  isSelf: boolean;
  lastSplitAt?: string | null;
}
interface Board { enabled: boolean; runners?: BoardRunner[]; active?: boolean; updatedAt?: string | null; windowEnd?: string | null }

function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  return online;
}

export default function RaceLiveViewerPage({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = use(params);
  const t = useTranslations('raceLive');
  // Re-render every 15 s so "stale" flips on time even between polls.
  const [now, setNow] = useState(() => Date.now());
  const [frozen, setFrozen] = useState(false);
  // After the race window (+ grace) the results freeze: no more polling (task 82).
  const { data, error, mutate } = useApi<Board>(`/api/race-live/${encodeURIComponent(eventId)}`, { refreshInterval: frozen ? 0 : 30_000 });
  const online = useBrowserOnline();
  // When the page last got an answer — the offline banner says how old the board on screen is.
  const lastOk = useRef<number | null>(null);
  useEffect(() => { if (data) lastOk.current = Date.now(); }, [data]);
  useEffect(() => { if (data?.windowEnd && boardPhase(now, data.windowEnd) === 'results') setFrozen(true); }, [data?.windowEnd, now]);
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(i); }, []);

  const ago = (sec: number) => { const a = ageParts(sec); return t(`ago.${a.unit}`, { n: a.n }); };
  const point = (p: string) => { const k = pointKey(p); return 'word' in k ? t(`point.${k.word}`) : k.code; };
  const lineText = (line: ViewerLine, r: BoardRunner): string => {
    switch (line.kind) {
      case 'finished': return t('line.finished', { clock: formatClock(r.lastSec ?? 0) });
      case 'gps_finished': return r.position?.elapsedSec != null ? t('line.gpsFinishedAt', { clock: formatClock(r.position.elapsedSec) }) : t('line.gpsFinished');
      case 'position': {
        const km = ((r.position?.distanceM ?? 0) / 1000).toFixed(1);
        return r.position?.elapsedSec != null ? t('line.positionAt', { km, clock: formatClock(r.position.elapsedSec) }) : t('line.position', { km });
      }
      case 'last_split': return t('line.split', { point: point(r.lastPoint ?? ''), clock: formatClock(r.lastSec ?? 0) });
      default: return t('line.notStarted');
    }
  };

  const conn = connection({ browserOnline: online, fetchFailed: !!error, hasData: !!data });
  const banner = conn !== 'online' && (
    <p role="status" className="rounded-card bg-ink-900 px-4 py-2 text-13 font-bold text-white" data-testid="offline-banner" data-conn={conn}>
      {conn === 'offline' ? t('offline') : t('failing')}
      {lastOk.current != null && <> · {t('updated', { ago: ago(Math.round((now - lastOk.current) / 1000)) })}</>}
    </p>
  );

  if (error && !data) return <div className="mx-auto max-w-lg space-y-3 px-4 pt-4">{banner}<LoadError title={t('loadFailed')} onRetry={() => { void mutate(); }} /></div>;
  if (!data) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (!data.enabled) return <p className="p-6 text-center text-ink-500">{t('notOpen')}</p>;

  const runners = frozen ? resultsOrder(data.runners ?? []) : (data.runners ?? []);
  // Nobody has posted for > 3 min: say when the board last heard from anyone (task 147).
  const fresh = frozen ? { stale: false, ageSec: null } : boardFreshness(runners, now);
  return (
    <div className="mx-auto max-w-lg space-y-3 px-4 pb-[calc(6rem+env(safe-area-inset-bottom))] pt-2">
      <header className="sticky top-0 z-10 -mx-4 flex items-end justify-between bg-page/95 px-4 py-2 backdrop-blur">
        <h1 className="text-[26px] font-black text-ink-900">{frozen ? t('results') : t('title')}</h1>
        {!data.active && !frozen && <span className="rounded-pill bg-card px-3 py-1 text-13 font-bold text-ink-500">{t('inactive')}</span>}
      </header>
      {banner}
      {fresh.stale && fresh.ageSec != null && (
        <p className="rounded-card bg-band-3/10 px-4 py-2 text-13 font-bold text-band-3-ink" data-testid="board-stale">{t('boardStale', { ago: ago(fresh.ageSec) })}</p>
      )}
      {runners.length === 0 && <p className="rounded-card bg-card px-4 py-6 text-center text-ink-500">{t('noRunners')}</p>}
      <ul className="overflow-hidden rounded-card bg-card">
        {runners.map((r) => {
          const line = viewerLine(r, now, { frozen });
          const stale = staleDetail(r, line);
          const at = frozen ? null : rowUpdatedAt(r);
          return (
            <li key={r.athleteId} className="flex min-h-[60px] items-center gap-3 border-b border-page px-4 py-2 last:border-0" data-kind={line.kind} data-stale={line.stale ? '1' : '0'}>
              <FeedAvatar name={r.name} url={r.avatarUrl} className="h-9 w-9 shrink-0 text-xs" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-bold text-ink-900">{r.name}{r.isSelf && <span className="text-ink-400"> · {t('me')}</span>}</p>
                <p className={cn('text-13 tabular-nums', line.stale ? 'text-ink-400' : 'text-ink-700')}>
                  <bdi>{lineText(line, r)}</bdi>
                  {stale && <span className="ms-1 font-bold text-band-3-ink">· {t('notUpdated')}</span>}
                </p>
                {stale?.lastSplit && r.lastPoint && (
                  <p className="text-13 tabular-nums text-ink-700" data-testid="stale-split">{t('lastPoint')} <bdi>{t('line.split', { point: point(r.lastPoint), clock: formatClock(r.lastSec ?? 0) })}</bdi></p>
                )}
                {at != null && (
                  <p className={cn('text-[12px]', stale ? 'font-bold text-band-3-ink' : 'text-ink-500')} data-testid="row-updated">
                    {t('updated', { ago: ago(Math.round((now - at) / 1000)) })}
                  </p>
                )}
              </div>
              {!frozen && r.predictedSec != null && line.kind !== 'finished' && line.kind !== 'gps_finished' && (
                <span className="shrink-0 text-13 font-bold text-brand tabular-nums" title={t('predicted')}>
                  {/* The title alone left a bare clock time for a screen reader (task 262). */}
                  <span className="sr-only">{t('predicted')} </span><bdi dir="ltr">{formatClock(r.predictedSec)}</bdi>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
