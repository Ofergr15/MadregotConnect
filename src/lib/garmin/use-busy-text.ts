'use client';

import { useTranslations } from 'next-intl';

/** The website's words for a 429 `garmin_busy`: Garmin takes nobody now (and until when the kept sign-in can be finished), or our own minute between tries. Any other answer: null. */
export function useGarminBusyText(): (body: unknown) => string | null {
  const t = useTranslations('garminBusy');
  return (body) => {
    const b = body as { code?: unknown; askedGarmin?: unknown; resumeUntil?: unknown; retryAt?: unknown } | null | undefined;
    if (b?.code !== 'garmin_busy') return null;
    const clock = (ms: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
    const again = typeof b.retryAt === 'string' ? Date.parse(b.retryAt) : NaN;
    if (!Number.isNaN(again)) return t('held', { time: clock(again) });
    if (b.askedGarmin === false) return t('soon');
    const until = typeof b.resumeUntil === 'string' ? Date.parse(b.resumeUntil) : NaN;
    if (Number.isNaN(until)) return t('notNow');
    return t('finishUntil', { time: clock(until) });
  };
}
