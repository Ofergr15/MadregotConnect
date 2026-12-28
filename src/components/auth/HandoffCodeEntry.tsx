'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';

/**
 * Asks for the code the end of a Strava login showed, so the app can collect that login
 * (lib/auth/login-handoff-server). Shown by the landing page when /api/auth/claim-login
 * answers `code_required`. The session itself is set by the caller, in the app's own
 * storage, exactly as the code-less claim used to.
 */
export function HandoffCodeEntry({
  verifier,
  onSession,
  onClose,
}: {
  verifier: string;
  onSession: (s: { access_token: string; refresh_token: string }) => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useTranslations('handoffFinish');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [spent, setSpent] = useState(false);

  const digits = code.replace(/\D/g, '').slice(0, 6);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (digits.length !== 6 || busy || spent) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/auth/claim-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verifier, code: digits }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.session?.access_token) {
        if (await onSession(data.session)) return;
        setMessage(t('enterFailed'));
        return;
      }
      if (res.status === 403 && typeof data.attemptsLeft === 'number' && data.attemptsLeft > 0) {
        setCode('');
        setMessage(t('enterWrong', { left: data.attemptsLeft }));
        return;
      }
      // No answer from the server or from what stands before it: the login may still be waiting, so the same code can be sent again.
      if (res.status > 500) {
        setMessage(t('enterFailed'));
        return;
      }
      setSpent(true);
      setMessage(t('enterExpired'));
    } catch {
      setMessage(t('enterFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#f0f0f0] px-6" dir="rtl" data-testid="handoff-code-entry">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl bg-white p-7 text-center shadow-lg">
        <h2 className="text-lg font-bold text-ink-900">{t('enterTitle')}</h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-700">{t('enterLead')}</p>
        <label className="sr-only" htmlFor="handoff-code">{t('enterLabel')}</label>
        <input
          id="handoff-code"
          value={digits}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          dir="ltr"
          disabled={spent}
          placeholder={t('enterLabel')}
          className="mt-5 w-full rounded-2xl border border-black/10 px-4 py-3 text-center font-mono text-2xl tracking-[0.3em] text-ink-900 placeholder:text-sm placeholder:tracking-normal"
        />
        {message ? <p className="mt-3 text-sm text-red-700" role="alert">{message}</p> : null}
        <button
          type="submit"
          disabled={digits.length !== 6 || busy || spent}
          className="mt-5 inline-flex min-h-[44px] w-full items-center justify-center rounded-full bg-brand-600 px-6 text-sm font-bold text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : t('enterSubmit')}
        </button>
        <button type="button" onClick={onClose} className="mt-3 min-h-[44px] w-full text-sm font-semibold text-ink-500">
          {t('enterCancel')}
        </button>
      </form>
    </div>
  );
}
