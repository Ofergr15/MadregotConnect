'use client';

import { useEffect, useState } from 'react';
import { hardReload, isStaleBundleError, reloadForStaleBundle } from '@/lib/recover';

/**
 * The screen a user sees when something in the app threw.
 *
 * ⚠️ This file does NOT import next-intl. An error screen must not be able to
 * throw, and reaching for a translation provider is reaching for one more thing
 * that can be the very thing that broke — the boundary above `NextIntlClientProvider`
 * (`global-error.tsx`) would have no messages at all. So the copy comes in as a
 * plain `copy` prop: the boundaries inside the provider render
 * `LocalizedCrashScreen`, which reads `crashScreen.*` from messages/ and passes it
 * down; `global-error` passes nothing and gets `HE_CRASH_COPY`, the Hebrew from
 * messages/he.json kept inline (pinned equal by crashScreenI18n.test.tsx). Same
 * reason there is no `Card`/`Button` import here: plain elements only, so this
 * file's dependencies cannot be the cause of the crash it is reporting.
 *
 * Two different offers, because there are two different failures:
 *  - a stale bundle after a deploy, which `retry()` can never fix (it re-imports
 *    the same dead chunk URL) and only a cache-drop-and-reload will;
 *  - anything else, where re-rendering is a real chance and worth one button.
 */
export type CrashCopy = {
  staleTitle: string;
  staleBody: string;
  title: string;
  body: string;
  retry: string;
  reload: string;
  reloading: string;
  home: string;
};

/**
 * messages/he.json `crashScreen.*`, inline, for the one boundary that renders with
 * no provider above it. Must match he.json exactly — crashScreenI18n.test.tsx.
 */
export const HE_CRASH_COPY: CrashCopy = {
  staleTitle: 'מעדכנים לגרסה החדשה',
  staleBody: 'יצאה גרסה חדשה של האפליקציה. אנחנו טוענים אותה עכשיו — זה ייקח רגע.',
  title: 'משהו נתקע',
  body: 'זו תקלה אצלנו, לא משהו שעשית. אפשר לנסות שוב, ואם זה חוזר — טעינה מחדש כמעט תמיד פותרת.',
  retry: 'נסו שוב',
  reload: 'טעינה מחדש',
  reloading: 'טוען…',
  home: 'חזרה לדף הבית',
};

export function CrashScreen({
  error,
  retry,
  scope,
  copy = HE_CRASH_COPY,
  dir = 'rtl',
}: {
  error: Error & { digest?: string };
  /**
   * Next 16's error-boundary prop: re-fetches and re-renders the failed segment.
   * (`reset` still exists but only clears the error state without re-fetching —
   * see node_modules/next/dist/docs/…/file-conventions/error.md.)
   */
  retry?: () => void;
  /** Where this boundary sits, so a report says which tree died. */
  scope: string;
  /** Translated copy; defaults to the Hebrew, for the boundary with no provider. */
  copy?: CrashCopy;
  dir?: 'rtl' | 'ltr';
}) {
  const stale = isStaleBundleError(error);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    // The console is the only reporting channel this app has. Keep the digest —
    // it is what ties a user's screenshot to a server-side stack in Vercel.
    console.error(`[crash:${scope}]`, error?.message, error?.digest ?? '', error);
    // And to the server (ClientEventReporter, 'mc:crash'): a caught render error never
    // reaches window 'error', so without this a crash left no trace at all (10-18).
    try {
      window.dispatchEvent(new CustomEvent('mc:crash', { detail: `[crash:${scope}] ${error?.message ?? ''} ${error?.digest ?? ''} @ ${(error?.stack || '').split('\n').map((l) => l.trim()).filter((l) => /\d+:\d+/.test(l)).slice(0, 2).map((l) => l.replace(/^.*\/_next\//, '')).join(' | ')}`.slice(0, 500) }));
    } catch { /* reporting must never throw here */ }
  }, [error, scope]);

  // A stale bundle is not a decision to put to the user: nothing else on the page
  // is going to work, and every second spent reading a button is a second the app
  // looks broken. Recover on sight, and keep the button for when it fails.
  useEffect(() => {
    if (!stale) return;
    setWorking(true);
    // Guarded (lib/recover reloadForStaleBundle): a chunk still missing after the
    // reload would otherwise reload this screen forever. Inside the guard the button
    // comes back, and the button itself is not guarded.
    void reloadForStaleBundle().then((reloading) => { if (!reloading) setWorking(false); });
  }, [stale]);

  return (
    <div
      dir={dir}
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: '#DFDFDF',
        fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        color: '#1D1E26',
      }}
    >
      <div style={{ maxWidth: '380px', width: '100%', textAlign: 'center' }}>
        <div
          aria-hidden="true"
          style={{
            width: '56px',
            height: '56px',
            margin: '0 auto 18px',
            borderRadius: '9999px',
            background: '#FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '26px',
            lineHeight: 1,
          }}
        >
          {stale ? '↻' : '!'}
        </div>

        <h1 style={{ fontSize: '22px', fontWeight: 700, margin: '0 0 10px' }}>
          {stale ? copy.staleTitle : copy.title}
        </h1>
        <p style={{ fontSize: '15px', lineHeight: 1.6, color: '#2D2E38', margin: '0 0 22px' }}>
          {stale ? copy.staleBody : copy.body}
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {!stale && retry && (
            <button
              type="button"
              onClick={retry}
              style={{
                appearance: 'none',
                border: 'none',
                borderRadius: '9999px',
                padding: '14px 20px',
                fontSize: '16px',
                fontWeight: 700,
                color: '#FFFFFF',
                background: '#1525FF',
                cursor: 'pointer',
              }}
            >
              {copy.retry}
            </button>
          )}
          <button
            type="button"
            disabled={working}
            onClick={() => {
              setWorking(true);
              void hardReload();
            }}
            style={{
              appearance: 'none',
              borderRadius: '9999px',
              padding: '14px 20px',
              fontSize: '16px',
              fontWeight: 600,
              color: '#1D1E26',
              background: '#FFFFFF',
              border: '1px solid rgba(0,0,0,0.08)',
              cursor: working ? 'default' : 'pointer',
              opacity: working ? 0.6 : 1,
            }}
          >
            {working ? copy.reloading : copy.reload}
          </button>
          {!stale && (
            // A plain <a>, not next/link, on purpose: Link routes client-side through
            // the very router that may be what threw, and would leave the user on the
            // same dead tree. A full document load is the point here.
            // eslint-disable-next-line @next/next/no-html-link-for-pages
            <a
              href="/"
              style={{
                fontSize: '14px',
                fontWeight: 600,
                color: '#4F4F4F', // ink-500: #656565 measured 4.37:1 on this #DFDFDF page (axe, task 68)
                textDecoration: 'none',
                padding: '8px',
              }}
            >
              {copy.home}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
