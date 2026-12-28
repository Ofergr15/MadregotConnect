'use client';

import { useTranslations } from 'next-intl';
import type { MessageApproval } from '@/lib/plan-builder/message-approval';
import { LINE_MAX, type Message, type Slot } from '@/lib/web-admin/week-send';

/** The coach's own line for each workout in "your workouts are on the watch", and the messages as they will be read. */
export function WeekSendLines({ waits, either, slots, typed, messages, disabled, dayName, onType }: {
  /** The message waits for an approval, or (`unread`) may. */ waits: MessageApproval | undefined;
  /** One of the messages goes, by what is on the watch already. */ either: boolean; slots: Slot[]; typed: Record<string, string>; messages: Message[]; disabled: boolean; dayName: (day: number) => string; onType: (key: string, value: string) => void;
}) {
  const t = useTranslations('webAdmin.week.send.lines');
  return (
    <div className="space-y-2">
      <p className="font-bold">{t('title')}</p>
      <p className="text-ink-700">{t(waits ? 'hintWaits' : 'hint', { max: LINE_MAX })}</p>
      {slots.map((s) => (
        <label key={s.key} className="block">
          <span className="text-ink-700">{dayName(s.day)} · <bdi>{s.names.join(', ')}</bdi></span>
          <input type="text" dir="auto" maxLength={LINE_MAX} disabled={disabled} placeholder={waits ? undefined : s.auto} value={typed[s.key] ?? ''} onChange={(e) => onType(s.key, e.target.value)}
            className="mt-1 block min-h-11 w-full max-w-xl rounded-lg border border-page bg-card px-3 text-ink-900" />
        </label>
      ))}
      <p className="font-bold">{t(waits === 'unread' ? 'readIfWaits' : 'read')}</p>
      {either && <p className="text-ink-700">{t('either')}</p>}
      {messages.map((m) => (
        <div key={`${m.title}|${m.body}`} className="max-w-xl rounded-lg bg-page px-3 py-2">
          {messages.length > 1 && !either && <p className="text-ink-700"><bdi>{m.names.join(', ')}</bdi></p>}
          <p dir="auto" className="font-bold">{m.title}</p>
          <p dir="auto">{m.body}</p>
        </div>
      ))}
    </div>
  );
}
