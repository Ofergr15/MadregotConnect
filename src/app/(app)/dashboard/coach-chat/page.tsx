'use client';

// Personal AI coach chat (flag `ai_personal_chat`). The member asks about their OWN runs; every guardrail is on the
// server (lib/ai-coach). This page only shows the thread, the one-time consent notice and the day's remaining
// questions. `ph-no-capture` on every root keeps the page out of PostHog: session recordings (posthog.ts masks only what
// is typed, not the text shown) and autocapture both skip it.
// With the flag off the API answers 404 and the page says the coach isn't available.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Send, Sparkles, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { bearerHeaders } from '@/lib/auth/bearer-headers';
import { TEXT_MAX } from '@/lib/ai-coach/limits';
import { useConfirm } from '@/components/ui/ConfirmStrip';

interface Msg { id: string; role: 'user' | 'assistant'; content: string; status: string; createdAt: string }
type Phase = 'loading' | 'off' | 'not_set_up' | 'consent' | 'ready';

function AiAvatar() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/aicoach.png" alt="" className="h-8 w-8 shrink-0 rounded-full border border-white object-cover shadow-sm" />
  );
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });

export default function CoachChatPage() {
  const t = useTranslations('aiCoachChat');
  const { ask, confirmUi } = useConfirm();
  const [phase, setPhase] = useState<Phase>('loading');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [left, setLeft] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [adult, setAdult] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/ai-coach', { headers: await bearerHeaders(false), cache: 'no-store' });
    if (res.status === 404 || res.status === 403) return setPhase('off');
    if (res.status === 503) return setPhase('not_set_up');
    if (!res.ok) return setPhase('off');
    const body = (await res.json()) as { consent: boolean; messages: Msg[]; questionsLeft: number };
    setMessages(body.messages);
    setLeft(body.questionsLeft);
    setPhase(body.consent ? 'ready' : 'consent');
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [messages, sending, notice]);

  const accept = async () => {
    if (!adult) return;
    setNotice(null);
    const res = await fetch('/api/ai-coach/consent', { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify({ adult: true }) });
    if (res.ok) setPhase('ready');
    else setNotice(t('errGeneric'));
  };

  const withdraw = async (deleteChat: boolean) => {
    setWithdrawing(false);
    const res = await fetch(`/api/ai-coach/consent${deleteChat ? '?deleteChat=1' : ''}`, { method: 'DELETE', headers: await bearerHeaders(false) });
    if (!res.ok) return setNotice(t('errGeneric'));
    if (deleteChat) setMessages([]);
    setAdult(false);
    setNotice(null);
    setPhase('consent');
  };

  const send = async (question: string) => {
    const q = question.trim();
    if (!q || sending) return;
    if (q.length > TEXT_MAX) return setNotice(t('errTooLong', { max: TEXT_MAX }));
    setNotice(null);
    setSending(true);
    const mine: Msg = { id: `local-${Date.now()}`, role: 'user', content: q, status: 'pending', createdAt: new Date().toISOString() };
    setMessages((m) => [...m, mine]);
    setText('');
    try {
      const res = await fetch('/api/ai-coach', { method: 'POST', headers: await bearerHeaders(), body: JSON.stringify({ text: q }) });
      const body = (await res.json().catch(() => ({}))) as { reply?: Msg; questionsLeft?: number; code?: string };
      if (body.reply) {
        setMessages((m) => [...m, body.reply!]);
        if (typeof body.questionsLeft === 'number') setLeft(body.questionsLeft);
        return;
      }
      // Not answered: take the question back out and say why.
      setMessages((m) => m.filter((x) => x.id !== mine.id));
      setText(q);
      if (body.code === 'busy') setNotice(t('errBusy'));
      else if (body.code === 'rate_limited') setNotice(t('errRate'));
      else if (body.code === 'daily_limit' || body.code === 'token_budget') { setNotice(t('errDaily')); setLeft(0); }
      else if (body.code === 'too_long') setNotice(t('errTooLong', { max: TEXT_MAX }));
      else if (body.code === 'consent_required') setPhase('consent');
      else if (body.code === 'ai_paused') setNotice(t('errPaused'));
      else if (body.code === 'club_monthly_limit') setNotice(t('errClubLimit'));
      else setNotice(t('errGeneric'));
    } catch {
      setMessages((m) => m.filter((x) => x.id !== mine.id));
      setText(q);
      setNotice(t('errGeneric'));
    } finally {
      setSending(false);
    }
  };

  const clear = async () => {
    const res = await fetch('/api/ai-coach', { method: 'DELETE', headers: await bearerHeaders(false) });
    if (res.ok) setMessages([]);
    else setNotice(t('errGeneric'));
  };

  const header = (
    <>
      <div className="flex h-11 items-center">
        <Link href="/dashboard" className="inline-flex min-h-[44px] items-center text-[17px] text-brand">{t('back')}</Link>
      </div>
      <div className="flex items-center gap-2.5 pb-1">
        <AiAvatar />
        <h1 className="flex-1 truncate text-[26px] font-extrabold text-ink-900">{t('title')}</h1>
        <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2.5 py-1 text-[12px] font-bold text-brand">
          <Sparkles className="h-3.5 w-3.5" aria-hidden />AI
        </span>
      </div>
    </>
  );

  if (phase === 'loading') {
    return <div className="ph-no-capture mx-auto max-w-xl pb-4" dir="rtl">{header}<p className="py-6 text-[15px] text-ink-500">{t('loading')}</p></div>;
  }
  if (phase === 'off' || phase === 'not_set_up') {
    return (
      <div className="ph-no-capture mx-auto max-w-xl pb-4" dir="rtl">
        {header}
        <p className="rounded-2xl bg-card p-4 text-[15px] text-ink-700">{phase === 'off' ? t('unavailable') : t('notSetUp')}</p>
      </div>
    );
  }
  if (phase === 'consent') {
    return (
      <div className="ph-no-capture mx-auto max-w-xl pb-4" dir="rtl">
        {header}
        <div className="mt-2 rounded-2xl bg-card p-4">
          <h2 className="text-[17px] font-bold text-ink-900">{t('consentTitle')}</h2>
          <p className="mt-2 text-[15px] leading-snug text-ink-700">{t('consentBody')}</p>
          <p className="mt-2 text-[15px] leading-snug text-ink-700">{t('consentStored')}</p>
          <label className="mt-3 flex min-h-[44px] items-center gap-2.5 text-[15px] font-bold text-ink-900">
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} className="h-5 w-5 shrink-0" />
            {t('consentAdult')}
          </label>
          <button type="button" onClick={accept} disabled={!adult} className="mt-3 min-h-[44px] w-full rounded-xl bg-brand px-4 text-[15px] font-bold text-white disabled:opacity-50">
            {t('consentAccept')}
          </button>
          {notice && <p role="alert" className="mt-2 text-[13px] text-orange">{notice}</p>}
        </div>
        {messages.length > 0 && (
          <div className="mt-3 rounded-2xl bg-card p-4">
            <p className="text-[15px] leading-snug text-ink-700">{t('keptChat')}</p>
            <button type="button" onClick={() => ask(t('clearConfirm'), () => void clear(), t('clear'))} className="mt-2 min-h-[44px] text-[15px] font-bold text-brand">
              {t('clear')}
            </button>
          </div>
        )}
        {confirmUi}
      </div>
    );
  }

  const suggestions = [t('suggestion1'), t('suggestion2'), t('suggestion3')];
  return (
    <div className="ph-no-capture mx-auto flex max-w-xl flex-col pb-4" dir="rtl">
      {header}
      <div className="flex items-start justify-between gap-2 pb-3">
        <p className="text-[13px] text-ink-500">{t('subtitle')}</p>
        {messages.length > 0 && (
          <button type="button" onClick={() => ask(t('clearConfirm'), () => void clear(), t('clear'))} aria-label={t('clear')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-400">
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>

      <ol className="flex flex-col gap-2.5" aria-live="polite">
        {messages.map((m) => {
          const mine = m.role === 'user';
          return (
            <li key={m.id} className={cn('flex gap-2', mine ? 'flex-row-reverse' : 'flex-row')}>
              {!mine && <AiAvatar />}
              <div className={cn('flex max-w-[82%] flex-col', mine ? 'items-end' : 'items-start')}>
                <div className={cn('rounded-2xl px-3.5 py-2', mine ? 'bg-brand text-white' : 'bg-card text-ink-900')}>
                  {!mine && <b className="block text-[12px] font-bold text-orange">{t('coachName')}</b>}
                  <div className="break-words text-[15px] leading-snug">
                    {/* One block per line, each picking its own direction, so a Hebrew answer with an English figure line reads right. */}
                    {m.content.split('\n').map((line, i) => (
                      <p key={i} dir="auto" className="min-h-[1em] whitespace-pre-wrap">{line}</p>
                    ))}
                  </div>
                </div>
                <small className="px-1 text-[11px] text-ink-400">{timeOf(m.createdAt)}</small>
              </div>
            </li>
          );
        })}
        {sending && (
          <li className="flex gap-2">
            <AiAvatar />
            <div className="rounded-2xl bg-card px-3.5 py-2 text-[15px] text-ink-500">{t('thinking')}</div>
          </li>
        )}
      </ol>

      {left !== 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => send(s)} className="min-h-[36px] rounded-full border border-brand/30 bg-card px-3 text-[13px] font-bold text-brand">
              {s}
            </button>
          ))}
        </div>
      )}

      {notice && <p role="alert" className="mt-3 rounded-xl bg-orange/10 px-3 py-2 text-[13px] text-ink-900">{notice}</p>}

      <form className="mt-3 flex items-end gap-2 rounded-2xl bg-card p-2" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
        <textarea
          rows={1}
          value={text}
          maxLength={TEXT_MAX}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('placeholder')}
          disabled={left === 0}
          className="min-h-[44px] flex-1 resize-none rounded-xl bg-page px-3 py-2.5 text-[15px] text-ink-900 outline-none"
        />
        <button type="submit" disabled={sending || !text.trim() || left === 0} aria-label={t('send')} className="grid h-11 w-11 place-items-center rounded-full bg-brand text-white disabled:opacity-50">
          <Send className="h-5 w-5 -scale-x-100" aria-hidden />
        </button>
      </form>
      <div className="mt-1 flex justify-between px-1 text-[11px] text-ink-400">
        {left !== null && <span>{t('questionsLeft', { count: left })}</span>}
        <span dir="ltr">{t('chars', { count: text.length, max: TEXT_MAX })}</span>
      </div>
      <p className="mt-2 text-center text-[11px] text-ink-400">{t('footer')}</p>
      {withdrawing ? (
        <div role="group" aria-label={t('withdraw')} className="mt-3 rounded-2xl bg-card p-4">
          <p className="text-[15px] leading-snug text-ink-900">{t('withdrawAsk')}</p>
          <div className="mt-3 flex flex-col gap-2">
            <button type="button" onClick={() => void withdraw(true)} className="min-h-[44px] rounded-xl bg-brand px-4 text-[15px] font-bold text-white">{t('withdrawDelete')}</button>
            <button type="button" onClick={() => void withdraw(false)} className="min-h-[44px] rounded-xl bg-page px-4 text-[15px] font-bold text-ink-900">{t('withdrawKeep')}</button>
            <button type="button" onClick={() => setWithdrawing(false)} className="min-h-[44px] px-4 text-[15px] text-ink-500">{t('withdrawCancel')}</button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => setWithdrawing(true)} disabled={sending} className="mx-auto mt-1 min-h-[44px] px-3 text-[13px] text-ink-500 underline disabled:opacity-50">
          {t('withdraw')}
        </button>
      )}
      <div ref={endRef} />
      {confirmUi}
    </div>
  );
}
