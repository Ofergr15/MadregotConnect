'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, BellOff } from 'lucide-react';
import { apiHeaders } from '@/lib/api';
import { muteFailure, type MuteFailure } from '@/lib/group-chat/web';
import { cn } from '@/lib/utils';

/**
 * The bell on a group chat (task 245): mute / unmute this chat for ME only (PUT /api/group-chat/mute).
 * Optimistic — the parent flips the row at once and gets the old value back on a failure.
 */
export function MuteToggle({ groupId, muted, onChange, onFail, className }: {
  groupId: string;
  muted: boolean;
  onChange: (muted: boolean) => void;
  onFail: (why: MuteFailure) => void;
  className?: string;
}) {
  const t = useTranslations('groupChat');
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (busy) return;
    const next = !muted;
    setBusy(true);
    onChange(next);
    try {
      const res = await fetch('/api/group-chat/mute', {
        method: 'PUT', headers: await apiHeaders(true), body: JSON.stringify({ groupId, muted: next }),
      });
      if (!res.ok) { onChange(muted); onFail(muteFailure(res.status)); }
    } catch {
      onChange(muted);
      onFail('failed');
    } finally {
      setBusy(false);
    }
  };
  const Icon = muted ? BellOff : Bell;
  return (
    <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); void toggle(); }}
      // A toggle keeps ONE name and says its state with aria-pressed ("mute chat, pressed");
      // a name that flips with the state reads as its opposite (task 262).
      aria-pressed={muted} aria-label={t('mute')} title={muted ? t('unmute') : t('mute')}
      disabled={busy}
      className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full active:bg-page disabled:opacity-50',
        muted ? 'text-ink-400' : 'text-brand', className)}>
      <Icon className="h-5 w-5" aria-hidden />
    </button>
  );
}
