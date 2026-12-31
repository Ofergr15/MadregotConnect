'use client';

// The runner card — the one every coach tab opens (mockup "כרטיס רץ"). It reads the same
// three answers the tabs already hold (SWR-keyed, so opening it costs no request): the member
// row (/api/admin/people), the weekly volume (/api/coach/volume) and the feedback list.

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Watch, Smartphone, Footprints, MessageSquare, UserRound } from 'lucide-react';
import { cn, israelToday } from '@/lib/utils';
import { teammateHref } from '@/lib/athletes/profile-link';
import { PartialNote } from '@/components/ui';
import { Columns } from '@/components/club-numbers/charts';
import { packLabel, shortDay, waitingFeedback } from '@/lib/coach-space/model';
import { Avatar, B, painIds, useFeedback, usePeople, useVolume } from './shared';
import { RunnerMessage } from './RunnerMessage';

function daysAgo(day: string | null, today: string): number | null {
  if (!day) return null;
  return Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${day.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
}

const b = (chunks: React.ReactNode) => <B>{chunks}</B>;

function Line({ icon, tint, label, value, bad }: { icon: React.ReactNode; tint: string; label: string; value: React.ReactNode; bad?: boolean }) {
  return (
    <div className="flex min-h-[48px] items-center gap-3 px-3.5">
      <span className={cn('grid h-[30px] w-[30px] shrink-0 place-items-center rounded-lg text-white', tint)}>{icon}</span>
      <span className="flex-1 text-[15px] text-ink-700">{label}</span>
      <span className={cn('text-end text-[14.5px]', bad ? 'font-semibold text-accent-red' : 'text-ink-500')}>{value}</span>
    </div>
  );
}

export function RunnerCard({ athleteId }: { athleteId: string }) {
  const t = useTranslations('coachSpaceRunnerCard');
  const people = usePeople();
  const volume = useVolume();
  const feedback = useFeedback();
  const today = people.data?.today ?? israelToday();
  const p = people.data?.people.find((x) => x.id === athleteId);
  if (!p) return <p className="py-10 text-center text-sm text-ink-400">{t('loading')}</p>;

  const v = volume.data?.athletes.find((r) => r.athleteId === athleteId);
  const weeks = volume.data?.weeks ?? [];
  const series = v?.series ?? weeks.map(() => 0);
  const mine = (feedback.data?.items ?? []).filter((i) => i.athleteId === athleteId);
  const waiting = waitingFeedback(mine);
  const run = daysAgo(p.lastRunDay, today);
  const seen = daysAgo(p.lastSeenAt, today);
  const profile = teammateHref(p.id);
  const tags = [packLabel(p.groupName), p.isAcademy ? t('academy') : null].filter(Boolean).join(' · ');
  const ago = (n: number | null): string => {
    if (n === null) return '—';
    if (n <= 0) return t('today');
    if (n === 1) return t('yesterday');
    return t('daysAgo', { n });
  };

  return (
    <div className="pb-4">
      <div className="text-center">
        <span className="mx-auto block w-fit"><Avatar person={p} size={84} /></span>
        <p className="mt-2 text-[23px] font-black text-ink-900" dir="auto">{p.name}</p>
        {tags && <p className="text-sm text-ink-400" dir="auto">{tags}</p>}
      </div>

      <div className="mt-4 divide-y divide-page overflow-hidden rounded-2xl bg-card">
        <Line icon={<Watch className="h-4 w-4" />} tint="bg-accent-900" label={t('watch')}
          value={p.source === 'garmin' ? t('garminConnected') : p.source === 'strava' ? t('stravaConnected') : t('notConnected')} bad={!p.source} />
        <Line icon={<Smartphone className="h-4 w-4" />} tint="bg-brand-600" label={t('app')}
          value={seen === null ? t('neverOpened') : seen > 7 ? t('notOpenedSince', { day: shortDay(p.lastSeenAt!) }) : ago(seen)} bad={seen === null || seen > 7} />
        <Line icon={<Footprints className="h-4 w-4" />} tint="bg-[#ff9500]" label={t('lastRun')} value={ago(run)} bad={run === null || run > 7} />
      </div>

      <div className="mt-3 rounded-2xl bg-card p-3.5">
        <div className="mb-2 flex items-baseline justify-between">
          <b className="text-[14px] font-extrabold text-ink-900">{t('thisWeek')}</b>
          <span className="text-[13px] text-ink-500">{t.rich('weekTotals', { b, km: v?.thisWeekKm ?? 0, runs: v?.thisWeekRuns ?? 0 })}</span>
        </div>
        <Columns values={series} labels={weeks.map((w) => shortDay(w))} height={104} hi={[series.length - 1]} showValues={[series.length - 1]} />
        <p className="mt-1.5 text-[12px] text-ink-400">
          {t.rich('volumeSummary', { b, weeks: weeks.length, avg: v?.avgKm ?? 0, peak: v?.peakKm ?? 0 })}
        </p>
      </div>

      {/* Not read is not "no feedback": a missing block here would hide a pain report. */}
      {!feedback.data && feedback.error && <div className="mt-3"><PartialNote onRetry={() => { void feedback.mutate(); }} /></div>}
      {mine.length > 0 && (
        <div className="mt-3 rounded-2xl bg-card p-3.5">
          <b className="text-[14px] font-extrabold text-ink-900">{t('recentFeedback')}</b>
          <ul className="mt-1.5 space-y-1.5">
            {mine.slice(0, 3).map((f) => (
              <li key={f.id} className="text-[13.5px] text-ink-700">
                <span className="text-ink-400"><B>{shortDay(f.createdAt)}</B> · </span>
                {f.pain ? <span className="font-semibold text-accent-red">{f.painDetail ? t('painDetail', { detail: f.painDetail }) : t('pain')} </span> : null}
                {f.comment ? <span dir="auto">{t('quote', { text: f.comment })}</span> : f.difficulty != null ? <span>{t.rich('difficulty', { b, n: f.difficulty })}</span> : null}
              </li>
            ))}
          </ul>
          {waiting.length > 0 && <p className="mt-1.5 text-[12.5px] font-bold text-[#B45309]">{t.rich('waiting', { b, n: waiting.length })}</p>}
        </div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-2">
        {profile && (
          <Link href={profile} className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-2xl bg-card text-[14px] font-semibold text-brand-600">
            <UserRound className="h-4 w-4" />{t('fullProfile')}
          </Link>
        )}
        <Link href="/dashboard/workout-feedback" className="flex min-h-[48px] items-center justify-center gap-1.5 rounded-2xl bg-card text-[14px] font-semibold text-brand-600">
          <MessageSquare className="h-4 w-4" />{t('feedback')}
        </Link>
      </div>

      <RunnerMessage athleteId={p.id} name={p.name} recentPain={painIds(feedback.data?.items, today).has(p.id)} daysSinceRun={run} />
    </div>
  );
}
