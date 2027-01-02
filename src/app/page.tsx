'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getSupabase } from '@/lib/supabase/client';
import { loginErrorText, type LoginErrorText } from '@/lib/auth/login-error';
import { LoadingBlock } from '@/components/ui';
import { EmailCodeSheet } from '@/components/auth/EmailCodeSheet';
import { AccountChoice } from '@/components/auth/AccountChoice';
import { consumeSigninFlag } from '@/lib/auth/login-link';
import { pageOpenedByLink } from '@/lib/install/opened-by-link';
import { InstallGuide } from '@/components/install/InstallGuide';
import { usePreviewOnboardingV2 } from '@/lib/install/v2';
import { detectInstallPlatform } from '@/lib/install/platform';
import { useAppDownload } from '@/lib/install/app-download';
import { NewHome } from '@/components/landing/NewHome';

/** Any trace of a member on this browser: our identity keys, or Supabase's own session. */
function hasBeenSignedIn(): boolean {
  try {
    return Object.keys(localStorage).some((k) => k === 'athlete_id' || k === 'coach_email' || k.startsWith('sb-'));
  } catch {
    return false;
  }
}

export default function HomePage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  // "No Strava? A code by email" (lib/auth/email-code): the way in for a member without Strava.
  const [showEmailCode, setShowEmailCode] = useState(false);
  // The installed site, opened by a sign-in link while somebody is signed in: they choose, instead
  // of landing in that person's feed with a sign-out to look for first.
  const askedToSignIn = useRef(false);
  const [signedInAs, setSignedInAs] = useState<string | null>(null);
  // The installed site, opened by a link to the site's address: the club's page, signed in or not.
  // `club` until they tap the sign-in, which is also a signed-in member's one tap to the feed.
  const [byLink, setByLink] = useState<'club' | 'entered' | 'no' | null>(null);
  // Sign-in is email + code only (2026-11-25): every "כניסה" opens EmailCodeSheet.
  // Strava/Google are no longer sign-in buttons; their routes still serve deep links.
  // /login forwards here with ?signin=1 (lib/auth/login-link) so direct sign-in links open the sheet.
  useEffect(() => {
    const { open, rest } = consumeSigninFlag(window.location.search);
    if (!open) return;
    setShowEmailCode(true);
    askedToSignIn.current = detectInstallPlatform() === 'standalone';
    window.history.replaceState({}, '', rest);
  }, []);
  const v2 = usePreviewOnboardingV2();
  const [installFirst, setInstallFirst] = useState(false);
  const [browserEscape, setBrowserEscape] = useState(false);
  // Once the iPhone app can be downloaded nobody is held to put the website on the home screen first: null = there is no link.
  const realApp = useAppDownload(installFirst);
  useEffect(() => {
    const p = detectInstallPlatform();
    setInstallFirst(v2 && (p === 'ios-safari' || p === 'ios-safari-26' || p === 'ios-safari-compact' || p === 'ios-inapp'));
  }, [v2]);

  // /auth/resolve and the Strava callback both bounce failures back here as
  // ?strava=error&reason=... — previously never read at all, so a failed
  // login just silently dropped the user back on the landing page with the
  // spinner gone and zero explanation of what happened or what to do next.
  // Each reason has its own words since #83; see lib/auth/login-error.
  const [resolveError, setResolveError] = useState<LoginErrorText | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('strava') !== 'error') return;
    setResolveError(loginErrorText(params.get('reason'), params.get('debug')));
    window.history.replaceState({}, '', '/');
  }, []);
  // Closing the sign-in is done with its reason too, or the sheet would stay open.
  const onSheet = (o: boolean) => {
    setShowEmailCode(o);
    if (!o) setResolveError(null);
  };
  // The installed app is for members: it opens on the sign-in itself.
  useEffect(() => {
    const standalone = detectInstallPlatform() === 'standalone';
    const link = pageOpenedByLink(standalone);
    setByLink(link ? 'club' : 'no');
    if (standalone && !link) setShowEmailCode(true);
  }, []);

  // A member who is already in the app must never be shown the login screen.
  // Supabase sessions expire routinely — and iOS evicts them from a standalone
  // PWA's storage on its own schedule — so "no session" is normally not "logged
  // out", it's "session needs re-minting". Landing on the public page instead
  // was actively harmful, not just untidy: its only way back in is the Strava
  // button, and a cross-origin navigation from a standalone PWA opens iOS's
  // in-app browser, so the session gets established in a DIFFERENT storage jar
  // and the app itself is still logged out. Hence the "X" — an app that asked
  // you to leave it to log back into it.
  //
  // trySilentReauth re-mints from the signed httpOnly device cookie and returns
  // null when this browser genuinely never logged in, which is the only case
  // that should see the marketing page.
  useEffect(() => {
    if (byLink === null) return;
    if (byLink === 'club') { setChecking(false); return; }
    let cancelled = false;
    let running = false;
    // Once the device cookie has come back empty, it will stay empty until a
    // login writes one, so don't ask again on every foreground.
    let reauthFailed = false;
    const supabase = getSupabase();

    /**
     * Collect a login that finished in iOS's in-app browser sheet.
     *
     * Returning from that sheet does not reload this page — the app was never
     * unloaded, it was covered — so this has to run on foreground, not just on
     * mount. A missing or stale verifier makes it a no-op, and a 404 from the
     * route is the ordinary answer when nothing is waiting.
     */
    const claimPendingLogin = async (): Promise<boolean> => {
      const { readPendingVerifier, clearPendingVerifier } = await import(
        '@/lib/auth/login-handoff'
      );
      const verifier = readPendingVerifier();
      if (!verifier) return false;
      try {
        const res = await fetch('/api/auth/claim-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ verifier }),
        });
        if (res.status === 404) return false; // still authorising in the sheet
        const data = await res.json();
        if (!res.ok || !data.session?.access_token) {
          clearPendingVerifier();
          return false;
        }
        // Here is the whole point: setSession writes into the app's own storage,
        // which is the partition the sheet could never reach.
        const { error } = await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        clearPendingVerifier();
        return !error;
      } catch {
        return false;
      }
    };

    const goIn = () => {
      if (!askedToSignIn.current) return router.replace('/auth/resolve');
      setSignedInAs(localStorage.getItem('athlete_name') || '');
      setChecking(false);
    };

    const settle = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (cancelled) return;
        if (session) {
          goIn();
          return;
        }
        if (await claimPendingLogin()) {
          if (!cancelled) router.replace('/auth/resolve');
          return;
        }
        if (reauthFailed) {
          setChecking(false);
          return;
        }
        const { trySilentReauth } = await import('@/lib/auth/silent-reauth');
        const token = await trySilentReauth();
        if (cancelled) return;
        if (token) {
          goIn();
        } else {
          // Nobody is signed in: whoever signs in from here on is the one who asked.
          askedToSignIn.current = false;
          reauthFailed = true;
          setChecking(false);
        }
      } finally {
        running = false;
      }
    };

    // A first-time visitor to the website sees the club's page at once; the check for a session
    // goes on behind it. Whoever has been signed in on this browser still waits for the answer.
    if (detectInstallPlatform() !== 'standalone' && !hasBeenSignedIn()) setChecking(false);
    void settle();

    // The sheet closes → the app is visible again → the login is waiting.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void settle();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [router, byLink]);

  // Onboarding v2, install first: on an iPhone browser this page IS the install
  // guide — the login a member makes in Safari would not carry into the app on
  // the home screen (separate storage), so signing in here only means signing in
  // twice. Android shares the login with Chrome and a computer installs nothing,
  // so neither is held. An existing Safari session is not affected: `checking`
  // has already sent a signed-in member on to the feed.
  // Only once they ask to SIGN IN (the sheet below): the landing is also where a
  // newcomer arrives to register, and holding a full-screen install guide in front
  // of someone who hasn't joined yet blocks the "מצטרפים למועדון" button
  // (integration of the 2026-10-10 journey pass).
  if (!checking && installFirst && realApp === null && showEmailCode && !browserEscape) {
    return <InstallGuide canPrompt={false} onLater={() => {}} blocking onEscape={() => setBrowserEscape(true)} />;
  }

  if (checking) {
    return (
      // The "do we already have a session?" frame, so it's part of the cold-open
      // sequence and follows AppSplash's monochrome, not the brand ring the rest
      // of this page's loading states use.
      <div className="min-h-viewport bg-[#F6F5F1] flex items-center justify-center">
        <LoadingBlock tone="ink" />
      </div>
    );
  }

  if (signedInAs !== null) return <AccountChoice name={signedInAs} next="/?signin=1" onStay={() => router.replace('/auth/resolve')} />;

  // The sign-in takes the whole page. A failed one opens it with its reason.
  if (showEmailCode || resolveError) return <EmailCodeSheet open onOpenChange={onSheet} notice={resolveError} />;

  // Everybody else gets the club's landing page. An installed site opens on the sign-in above, and
  // "back" from it, or a link opened in it (byLink), leads here too: there is no second landing page.
  return (
    <NewHome onSignIn={() => { if (byLink === 'club') { setChecking(true); setByLink('entered'); } setShowEmailCode(true); }} />
  );
}
