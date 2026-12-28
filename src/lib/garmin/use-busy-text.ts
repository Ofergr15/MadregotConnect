'use client';

import { useTranslations } from 'next-intl';

/** The website's words for a 429 `garmin_busy`: Garmin takes nobody now, or our own minute between tries. Any other answer: null. */
export function useGarminBusyText(): (body: unknown) => string | null {
  const t = useTranslations('garminBusy');
  return (body) => {
    const b = body as { code?: unknown; askedGarmin?: unknown } | null | undefined;
    if (b?.code !== 'garmin_busy') return null;
    return b.askedGarmin === false ? t('soon') : t('notNow');
  };
}
