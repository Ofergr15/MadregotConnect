'use client';

// The home screen's way into Race Pace. Renders nothing unless `race_pace_game` is on for this member.

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronLeft } from 'lucide-react';
import { useFeature } from '@/lib/features/use-feature';

// The same size as the portrait, so the card does not jump when it arrives.
const PORTRAIT = 'h-[62px] w-[40px] flex-none [image-rendering:pixelated]';
const RacePacePortrait = dynamic(() => import('./RacePacePortrait'), { ssr: false, loading: () => <span className={PORTRAIT} /> });

export function RacePaceCard() {
  const t = useTranslations('racePace');
  const on = useFeature('race_pace_game');
  if (!on) return null;
  return (
    <Link href="/dashboard/race-pace"
      className="flex items-center gap-3 rounded-2xl bg-[#0b1230] p-3 text-white shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600">
      <RacePacePortrait className={PORTRAIT} />
      <span className="min-w-0 flex-1">
        <b className="block text-[17px]" dir="ltr">RACE PACE</b>
        <span className="block text-13 text-[#a9b6e6]">{t('homeCard')}</span>
      </span>
      <ChevronLeft className="h-5 w-5 flex-none ltr:rotate-180" aria-hidden="true" />
    </Link>
  );
}
