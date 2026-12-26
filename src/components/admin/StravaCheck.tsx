'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { prefetchApi } from '@/lib/api';
import type { StatusReport } from '@/lib/status/collect';
import { stravaCheckCase, type StravaCheckCase, type StravaSubscriptionProblem } from '@/lib/strava/notifications-check';

/**
 * Why no Strava notification arrives, in one sentence and one next step. Two GETs on a
 * press and nothing else: the repair is a server setting and needs an approval, so there is
 * no button for it. prefetchApi and not apiFetcher: that one records the address, and
 * ScreenPrefetch would then ask Strava again with nobody pressing. Only the case is drawn, never the server's own text, ids or addresses.
 */
export function StravaCheck() {
  const t = useTranslations('serverErrors.stravaCheck');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<StravaCheckCase | null>(null);

  const check = async () => {
    setBusy(true);
    setFound(null);
    const [subscription, status] = await Promise.allSettled([
      prefetchApi<{ problem?: StravaSubscriptionProblem }>('/api/admin/strava/webhook-subscribe'),
      prefetchApi<Pick<StatusReport, 'stravaNotifications'>>('/api/admin/status'),
    ]);
    setFound(stravaCheckCase(
      subscription.status === 'fulfilled' ? subscription.value?.problem : undefined,
      status.status === 'fulfilled' ? status.value?.stravaNotifications : undefined,
    ));
    setBusy(false);
  };

  return (
    <section className="mb-3 rounded-[16px] bg-card px-4 py-2">
      <button type="button" onClick={check} disabled={busy} className="min-h-[44px] text-[15px] font-bold text-[#1525FF] disabled:opacity-60">
        {busy ? t('busy') : t('button')}
      </button>
      <div role="status">
        {found && (
          <div className="pb-2">
            <p className="text-[14px] font-bold text-ink-900">{t(`cases.${found}.what`)}</p>
            <p className="mt-1 break-words text-[13px] text-ink-600">{t(`cases.${found}.next`)}</p>
          </div>
        )}
      </div>
    </section>
  );
}
