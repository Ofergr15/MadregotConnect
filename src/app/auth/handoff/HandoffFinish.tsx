'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { handoffCodeFromHash, handoffContext, readPendingVerifier, storePendingCode, type HandoffContext } from '@/lib/auth/login-handoff';

/**
 * Decides whether "close this window" is even true.
 *
 * The page it covers tells the member to close the sheet with the ✕ and let the
 * app finish the login. That is right in exactly one place — the in-app browser
 * sheet iOS forces on a standalone PWA — and the login asks for a handoff
 * unconditionally, so the same page was served to every other context too:
 *
 *   - WhatsApp's in-app browser, which is how the club's invite link actually
 *     gets opened. There is no ✕ anywhere on it.
 *   - an ordinary Safari tab, where the tab IS the app.
 *
 * In both, the instruction is impossible to follow and the screen is a dead end.
 * Reported 2026-09-07 with a screenshot of somebody sitting on it for four
 * minutes.
 *
 * The signal is exact and was already on disk: the PENDING VERIFIER. Whichever
 * browser partition started the login holds it. A sheet never does — it was
 * written in the app's partition, which is the whole reason the handoff exists.
 * So a verifier here means this browser can finish the login itself, and the
 * landing page's own claim does precisely that. No verifier means we really are
 * the sheet, and the ✕ really is the way out.
 *
 * The login also carries a code (`#code=…`, lib/auth/login-handoff-server) that the
 * app has to type before it can collect it. Where this browser started the login,
 * the code is kept beside the verifier and the landing page sends it by itself;
 * anywhere else this page shows it, to be typed in the app.
 */
export function HandoffFinish() {
  const [ctx, setCtx] = useState<HandoffContext>('sheet');
  const [code, setCode] = useState<string | null>(null);
  const t = useTranslations('handoffFinish');

  useEffect(() => {
    const found = handoffCodeFromHash(window.location.hash);
    const next = handoffContext(!!readPendingVerifier(), navigator.userAgent, navigator.maxTouchPoints ?? 0);
    if (found && next === 'finish') storePendingCode(found);
    setCode(found);
    setCtx(next);
    // '/' claims the parked login with the verifier this partition kept — the
    // same path a returning app takes. replace(), so Back cannot land them here
    // again after they are signed in.
    if (next === 'finish') window.location.replace('/');
  }, []);

  // A real iOS sheet with no code: leave the server-rendered "close with the ✕" up.
  if (ctx === 'sheet' && !code) return null;

  if (ctx === 'sheet' && code) {
    return (
      <div className="fixed inset-0 z-10 flex flex-col items-center justify-center bg-page px-6" dir="rtl" data-testid="handoff-code">
        <div className="fixed top-3 start-4 flex items-center gap-2 text-ink-500" aria-hidden="true">
          <span className="text-2xl leading-none">↖</span>
        </div>
        <CodeCard code={code} title={t('codeTitle')} lead={t('codeLead')} after={t('codeClose')} warning={t('codeWarning')} />
      </div>
    );
  }

  // Covers the "close this window" card rather than racing it: the instruction is
  // already painted (it is server-rendered, deliberately, so it survives a bad
  // connection) and it is the wrong thing to leave on screen elsewhere.
  if (ctx === 'finish') {
    return (
      <div className="fixed inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-page px-6" dir="rtl">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
        <p className="text-sm font-medium text-ink-700">{t('finishing')}</p>
      </div>
    );
  }

  // 'browser': a desktop/Android tab with no ✕ and no app underneath — usually
  // the login began on another address, so this tab cannot claim it. Be honest
  // and give one way forward: sign in again from here ('/' stores a verifier in
  // THIS partition, so the second attempt finishes in this tab).
  return (
    <div className="fixed inset-0 z-10 flex flex-col items-center justify-center bg-page px-6" dir="rtl" data-testid="handoff-browser">
      <div className="w-full max-w-sm rounded-3xl bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-ink-900">{t('approved')}</h1>
        {code ? (
          <>
            <p className="mt-3 text-sm leading-relaxed text-ink-700">{t('codeOtherTab')}</p>
            <CodeDigits code={code} />
            <p className="mt-3 text-xs leading-relaxed text-ink-500">{t('codeWarning')}</p>
          </>
        ) : (
          <p className="mt-3 text-sm leading-relaxed text-ink-700">
            {t('otherTab')}
          </p>
        )}
        <Link
          href="/"
          className="mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-full bg-brand-600 px-6 text-sm font-bold text-white"
        >
          {t('continueHere')}
        </Link>
      </div>
    </div>
  );
}

function CodeDigits({ code }: { code: string }) {
  return (
    <p className="ph-no-capture mt-5 select-all font-mono text-4xl font-black tracking-[0.3em] text-ink-900" dir="ltr" data-testid="handoff-code-digits">
      {code}
    </p>
  );
}

function CodeCard({ code, title, lead, after, warning }: { code: string; title: string; lead: string; after: string; warning: string }) {
  return (
    <div className="w-full max-w-sm rounded-3xl bg-white p-8 text-center shadow-sm">
      <h1 className="text-xl font-bold text-ink-900">{title}</h1>
      <p className="mt-3 text-sm leading-relaxed text-ink-700">{lead}</p>
      <CodeDigits code={code} />
      <p className="mt-5 text-sm leading-relaxed text-ink-700">{after}</p>
      <p className="mt-3 text-xs leading-relaxed text-ink-500">{warning}</p>
    </div>
  );
}
