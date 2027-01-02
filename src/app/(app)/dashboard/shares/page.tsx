'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { FeedAvatar } from '@/components/FeedAvatar';
import { BackNav, Button, Card, EmptyState, LoadError, SaveFailed, SegmentedControl, SkeletonList } from '@/components/ui';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { cn, israelToday } from '@/lib/utils';
import type { ShareOut } from '@/lib/workout-shares/model';

type Box = 'incoming' | 'outgoing';
interface List { shares: ShareOut[] }

/** Workouts people sent to each other (api/workout-shares): what the "shared a workout with you" push and its answer open. */
export default function SharesPage() {
  return <Suspense fallback={<SkeletonList />}><Shares /></Suspense>;
}

function Shares() {
  const t = useTranslations('workoutShares');
  const focus = useSearchParams()?.get('share') ?? null;
  const [picked, setPicked] = useState<Box | null>(null);
  const incoming = useApi<List>('/api/workout-shares?box=incoming');
  const outgoing = useApi<List>('/api/workout-shares?box=outgoing');
  // The push about an answer carries a share the reader sent, so it opens on that side.
  const box: Box = picked ?? (focus && outgoing.data?.shares.some((s) => s.id === focus) ? 'outgoing' : 'incoming');
  const { data, error, mutate } = box === 'incoming' ? incoming : outgoing;
  const off = (error as { status?: number } | undefined)?.status === 404;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <BackNav label={t('back')} href="/dashboard/notifications" />
      <h1 className="text-xl font-bold text-ink-900">{t('title')}</h1>
      {off ? <EmptyState title={t('off')} /> : (
        <>
          <SegmentedControl<Box> value={box} onChange={setPicked} options={[{ value: 'incoming', label: t('incoming') }, { value: 'outgoing', label: t('outgoing') }]} />
          {error && !data ? <LoadError onRetry={() => void mutate()} />
            : !data ? <SkeletonList />
              : data.shares.length === 0 ? <EmptyState title={t(box === 'incoming' ? 'emptyIncoming' : 'emptyOutgoing')} />
                : data.shares.map((s) => <ShareCard key={s.id} share={s} box={box} focused={s.id === focus} onAnswered={() => void mutate()} />)}
        </>
      )}
    </div>
  );
}

async function respond(id: string, action: 'seen' | 'join' | 'decline') {
  const res = await fetch(`/api/workout-shares/${id}/respond`, {
    method: 'POST', headers: { ...(await apiHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
  });
  if (!res.ok) throw new Error(String(res.status));
}

function ShareCard({ share: s, box, focused, onAnswered }: { share: ShareOut; box: Box; focused: boolean; onAnswered: () => void }) {
  const t = useTranslations('workoutShares');
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const date = s.planDay ? planDayKey(s.planDay.weekStart, s.planDay.day) : null;

  useEffect(() => { if (focused) ref.current?.scrollIntoView?.({ block: 'center' }); }, [focused]);
  // Only the one that was opened counts as seen, not everything on the list.
  const unseen = box === 'incoming' && focused && !s.myStatus;
  useEffect(() => { if (unseen) respond(s.id, 'seen').catch(() => {}); }, [unseen, s.id]);

  const answer = async (action: 'join' | 'decline') => {
    setBusy(true); setFailed(false);
    try { await respond(s.id, action); onAnswered(); } catch { setFailed(true); } finally { setBusy(false); }
  };

  // A run that was already run, or a day that has passed, has nothing to join.
  const canAnswer = box === 'incoming' && !!date && date >= israelToday();
  return (
    <div ref={ref}>
      <Card className={cn(focused && 'ring-2 ring-ink-900')}>
        {box === 'incoming' && (
          <div className="mb-3 flex items-center gap-2">
            <FeedAvatar name={s.from.name ?? ''} url={s.from.avatarUrl} className="h-8 w-8" px={32} />
            <p className="text-sm text-ink-700"><bdi>{s.from.name ?? t('member')}</bdi></p>
          </div>
        )}
        <p dir="auto" className="text-base font-bold text-ink-900">{s.workout?.title ?? t('unknown')}</p>
        <p className="mt-0.5 text-sm text-ink-500">
          {[date && new Date(`${date}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }), s.workout?.sub].filter(Boolean).join(' · ')}
        </p>
        {s.message && <p dir="auto" className="mt-2 whitespace-pre-wrap break-words text-sm text-ink-700">{s.message}</p>}
        {s.activityId && (
          <Link href={`/dashboard/activities/${s.activityId}`} className="mt-3 inline-flex min-h-[44px] items-center text-sm font-bold text-ink-900 underline">{t('openRun')}</Link>
        )}
        {canAnswer && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button disabled={busy} variant={s.myStatus === 'declined' ? 'secondary' : 'primary'} aria-pressed={s.myStatus === 'joined'} onClick={() => void answer('join')}>{t(s.myStatus === 'joined' ? 'joined' : 'join')}</Button>
            <Button disabled={busy} variant={s.myStatus === 'declined' ? 'primary' : 'secondary'} aria-pressed={s.myStatus === 'declined'} onClick={() => void answer('decline')}>{t(s.myStatus === 'declined' ? 'declined' : 'decline')}</Button>
          </div>
        )}
        {failed && <SaveFailed className="mt-3" />}
        {box === 'outgoing' && s.counts && <p className="mt-3 text-sm text-ink-700">{t('counts', { joined: s.counts.joined, declined: s.counts.declined })}</p>}
      </Card>
    </div>
  );
}
