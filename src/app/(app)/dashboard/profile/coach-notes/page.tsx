'use client';

/**
 * פרופיל › הגדרות › אימון › הערות מהמאמנים — the athlete's read-only list of the coach notes
 * written about them (flag `coach_notes_athlete_web`, default off; design 12 on ops-plan).
 * Only ever the caller's own id: there is no `?id=` here, so this page cannot be pointed at a
 * teammate. Flag off (or still resolving) = just the back bar.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { BackNav } from '@/components/ui';
import { useFeatureState } from '@/lib/features/use-feature';
import { AthleteCoachNotes } from '@/components/profile/AthleteCoachNotes';

export default function AthleteCoachNotesPage() {
  const t = useTranslations('athleteCoachNotes');
  const router = useRouter();
  const on = useFeatureState('coach_notes_athlete_web');
  const [athleteId, setAthleteId] = useState('');
  useEffect(() => { setAthleteId(localStorage.getItem('athlete_id') || ''); }, []);

  return (
    <div className="min-h-screen bg-page pb-24">
      <BackNav label={t('back')} onBack={() => router.push('/dashboard/profile')} />
      {on === true && (
        <>
          <h1 className="px-5 pb-2 text-[30px] font-bold tracking-[-0.6px] text-ink-900">{t('title')}</h1>
          <AthleteCoachNotes athleteId={athleteId} />
        </>
      )}
    </div>
  );
}
