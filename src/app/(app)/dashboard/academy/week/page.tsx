'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useApi } from '@/lib/api';
import { useAthleteId } from '@/lib/use-athlete-id';
import { WeekBoard } from '@/components/academy/book/WeekBoard';
import { Button, EmptyState, LoadError, Spinner } from '@/components/ui';
import { BackNav } from '@/components/ui/BackNav';
import { TraineeHeader } from '@/components/academy/TraineeHeader';

// The week (workout book v3, mockup phone 4): `?athleteId=` for a coach looking at a
// trainee, nothing for a trainee looking at their own. Who may read whose week is the
// route's decision (`mayCoach`), not this page's.
const Loading = () => <div className="flex justify-center py-16"><Spinner size={28} /></div>;

function Week() {
  const params = useSearchParams();
  const router = useRouter();
  const tc = useTranslations('common');
  const own = useAthleteId();
  const t = useTranslations('academyWeekPage');
  const known = params.get('athleteId') || own;
  // The device does not hold the id (a cold link, private mode): the server knows whose account this is.
  const { data: viewer, error, mutate } = useApi<{ athleteId?: string | null }>(known ? null : '/api/academy/viewer');
  const athleteId = known || viewer?.athleteId || null;
  const toAcademy = () => router.push('/dashboard/academy');
  if (!athleteId) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <BackNav label={tc('back')} onBack={() => (window.history.length > 1 ? router.back() : toAcademy())} />
        {viewer ? <EmptyState title={t('nobody')} description={t('nobodyHint')} action={<Button onClick={toAcademy}>{t('toAcademy')}</Button>} />
          : error ? <LoadError onRetry={() => { void mutate(); }} />
          : <Loading />}
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-3xl space-y-3">
      {/* Back to where the coach came from — the academy restores that screen from history
          (coach-area audit 10-21, #2); a link opened cold goes to the academy itself. */}
      <BackNav label={tc('back')} onBack={() => (window.history.length > 1 ? router.back() : toAcademy())} />
      {/* A coach looking at a trainee: who they are, their goal and their volume first. */}
      {params.get('athleteId') && params.get('athleteId') !== own && <TraineeHeader athleteId={athleteId} />}
      <WeekBoard athleteId={athleteId} initialWeek={params.get('weekStart')} />
    </div>
  );
}

export default function AcademyWeekPage() {
  return <Suspense fallback={<Loading />}><Week /></Suspense>;
}
