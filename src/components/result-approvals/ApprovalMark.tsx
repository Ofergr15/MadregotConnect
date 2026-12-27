'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatTime } from '@/lib/academy/benchmark';
import { cn } from '@/lib/utils';
import type { PrApproval } from './view';

/**
 * The quiet line under a runner's OWN time that is not in the club table (item 135): waiting for an
 * admin, not taken in, or a run marked "only me". Never on anybody else's page. The club place, when
 * there is one, is written with the public time it belongs to.
 */
export function ApprovalMark({ approval, rank, className }: {
  approval: PrApproval | undefined;
  rank?: number | null;
  className?: string;
}) {
  const t = useTranslations('resultApprovals');
  const [open, setOpen] = useState(false);
  if (!approval) return null;
  const waiting = approval.state === 'waiting';
  const time = approval.publicSeconds;
  return (
    <div data-testid="approval-mark" data-state={approval.state} className={cn('text-xs text-ink-500', className)}>
      {waiting ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-my-2 inline-flex min-h-[44px] items-center text-start font-semibold underline decoration-dotted underline-offset-4"
        >
          {t('mark_waiting')}
        </button>
      ) : (
        <p className="py-1 font-semibold">{t(approval.state === 'private' ? 'mark_private' : 'mark_not_in_table')}</p>
      )}
      {waiting && open && <p className="pb-1 leading-snug">{t('mark_waitingWhy')}</p>}
      {time != null && (
        <p className="pb-1">
          {t.rich(rank ? 'mark_publicPlace' : 'mark_public', {
            time: formatTime(time), place: rank ?? 0, n: (c) => <bdi dir="ltr">{c}</bdi>,
          })}
        </p>
      )}
    </div>
  );
}
