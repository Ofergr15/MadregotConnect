import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { lineWords, type LineWords } from '@/lib/plans/workout-line';

/** The words of `lib/plans/workout-line.ts`, in the reader's language. */
export function useLineWords(): LineWords {
  const t = useTranslations('workoutEditor');
  const tc = useTranslations('common');
  return useMemo(() => lineWords(t, { km: tc('km'), m: tc('meters'), sec: tc('seconds'), min: tc('minutes') }), [t, tc]);
}
