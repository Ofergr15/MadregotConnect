'use client';

// The runners' "the session starts later" banner on the feed (WEB-GAPS #5, native
// CoachLate/CoachLateBanner): GET /api/day-session/late?date=<today>, re-read every minute
// (the notice is minutes-sensitive), shown only for today's notice until the delayed start
// (lateBannerVisible). The route already decides who may read it — anybody may while the
// session is on the feed, else `late: null` — so this draws nothing it did not get.
// Behind `coach_late`.

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Clock } from 'lucide-react';
import { useApi } from '@/lib/api';
import { useFeature } from '@/lib/features/use-feature';
import type { LateForClient } from '@/lib/day-session/model';
import { israelClock, lateBannerVisible, lateStartsAt } from '@/lib/day-session/late-view';

export const LATE_POLL_MS = 60_000;
const TICK_MS = 30_000;

export function CoachLateBanner() {
  const t = useTranslations('coachLate');
  const on = useFeature('coach_late');
  const [clock, setClock] = useState(() => israelClock());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setClock(israelClock()), TICK_MS);
    return () => clearInterval(id);
  }, [on]);
  const { data } = useApi<{ late: LateForClient | null }>(on ? `/api/day-session/late?date=${clock.today}` : null, { refreshInterval: LATE_POLL_MS });
  const late = data?.late ?? null;

  if (!on || !late || !lateBannerVisible(late, clock.today, clock.minutes)) return null;
  const b = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;
  return (
    <div role="status" data-testid="coach-late-banner" className="mb-4 flex items-center gap-3 rounded-[22px] bg-card px-3.5 py-3 shadow-sm">
      <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-page text-ink-700" aria-hidden><Clock className="h-4 w-4" /></span>
      <div className="min-w-0">
        <p className="text-[15px] font-bold text-ink-900">
          {t.rich('banner', { b, minutes: late.minutes, time: lateStartsAt(late.originalStartsAt, late.minutes) ?? late.startsAt ?? '' })}
        </p>
        {late.note && <p className="text-[13px] text-ink-500" dir="auto">{late.note}</p>}
      </div>
    </div>
  );
}
