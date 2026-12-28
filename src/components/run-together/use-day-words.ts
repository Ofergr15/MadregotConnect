import { useTranslations } from 'next-intl';
import type { DayWords } from '@/lib/runs/meetups';

/** "היום" / "מחר" / a weekday's name, in the reader's language — for `dayHeading`. */
export function useDayWords(): DayWords {
  const t = useTranslations('runTogether');
  const days = useTranslations('common').raw('dayNames') as string[];
  return { today: t('today'), tomorrow: t('tomorrow'), days };
}
