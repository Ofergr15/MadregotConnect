'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiHeaders, useApi } from '@/lib/api';
import { Switch } from '@/components/ui';

/**
 * "Their plan is written outside the system" on a trainee's page: monitoring only, and nothing of ours goes to the watch
 * (lib/watch/monitor-only.ts). Not there while the club's switch is off. It moves only once the server saved it.
 */
export function MonitorOnlyToggle({ athleteId }: { athleteId: string }) {
  const t = useTranslations('traineeHeader');
  const url = `/api/academy/monitor-only?athleteId=${encodeURIComponent(athleteId)}`;
  const { data, mutate } = useApi<{ available: boolean; on: boolean }>(url, { shouldRetryOnError: false });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!data?.available) return null;

  const change = async (on: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      const res = await fetch('/api/academy/monitor-only', { method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ athleteId, on }) });
      const now = await res.json().catch(() => null);
      if (!res.ok || typeof now?.on !== 'boolean') throw new Error(String(res.status));
      await mutate(now, { revalidate: false });
    } catch {
      setFailed(true);
      // No answer: it may be saved after all, so what is stored is read.
      void mutate();
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-card border border-page bg-card px-4 py-3">
      <div className="flex min-h-[44px] items-center gap-3">
        <span className="min-w-0 flex-1">
          <b className="block text-[14.5px] text-ink-900">{t('monitorOnly')}</b>
          <small className="block text-[12px] leading-snug text-ink-500">{data.on ? t('monitorOnlyOn') : t('monitorOnlyOff')}</small>
        </span>
        <Switch checked={data.on} onChange={(on) => void change(on)} loading={saving} disabled={saving} ariaLabel={t('monitorOnly')} />
      </div>
      {failed && <p role="alert" className="mt-1 text-[13px] font-bold text-accent-red-ink">{t('monitorOnlyFailed')}</p>}
    </section>
  );
}
