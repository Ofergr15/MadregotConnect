'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { SmilePlus } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { REACTIONS, optimisticChips, toggleAction, type ReactionChip, type ReactionType } from '@/lib/group-chat/reactions';
import { cn } from '@/lib/utils';

/**
 * The emoji row under one group chat bubble (task 304): the chips (tap = add / take back mine) and a
 * small picker. Optimistic: the row changes at once and goes back on a failure; Stream's reaction event
 * then repaints it with the real counts (the parent passes fresh `chips`, which replaces the guess).
 */
export function ReactionBar({ groupId, messageId, chips, mine }: {
  groupId: string;
  messageId: string;
  chips: ReactionChip[];
  /** The bubble is the viewer's own (aligns the row to the same side). */
  mine: boolean;
}) {
  const t = useTranslations('groupChat.reactions');
  const [shown, setShown] = useState<ReactionChip[]>(chips);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setShown(chips); }, [chips]);
  useEffect(() => {
    if (open) pickerRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [open]);

  const react = async (type: ReactionType) => {
    if (busy) return;
    const before = shown;
    const action = toggleAction(before, type);
    setBusy(true);
    setFailed(false);
    setOpen(false);
    setShown(optimisticChips(before, type));
    try {
      const res = action === 'add'
        ? await fetch('/api/group-chat/reactions', {
          method: 'POST', headers: await apiHeaders(true), body: JSON.stringify({ groupId, messageId, type }),
        })
        : await fetch(`/api/group-chat/reactions?${new URLSearchParams({ groupId, messageId, type })}`, {
          method: 'DELETE', headers: await apiHeaders(true),
        });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setShown(before);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn('mt-1 flex flex-wrap items-center gap-1 px-1', mine ? 'justify-end' : 'justify-start')}>
      {shown.map((c) => (
        <button key={c.type} type="button" disabled={busy} onClick={() => void react(c.type)}
          aria-pressed={c.mine}
          aria-label={t(c.mine ? 'chipMine' : 'chip', { emoji: c.emoji, n: c.count })}
          className={cn('inline-flex h-8 min-w-[44px] items-center justify-center gap-1 rounded-full border px-2 text-[13px] disabled:opacity-60',
            c.mine ? 'border-brand bg-brand/10 text-brand' : 'border-transparent bg-card text-ink-700')}>
          <span aria-hidden>{c.emoji}</span>
          <span aria-hidden className="tabular-nums">{c.count}</span>
        </button>
      ))}
      <div className="relative">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={t('add')} title={t('add')}
          disabled={busy}
          className="grid h-8 w-11 place-items-center rounded-full text-ink-400 hover:bg-card disabled:opacity-60">
          <SmilePlus className="h-4 w-4" aria-hidden />
        </button>
        {open && (
          <div ref={pickerRef} role="group" aria-label={t('picker')}
            onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
            className={cn('absolute bottom-full z-10 mb-1 flex gap-1 rounded-full bg-card p-1 shadow-lg', mine ? 'end-0' : 'start-0')}>
            {REACTIONS.map((r) => (
              <button key={r.type} type="button" onClick={() => void react(r.type)} aria-label={t(`type.${r.type}`)}
                className="grid h-10 w-10 place-items-center rounded-full text-[20px] hover:bg-page">
                <span aria-hidden>{r.emoji}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {failed && <span role="alert" className="text-[11px] font-bold text-accent-red-ink">{t('fail')}</span>}
    </div>
  );
}
