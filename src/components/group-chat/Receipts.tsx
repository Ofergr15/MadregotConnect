'use client';

import { useId, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Sheet } from '@/components/ui/Sheet';
import { FeedAvatar } from '@/components/FeedAvatar';
import { lastAtLabel } from '@/lib/group-chat/web';
import type { ReadAvatars, ReceiptState, WhoRead, Person } from '@/lib/group-chat/receipts';
import { cn } from '@/lib/utils';

/**
 * Web group chat receipts (chat_receipts_web): the ✓ / ✓✓ beside the time on the viewer's own
 * messages (a button: it opens the "who read" sheet), the read avatars, and the sheet itself.
 * Everything here is drawn from lib/group-chat/receipts.ts; nothing is decided in the view.
 */

const STATE_KEY = { sent: 'stateSent', delivered: 'stateDelivered', read: 'stateRead' } as const;
/** WhatsApp's read blue. */
const READ_BLUE = 'text-[#34B7F1]';

function Check({ x }: { x: number }) {
  return <path d={`M${1 + x} 6.5 L${4 + x} 9.5 L${10 + x} 2.5`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />;
}

/** The tick glyph alone: one check for sent, two for delivered/read, blue once read. Always LTR. */
export function ReceiptGlyph({ state }: { state: ReceiptState }) {
  const two = state !== 'sent';
  return (
    <svg data-receipt={state} viewBox={two ? '0 0 16 12' : '0 0 12 12'} width={two ? 16 : 12} height={12} aria-hidden
      className={cn('inline-block shrink-0', state === 'read' ? READ_BLUE : 'text-ink-400')} style={{ direction: 'ltr' }}>
      <Check x={0} />
      {two && <Check x={4.5} />}
    </svg>
  );
}

/** One tick and nothing to open: what a chat says when nobody's reading may be shown. */
export function SentMark() {
  const t = useTranslations('groupChat.receipts');
  return <span role="img" aria-label={t(STATE_KEY.sent)} title={t(STATE_KEY.sent)}><ReceiptGlyph state="sent" /></span>;
}

/** The ticks as a button that opens the "who read" sheet. */
export function ReceiptButton({ state, onOpen }: { state: ReceiptState; onOpen: () => void }) {
  const t = useTranslations('groupChat.receipts');
  return (
    <button type="button" onClick={onOpen} aria-haspopup="dialog" aria-label={t('open', { state: t(STATE_KEY[state]) })}
      title={t(STATE_KEY[state])}
      className="-my-1 inline-grid min-h-[24px] min-w-[24px] place-items-center rounded-md px-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand">
      <ReceiptGlyph state={state} />
    </button>
  );
}

/** The small avatars of the members whose last read is this message: up to 3, then "+N". */
export function ReadAvatarRow({ avatars, mine }: { avatars: ReadAvatars; mine: boolean }) {
  const t = useTranslations('groupChat.receipts');
  const names = avatars.shown.map((p) => p.name).join(', ');
  const label = avatars.extra ? t('avatarsMore', { names, n: avatars.extra }) : t('avatars', { names });
  return (
    <div role="img" aria-label={label} data-testid="read-avatars"
      className={cn('mt-0.5 flex items-center gap-0.5 px-1', mine ? 'justify-end' : 'justify-start')}>
      {avatars.shown.map((p) => (
        <FeedAvatar key={p.id} name={p.name} url={p.avatarUrl} px={16} maxChars={1}
          className="h-4 w-4 ring-1 ring-page" textClassName="text-[8px]" />
      ))}
      {avatars.extra > 0 && <span aria-hidden className="ms-0.5 text-[10px] font-bold tabular-nums text-ink-400">+{avatars.extra}</span>}
    </div>
  );
}

function PersonRow({ person, detail }: { person: Person; detail?: string }) {
  return (
    <li className="flex min-h-[44px] items-center gap-3 py-1.5">
      <FeedAvatar name={person.name} url={person.avatarUrl} px={32} className="h-8 w-8" textClassName="text-[12px]" />
      <span dir="auto" className="min-w-0 flex-1 truncate text-[15px] text-ink-900">{person.name}</span>
      {detail && <span className="shrink-0 text-[12px] tabular-nums text-ink-400">{detail}</span>}
    </li>
  );
}

function Section({ title, state, children, empty }: { title: string; state?: ReceiptState; children: ReactNode[]; empty: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="py-2">
      <h3 id={id} className="flex items-center gap-1.5 text-[13px] font-bold text-ink-500">
        {state && <ReceiptGlyph state={state} />}{title}
      </h3>
      {children.length ? <ul>{children}</ul> : <p className="py-2 text-[13px] text-ink-400">{empty}</p>}
    </section>
  );
}

/** "Message info": who read the message (with when), who has it, who doesn't yet. */
export function WhoReadSheet({ info, onClose, deliveryKnown }: {
  info: WhoRead;
  onClose: () => void;
  /** Stream reported at least one delivery in this room; otherwise "delivered" isn't a section. */
  deliveryKnown: boolean;
}) {
  const t = useTranslations('groupChat.receipts');
  const at = (iso: string | null, key: 'readAt' | 'deliveredAt') => (iso ? t(key, { time: lastAtLabel(iso) }) : undefined);
  return (
    <Sheet open onOpenChange={(o) => { if (!o) onClose(); }} title={t('title')}
      trailingAction={<button type="button" onClick={onClose} className="min-h-[44px] px-2 text-[15px] font-semibold text-brand">{t('close')}</button>}>
      <div dir="rtl" data-testid="who-read">
        <Section title={t('readBy')} state="read" empty={t('nobody')}>
          {info.read.map((p) => <PersonRow key={p.id} person={p} detail={at(p.at, 'readAt')} />)}
        </Section>
        {(deliveryKnown || info.delivered.length > 0) && (
          <Section title={t('deliveredTo')} state="delivered" empty={t('nobody')}>
            {info.delivered.map((p) => <PersonRow key={p.id} person={p} detail={at(p.at, 'deliveredAt')} />)}
          </Section>
        )}
        {info.waiting.length > 0 && (
          <Section title={t('waiting')} state="sent" empty={t('nobody')}>
            {info.waiting.map((p) => <PersonRow key={p.id} person={p} />)}
          </Section>
        )}
        {info.read.length > 0 && <p className="pt-1 text-[12px] text-ink-400">{t('note')}</p>}
      </div>
    </Sheet>
  );
}
