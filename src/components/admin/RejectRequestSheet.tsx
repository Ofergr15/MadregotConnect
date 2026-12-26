'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Sheet } from '@/components/ui';
import { useApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { RejectReason } from '@/lib/signup-decisions';

/** All five, as in the app (lib/signup-decisions REJECT_REASONS), the two without a mail first. */
const REASONS = ['duplicate', 'spam', 'not_in_club', 'wrong_details', 'other'] as const satisfies readonly RejectReason[];

/** What is sent about a "no": the reason only when one was chosen. */
export const reasonField = (reason: RejectReason | null) => (reason ? { reasonCode: reason } : {});

/**
 * Turning down a join request, on both web screens that can. A reason is a choice, not a must; a duplicate
 * and spam are the two after which the person gets no mail (lib/onboarding/declined-mail).
 */
export function RejectRequestSheet({ who, onClose, onReject }: {
  /** Whose request; null = closed. */
  who: string | null;
  onClose: () => void;
  onReject: (reason: RejectReason | null) => void;
}) {
  const t = useTranslations('rejectRequest');
  const [reason, setReason] = useState<RejectReason | null>(null);
  // Club-wide, as the mail job reads it. Not known = no line about a mail at all.
  const { data } = useApi<{ features?: Record<string, boolean> }>(who === null ? null : '/api/features/public');
  const mail = data?.features ? (data.features.signup_rejection_mail ? 'mailOn' : 'mailOff') : null;
  useEffect(() => { setReason(null); }, [who]);
  return (
    <Sheet open={who !== null} onOpenChange={(o) => { if (!o) onClose(); }} title={t('title')}>
      <p className="px-2 pb-4 text-center text-sm text-ink-400">{t('body', { who: who ?? '' })}</p>
      <div role="group" aria-label={t('reason')}>
        <p className="text-xs font-semibold text-ink-700">{t('reason')}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {REASONS.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={reason === r}
              onClick={() => setReason(reason === r ? null : r)}
              className={cn(
                'inline-flex min-h-[44px] items-center rounded-full border px-3 text-xs font-semibold',
                reason === r ? 'bg-brand-600 border-brand-600 text-white' : 'bg-card border-page text-ink-500',
              )}
            >
              {t(r)}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-2 pb-4 text-xs text-ink-400">{mail && t(mail)}</p>
      <div className="space-y-2">
        <Button variant="danger" className="w-full" onClick={() => { onClose(); onReject(reason); }}>{t('confirm')}</Button>
        <Button variant="ghost" className="w-full" onClick={onClose}>{t('cancel')}</Button>
      </div>
    </Sheet>
  );
}
