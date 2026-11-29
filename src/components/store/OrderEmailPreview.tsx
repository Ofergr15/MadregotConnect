'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Sheet } from '@/components/ui';
import { authedFetch } from '@/lib/auth/authed-fetch';
import { MAILED_STATUSES, type OrderStatus } from '@/lib/store/order-status-email';

/**
 * Staff look at the status mail a member WOULD get for this order (task 307). Dry run only:
 * GET /api/admin/store/orders/:id/email-preview builds it, nothing is sent from here or anywhere yet.
 */
interface Preview { wouldEmail: boolean; memberHasEmail: boolean; subject: string | null; html: string | null }

export function OrderEmailPreview({ orderId, initialStatus, open, onOpenChange }: {
  orderId: string;
  initialStatus: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('storeManager.emailPreview');
  const ts = useTranslations('storeManager');
  const start = (MAILED_STATUSES as readonly string[]).includes(initialStatus) ? (initialStatus as OrderStatus) : 'paid';
  const [status, setStatus] = useState<OrderStatus>(start);
  const [state, setState] = useState<'loading' | 'error' | Preview>('loading');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState('loading');
    authedFetch(`/api/admin/store/orders/${encodeURIComponent(orderId)}/email-preview?status=${status}`)
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); return (await r.json()) as Preview; })
      .then((p) => { if (!cancelled) setState(p); })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [open, orderId, status]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t('title')}>
      <div className="space-y-3 pb-2" aria-busy={state === 'loading'}>
        <p className="rounded-xl bg-page/60 px-3 py-2 text-xs text-ink-700">{t('dryRun')}</p>
        <label className="block text-xs font-semibold text-ink-400" htmlFor={`mail-status-${orderId}`}>{t('statusLabel')}</label>
        <select id={`mail-status-${orderId}`} value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)}
          className="min-h-[44px] w-full rounded-xl border border-page bg-page/60 px-3 text-sm text-ink-700">
          {MAILED_STATUSES.map((s) => <option key={s} value={s}>{ts(`status_${s}` as 'status_paid')}</option>)}
        </select>
        {state === 'loading' && <p role="status" className="py-4 text-center text-sm text-ink-400">{t('loading')}</p>}
        {state === 'error' && <p role="alert" className="py-4 text-center text-sm font-bold text-accent-red-ink">{t('loadFail')}</p>}
        {typeof state === 'object' && (
          <>
            {!state.memberHasEmail && <p className="text-xs font-bold text-ink-700">{t('noAddress')}</p>}
            {state.subject && <p className="text-sm text-ink-700"><span className="text-ink-400">{t('subject')}: </span>{state.subject}</p>}
            {state.html
              ? <iframe title={t('frameTitle')} srcDoc={state.html} sandbox="" className="h-[560px] w-full rounded-2xl border-0 bg-white" />
              : <p className="py-4 text-center text-sm text-ink-400">{t('none')}</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}
