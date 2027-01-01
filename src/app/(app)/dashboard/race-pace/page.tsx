'use client';

// Race Pace, the club's running game (flag `race_pace_game`, default off). The game runs full screen over the app;
// with the flag off this page only says the game isn't available.

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useFeatureState } from '@/lib/features/use-feature';
import { Spinner } from '@/components/ui';
import { pixelFont } from '@/lib/games/race-pace/font';

const RacePaceGame = dynamic(() => import('@/components/games/RacePaceGame'), { ssr: false, loading: () => <Spinner /> });

export default function RacePacePage() {
  const t = useTranslations('racePace');
  const on = useFeatureState('race_pace_game');
  if (on === null) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (!on) {
    return (
      <div className="mx-auto max-w-md space-y-3 px-4 py-10 text-center">
        <h1 className="text-xl font-bold text-ink-900">{t('offTitle')}</h1>
        <p className="text-ink-500">{t('offBody')}</p>
        <Link href="/dashboard" className="inline-block min-h-11 py-2 font-semibold text-brand-600 underline">{t('close')}</Link>
      </div>
    );
  }
  return <RacePaceGame fontClass={pixelFont.className} />;
}
