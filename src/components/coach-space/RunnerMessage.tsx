'use client';

// "הודעה" on the runner card (WEB-GAPS #1, native Coach/RunnerView "act-message" + CoachSheets
// messageSheet): compose a note prefilled from why the coach is writing, send it through
// POST /api/coach/message, and say it went. Behind `web_coach_message`, and drawn only for a
// caller that route accepts (staffMayWrite: staff or the super user, not while viewing as).

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Send } from 'lucide-react';
import { useApi } from '@/lib/api';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { useFeature } from '@/lib/features/use-feature';
import { useViewAsReadOnly } from '@/lib/view-as-person';
import { staffMayWrite, type MeForStaffWrite } from '@/lib/coach-space/staff-write';
import { MESSAGE_MAX, firstName, messageBody, messagePrefill } from '@/lib/coach-space/runner-message';

type State = 'closed' | 'open' | 'sending' | 'sent';

export function RunnerMessage({ athleteId, name, recentPain, daysSinceRun }: {
  athleteId: string;
  name: string;
  recentPain: boolean;
  daysSinceRun: number | null;
}) {
  const t = useTranslations('coachSpaceRunnerCard');
  const on = useFeature('web_coach_message');
  const viewingAs = useViewAsReadOnly();
  const { data: me } = useApi<MeForStaffWrite>(on ? '/api/auth/me' : null);
  const [state, setState] = useState<State>('closed');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!on || !staffMayWrite(me, viewingAs)) return null;

  const openComposer = () => {
    const kind = messagePrefill({ recentPain, daysSinceRun });
    const first = firstName(name);
    setText(kind === 'pain' ? t('messagePrefillPain', { name: first }) : kind === 'quiet' ? t('messagePrefillQuiet', { name: first }) : '');
    setError(null);
    setState('open');
  };

  const send = async () => {
    const body = messageBody(athleteId, text);
    if (body === 'empty') { setError(t('messageEmpty')); return; }
    if (body === 'tooLong') { setError(t('messageTooLong', { max: MESSAGE_MAX })); return; }
    setState('sending');
    setError(null);
    try {
      const res = await fetch('/api/coach/message', { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify(body) });
      if (!res.ok) throw new Error(String(res.status));
      setState('sent');
    } catch {
      setError(t('messageFailed'));
      setState('open');
    }
  };

  if (state === 'sent') {
    return (
      <p role="status" className="mt-3 flex min-h-[48px] items-center justify-center gap-1.5 rounded-2xl bg-card text-[14px] font-semibold text-[#1A7F37]">
        <Check className="h-4 w-4" />{t('messageSent')}
      </p>
    );
  }

  if (state === 'closed') {
    return (
      <button type="button" onClick={openComposer}
        className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-2xl bg-card text-[14px] font-semibold text-brand-600">
        <Send className="h-4 w-4 rtl:-scale-x-100" />{t('message')}
      </button>
    );
  }

  return (
    <div className="mt-3 rounded-2xl bg-card p-3.5">
      <b className="text-[14px] font-extrabold text-ink-900" dir="auto">{t('messageTitle', { name })}</b>
      <p className="mt-0.5 text-[12.5px] text-ink-400">{t('messageHint')}</p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={MESSAGE_MAX}
        rows={4}
        dir="auto"
        aria-label={t('messageLabel')}
        placeholder={t('messagePlaceholder')}
        className="mt-2 w-full resize-none rounded-xl border border-[#E5E5EA] bg-page p-2.5 text-[14px] text-ink-900"
      />
      {error && <p role="alert" className="mt-1 text-[12.5px] font-semibold text-accent-red">{error}</p>}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setState('closed')} disabled={state === 'sending'}
          className="min-h-[44px] rounded-xl bg-page text-[14px] font-semibold text-ink-700 disabled:opacity-60">
          {t('messageCancel')}
        </button>
        <button type="button" onClick={send} disabled={state === 'sending'}
          className="min-h-[44px] rounded-xl bg-brand-600 text-[14px] font-bold text-white disabled:opacity-60">
          {state === 'sending' ? t('messageSending') : t('messageSend')}
        </button>
      </div>
    </div>
  );
}
