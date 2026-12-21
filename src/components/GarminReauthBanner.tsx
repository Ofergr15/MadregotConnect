'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Watch, X } from 'lucide-react';
import { useApi } from '@/lib/api';
import { useAthleteId } from '@/lib/use-athlete-id';
import { useFeature } from '@/lib/features/use-feature';
import { GARMIN_RECONNECT_URL } from '@/lib/garmin/connection-health';

// "Reconnect Garmin" (Q-192). Shown only when the server has flagged the member's Garmin
// credential needs-reauth: Garmin refused it (ClientAuthorization on the token refresh, a
// 401/403), so the sync backs off and the member's runs stop arriving until they reconnect.
// The flag is `garmin_auth_failed_at`, surfaced as `garminReconnect.needed` on
// /api/athletes/me (the same read the profile screen makes, so SWR shares it). A good sync
// or a reconnect clears it and the banner goes by itself. Behind `garmin_reauth_banner`
// (R22 G1: default ON). Since R22 G1 it also shows when the sync simply stopped (no good
// sync for 3 days, reason 'stopped'), with its own body line. Dismissed, it comes back after a day: the runs are still not arriving.

const DISMISS_KEY = 'garmin-reauth-dismissed-until';
const DISMISS_MS = 86_400_000;

type Me = { athlete?: { garminReconnect?: { needed?: boolean; reason?: 'refused' | 'stopped' | null } } };

export function GarminReauthBanner() {
  const t = useTranslations('garminReauth');
  const on = useFeature('garmin_reauth_banner');
  const athleteId = useAthleteId();
  const [dismissedUntil, setDismissedUntil] = useState(() => {
    if (typeof window === 'undefined') return 0;
    return Number(localStorage.getItem(DISMISS_KEY) || 0);
  });
  const { data } = useApi<Me>(
    on && athleteId ? `/api/athletes/me?id=${encodeURIComponent(athleteId)}` : null,
    { revalidateOnFocus: false },
  );

  if (!on || !data?.athlete?.garminReconnect?.needed) return null;
  if (dismissedUntil > Date.now()) return null;

  const dismiss = () => {
    const until = Date.now() + DISMISS_MS;
    localStorage.setItem(DISMISS_KEY, String(until));
    setDismissedUntil(until);
  };

  return (
    <div role="status" className="flex items-start gap-3 rounded-[20px] bg-accent-red/10 px-4 py-3">
      <Watch className="mt-0.5 h-5 w-5 shrink-0 text-accent-red-ink" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-accent-red-ink">{t('title')}</p>
        <p className="mt-0.5 text-xs text-accent-red-ink">{t(data.athlete.garminReconnect.reason === 'stopped' ? 'bodyStopped' : 'body')}</p>
        <Link
          href={GARMIN_RECONNECT_URL}
          className="mt-2 inline-flex min-h-[36px] items-center rounded-full bg-ink-900 px-4 text-sm font-bold text-white"
        >
          {t('reconnect')}
        </Link>
      </div>
      <button type="button" onClick={dismiss} aria-label={t('dismiss')} className="-m-1 grid h-9 w-9 shrink-0 place-items-center text-accent-red-ink">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
