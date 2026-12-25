'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { REQUEST_TIMEOUT_MS } from '@/lib/api';
import { authedFetch } from '@/lib/auth/authed-fetch';
import { Button } from '@/components/ui';

/** What the last press came to. `unknown`: it may have been published. `nothing`: the server holds no waiting change. */
type Said = 'failed' | 'nothing' | 'unknown' | null;

/**
 * R128-01: an edit of a published event waits until it is published, and members keep seeing the old details. The website
 * saved and closed, with no way to publish. This step says that it waits and publishes on a press only: never by itself,
 * never again by itself after a lost answer, and with no notification.
 */
export function EventPublishStep({ eventId, onBusy, onChecked, onDone }: {
  eventId: string;
  onBusy: (busy: boolean) => void;
  /** The event may have changed on the server: read it again. */
  onChecked: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('calendar.publishEvent');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const sending = useRef(false);

  const publish = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true); onBusy(true); setSaid(null);
    let status = 0;   // 0 = no answer
    try {
      const res = await authedFetch(`/api/events/${eventId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'now', notify: false }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      status = res.status;
    } catch { /* no answer */ }
    sending.current = false;
    setBusy(false); onBusy(false);
    if (status >= 200 && status < 300) { onChecked(); onDone(); return; }
    // 400 with "now" has one meaning in the route: nothing waits (published meanwhile, or by the press before).
    setSaid(status === 400 ? 'nothing' : status === 0 || status >= 500 ? 'unknown' : 'failed');
    onChecked();
  };

  return (
    <div className="space-y-3.5 px-1 pb-2">
      {said !== 'nothing' && (
        <div className="space-y-1.5">
          <p className="text-base font-bold text-ink-900">{t('waits')}</p>
          <p className="text-sm text-ink-500">{t('includes')}</p>
          <p className="text-sm text-ink-500">{t('waitlist')}</p>
        </div>
      )}
      <div role="status">{said && <p className="text-sm text-ink-700">{t(said)}</p>}</div>
      {said !== 'nothing' && (
        <Button type="button" onClick={publish} disabled={busy} className="w-full min-h-[44px]">
          {busy ? t('publishing') : t('now')}
        </Button>
      )}
      <button
        type="button"
        onClick={onDone}
        disabled={busy}
        className="w-full min-h-[44px] text-sm font-semibold text-ink-500 disabled:opacity-50"
      >
        {said === 'nothing' ? t('close') : t('later')}
      </button>
    </div>
  );
}
