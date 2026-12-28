'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';

// Item 142 (`send_approval_gate`), for the two academy sends that go to many: the workouts are saved and on the watches at once, and the
// message to the trainees goes out only after an approval. The words are those of the club's sends. Off = nothing here.

const LINE = 'px-1 text-[14px] text-ink-700';

/** Before the send. */
export function ApprovalAhead({ approval, className }: { approval: MessageApproval | undefined; className?: string }) {
  const t = useTranslations('publish');
  const tw = useTranslations('webAdmin.week.send');
  if (!approval) return null;
  return <p className={cn(LINE, className)}>{approval === 'needed' ? t('watchMessageWaits') : tw('messageUnread')}</p>;
}

/** What the answer says of each. `messageLost`: it could not be put to the owner, so it is not sent. */
export interface MessageAnswer { status: string; messageWaits?: unknown; messageLost?: unknown }

/** After it. */
export function ApprovalAfter({ results, className }: { results: ReadonlyArray<MessageAnswer>; className?: string }) {
  const t = useTranslations('publish');
  const lost = results.filter((r) => r.messageLost === true);
  const waits = results.some((r) => r.messageWaits === true);
  if (!waits && !lost.length) return null;
  return (
    <div role="status" className={cn(LINE, className)}>
      {waits && <p>{t('watchMessageWaits')}</p>}
      {/* "Went to the watches" only when it did for each of them. */}
      {lost.length > 0 && <p>{t(lost.every((r) => r.status === 'sent') ? 'watchMessageLost' : 'savedMessageLost')}</p>}
    </div>
  );
}
