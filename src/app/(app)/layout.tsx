'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Header } from '@/components/Header';
import { ViewAsBanner } from '@/components/ViewAsBanner';
import { isViewingPerson } from '@/lib/view-as-person';
import { ShelterBar } from '@/components/shelter/ShelterBar';
import { InstallPrompt } from '@/components/InstallPrompt';
import { PushOptIn } from '@/components/PushOptIn';
import { ConnectDataSourcePopup } from '@/components/ConnectDataSourcePopup';
import { NewRecordSheet } from '@/components/records/NewRecordSheet';
import { StravaAccountConfirm } from '@/components/StravaAccountConfirm';
import { PullToRefresh } from '@/components/PullToRefresh';
import { BottomTabBar } from '@/components/BottomTabBar';
import { PageTransition } from '@/components/PageTransition';
import { FirstRunTour } from '@/components/onboarding/FirstRunTour';
import { InstallStepProvider } from '@/components/onboarding/InstallStepProvider';
import { ExecutionScoreProvider } from '@/components/activity/execution-context';
import { NotificationsStep } from '@/components/onboarding/NotificationsStep';
import { FirstRunFlow } from '@/components/onboarding/FirstRunFlow';
import { SetupGate } from '@/components/setup/SetupGate';
import { ScreenPrefetch } from '@/components/ScreenPrefetch';
import { useSetupCohort } from '@/lib/setup/use-cohort';
import { Spinner } from '@/components/ui';
import { AccessBlocked } from '@/components/AccessBlocked';
import { apiHeaders, useApi } from '@/lib/api';
import { BLOCKED_MEMBERSHIPS } from '@/lib/auth/membership';
import { rememberReturnTo } from '@/lib/auth/return-to';
import { JOIN_TOKEN_KEY, isUnauthorizedError, sessionlessSignInPath } from '@/lib/auth/sessionless';
import { shouldSyncOnOpen, stravaOpenSyncKey } from '@/lib/providers/open-sync';
import { getSupabase } from '@/lib/supabase/client';
import { isStandalone, shouldReturnToPatrick } from '@/lib/patrick/return';
import { primeFeedFirstPage } from '@/lib/feed-client';
import { markAppReady, onAppReady } from '@/lib/app-ready';
import { IphoneAppStrip } from '@/components/install/IphoneAppStrip';
import { PhoneAppStrip, PhoneOpenBeacon } from '@/components/onboarding/PhoneAppStrip';
import { REVIEW_LAST_PATH_KEY } from '@/lib/review-context';
import {
  APP_SCROLL_ID,
  consumeBackNavigation,
  recallAppScroll,
  rememberAppScroll,
  restoreAppScroll,
} from '@/lib/app-scroll';
import { cn } from '@/lib/utils';
import { isStaffOnlyPath, mayOpenStaffPage, type StaffGateMe } from '@/lib/auth/staff-pages';
import { StaffOnlyNotice } from '@/components/StaffOnlyNotice';
import { useShellHeaderHidden } from '@/lib/shell-chrome';

// Shared shell for every signed-in surface — /dashboard/* and /feed — via the
// (app) route group, so navigating between them keeps one mounted layout
// (no auth-spinner flash or Header refetch on feed ↔ dashboard hops).
export default function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  // Back to Patrick after a sign-in that started there (see lib/patrick/return.ts).
  useEffect(() => { if (shouldReturnToPatrick({ standalone: isStandalone() })) router.replace('/patrick'); }, [router]);
  const pathname = usePathname();
  const isRunChat = pathname.startsWith('/dashboard/run-chat/');
  const [authorized, setAuthorized] = useState(false);
  // The first-run tour owns the screen while it runs. The three popups below all
  // ask for something the tour is in the middle of explaining (install, push
  // permission, connect a watch) and any of them can appear on a timer — landing
  // one on top of a spotlight would talk over it, and the push prompt in
  // particular burns a permission you only get to ask for once.
  const [tourActive, setTourActive] = useState(false);
  // None of them while an admin views the app as somebody (lib/view-as-person.ts):
  // each one asks the person for something — a permission, a connection, a tour —
  // and the admin cannot answer for them.
  const [viewingPerson] = useState(isViewingPerson);
  // The required setup (components/setup/SetupGate) owns the screen the same way.
  const [setupActive, setSetupActive] = useState(false);
  // Its members already answered install / notifications / Garmin there: the older asks
  // below stay off for them (lib/setup/use-cohort). Off while unknown, so none flashes.
  const setupCohort = useSetupCohort();
  const olderAsks = setupCohort === false;
  const popupsAllowed = !isRunChat && !tourActive && !viewingPerson && !setupActive;
  // A screen with its own top row (the academy trainee's home) folds the phone header away.
  const headerFolded = useShellHeaderHidden();

  // App-icon badge self-heal. iOS PWAs can't reliably set the badge from a
  // background push, but the foreground path IS reliable — so: clear it when the
  // app is open/foregrounded (notifications seen), and set the real unread count
  // when the app is backgrounded, so the icon is correct whenever you leave.
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return;
    const clear = () => navigator.clearAppBadge().catch(() => {});
    const setFromServer = async () => {
      const id = localStorage.getItem('athlete_id');
      if (!id) { clear(); return; }
      // The icon is this device's, i.e. the admin's — not the viewed person's count.
      if (isViewingPerson()) return;
      try {
        // `keepalive` because this runs while the page is being torn down
        // (pagehide/backgrounding) and apiHeaders() has to await the session
        // first — without it the request can be cancelled before it leaves.
        const res = await fetch(`/api/notifications/unread?athleteId=${id}`, {
          headers: await apiHeaders(),
          keepalive: true,
        });
        if (!res.ok) return; // don't clear the badge on an auth/network failure
        const { count } = await res.json();
        if (count > 0) await navigator.setAppBadge(count);
        else await navigator.clearAppBadge();
      } catch { /* ignore */ }
    };
    clear(); // on mount (app opened)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') clear();
      else setFromServer(); // backgrounding → stamp the current unread count
    };
    document.addEventListener('visibilitychange', onVisibility);
    // `pagehide` as a second trigger alongside `visibilitychange` — some iOS
    // app-switch gestures (fully closing the PWA rather than just backgrounding
    // it) don't reliably fire visibilitychange first, so this is a second
    // chance to stamp the badge before the page context is torn down.
    window.addEventListener('pagehide', setFromServer);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', setFromServer);
    };
  }, []);

  // Breadcrumb for the review screen ("where did it happen?"). Every screen
  // except /dashboard/review itself, so what's stored is always the last screen
  // the user was actually LOOKING at when they decided to report something — by
  // the time the review page mounts, that pathname is gone, and asking somebody
  // to remember which screen broke is exactly the friction that turns a bug
  // report into "something is broken somewhere".
  useEffect(() => {
    if (pathname === '/dashboard/review') return;
    try { sessionStorage.setItem(REVIEW_LAST_PATH_KEY, pathname); } catch { /* private mode */ }
  }, [pathname]);

  // ── SCROLL: TOP ON THE WAY IN, WHERE YOU LEFT IT ON THE WAY BACK ──────────
  // Next scrolls the WINDOW to the top on every navigation, and the window no
  // longer scrolls (see lib/app-scroll.ts) — without a reset here, tapping a
  // link while scrolled halfway down opens the next screen already halfway down.
  // Keyed on pathname only, so changing a tab via ?tab= (settings, profile)
  // keeps your place as before.
  //
  // Forward is a reset and BACK is a restore. This used to be a plain reset in
  // both directions, on the grounds that the router doesn't tell a layout which
  // of the two it just did — but the browser does: `popstate` fires for back and
  // forward and for nothing else. The flag is a timestamp rather than a boolean
  // because a pop that only changes the query string never reaches the effect
  // below (it is keyed on pathname), and a boolean left standing would spend
  // itself on the next forward navigation instead. Stale means expired.
  const poppedAtRef = useRef(0);
  useEffect(() => {
    const onPop = () => { poppedAtRef.current = Date.now(); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Record the offset while the user scrolls, not on the way out: by the time
  // the pathname has changed React has already re-rendered and the container is
  // being reset, so there is nothing left to read. One rAF-coalesced write per
  // frame at most.
  //
  // Listening on the document in the CAPTURE phase rather than on <main>
  // directly, because <main> does not exist yet on a cold open — this layout
  // returns a spinner until the session and /api/auth/me have both answered, and
  // an effect that looked the element up at attach time would find nothing and
  // never look again, losing the offset of the very first screen you land on
  // (which is the one you scroll). Scroll events don't bubble, but they do reach
  // the document in capture, so this survives the element appearing later.
  useEffect(() => {
    let frame = 0;
    const onScroll = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.id !== APP_SCROLL_ID) return;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        rememberAppScroll(pathname, el.scrollTop);
      });
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      if (frame) cancelAnimationFrame(frame);
    };
  }, [pathname]);

  useEffect(() => {
    // Consumed unconditionally rather than short-circuited behind the popstate
    // test: an intent left standing would spend itself on the next forward
    // navigation instead of on this one.
    const wasBackIntent = consumeBackNavigation();
    const wasPop = wasBackIntent || Date.now() - poppedAtRef.current < 1000;
    poppedAtRef.current = 0;
    // restoreAppScroll(0) is the plain reset, so both directions go through it.
    const cancel = restoreAppScroll(wasPop ? recallAppScroll(pathname) : 0);
    return cancel;
  }, [pathname]);

  // getSession() can only ever CONFIRM or turn a browser away here — it can no
  // longer be the thing the first pixel waits for. See `hasLocalIdentity` below
  // for what that cost.
  useEffect(() => {
    const supabase = getSupabase();
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) {
        setAuthorized(true);
      } else {
        const coachEmail = localStorage.getItem('coach_email');
        const athleteId = localStorage.getItem('athlete_id');
        if (coachEmail || athleteId) {
          setAuthorized(true);
        } else {
          // The page they asked for waits for them behind the sign-in. The installed site opens '/' on the sign-in by itself.
          rememberReturnTo(window.location.pathname + window.location.search);
          router.replace(isStandalone() ? '/' : '/?signin=1');
        }
      }
    });
  }, [router]);

  // Does this browser hold ANY claim to an identity? Read straight out of
  // localStorage, in the same effect flush as the mount, so it is known a full
  // async hop before getSession() answers — that one takes auth-js's lock and
  // goes to the NETWORK whenever the access token has expired, which for an app
  // opened once a day is every single cold open (tokens live an hour).
  //
  // It does two things, and it used to do only the first:
  //
  //  1. It lets the membership request below START now, instead of being gated on
  //     `authorized` and turning a cold open into a strict waterfall:
  //     getSession → /api/auth/me → the shell → the screen's own requests.
  //  2. It admits the shell. The gate below held a FULL-SCREEN SPINNER until
  //     getSession() came back, so opening the installed app after a night put a
  //     token refresh — one network round trip, on whatever cellular the member
  //     happens to be on — in front of every screen in the app, with nothing on
  //     screen to look at. Reported as part of 71806857 ("loading screens and
  //     notifications is very slow"). Nothing about the ANSWER changes: these are
  //     the same two keys the getSession fallback above already admits, so the
  //     only browsers affected are ones that were going to be let in regardless,
  //     and the ones that aren't (signed out — clearIdentityKeys() wipes both
  //     keys) still hold no claim and are still redirected out. What changes is
  //     WHEN the shell paints, not WHO gets it.
  //
  // This is not a security boundary and never was: it decides what this device
  // draws, while every route the screens then call verifies the JWT for itself
  // (lib/auth-session.ts). A stale key in localStorage buys a shell full of
  // requests that all answer 401.
  const [hasLocalIdentity, setHasLocalIdentity] = useState(false);
  useEffect(() => {
    try {
      const local = !!(localStorage.getItem('athlete_id') || localStorage.getItem('coach_email'));
      setHasLocalIdentity(local);
      if (local) setAuthorized(true);
    } catch { /* private mode — `authorized` will answer a moment later */ }
  }, []);

  // ── Is this session still a MEMBER? ───────────────────────────────────────
  //
  // The check above only proves a session exists. That is not the same question:
  // an account whose access was removed — or that never finished joining — keeps
  // its session and its localStorage identity, so it used to get this entire
  // shell and then watch every card inside it fail separately (the feed printed
  // the server's raw English "No membership found for this account" under a retry
  // button that could only fail again). The server answers it once, in the same
  // /api/auth/me the Header already fetches, so this costs no extra request.
  //
  // Fails OPEN on purpose: only an explicit non-active answer blocks. A network
  // error, a 401 on the legacy localStorage-only path, or an older deploy that
  // doesn't send `membership` all leave the shell exactly as it was — locking
  // members out of a working club because a fetch failed is the worse bug.
  //
  // A blocked screen POLLS, and only a blocked screen does. Someone waiting for
  // approval sits on that screen with the app open while the coach taps approve on
  // their own phone — and nothing told them. The answer arrived only on a reload,
  // so the real last step of joining the club was "close the app and open it
  // again": nobody thinks to do that, and nothing on screen suggested it. Members
  // poll never (`0`) — there is nothing to wait for, and this route stamps
  // last_seen_at on every call.
  const { data: me, isLoading: meLoading, error: meError } = useApi<{ membership?: string } & StaffGateMe>(
    hasLocalIdentity || authorized ? '/api/auth/me' : null,
    { refreshInterval: (latest) => (latest?.membership && latest.membership !== 'active' ? 30_000 : 0) },
  );
  const blocked = BLOCKED_MEMBERSHIPS.find((m) => m === me?.membership) ?? null;

  // 'pending' is the one blocked state that has a screen of its OWN, and it is a
  // better screen than AccessBlocked: /pending-approval carries the claim form
  // (the way an existing member whose Strava name didn't match gets back to their
  // own account) and the add-to-home-screen card. Two waiting screens meant the
  // person's experience depended on which URL they happened to arrive at — the
  // polling was here and the way out was over there. Send them to the one that
  // has both. It cannot bounce back: that screen only ever navigates once
  // membership turns 'active', which is not a blocked state.
  //
  // The other two stay on AccessBlocked. 'inactive' and 'none' are not waiting for
  // anything, and a screen that promises an approval is coming would be a lie.
  useEffect(() => {
    if (blocked === 'pending') router.replace('/pending-approval');
  }, [blocked, router]);

  // ── A claim with no session behind it (launch BL1) ───────────────────────
  //
  // The join's "later" and Garmin finishes leave only `athlete_id` in
  // localStorage — no Supabase session — so the shell let them in and then every
  // request answered 401 under an endless spinner. The fetcher has already tried
  // the silent re-auth by the time /api/auth/me reports 401, so if getSession()
  // still holds nothing, nothing on this device can recover: send it to the code
  // sign-in, which knows the person by the join token. A 401 with a session still
  // present stays where it is (fails open, as above).
  useEffect(() => {
    if (!isUnauthorizedError(meError)) return;
    let cancelled = false;
    getSupabase().auth.getSession().then(({ data: { session } }) => {
      if (cancelled || session) return;
      let token: string | null = null;
      try { token = localStorage.getItem(JOIN_TOKEN_KEY); } catch { /* private mode */ }
      rememberReturnTo(window.location.pathname + window.location.search);
      router.replace(sessionlessSignInPath(token));
    }).catch(() => { /* leave the shell as it is */ });
    return () => { cancelled = true; };
  }, [meError, router]);

  // ── PULL IN NEW STRAVA RUNS WHEN THE APP OPENS ────────────────────────────
  //
  // Strava has no server-side schedule behind it — the 5-minute cron syncs Garmin
  // and only REPAIRS existing Strava rows, and the webhook that was supposed to
  // replace the dropped poll has never delivered an event (the numbers are in
  // lib/providers/open-sync.ts). So this request is the whole mechanism by which
  // a Strava member's runs reach the club, and until now it existed only inside
  // /dashboard's own effect — a screen the installed app never opens, because the
  // manifest's start_url is /feed. A member who lives in the feed got their
  // history the day they connected and then nothing, with no error anywhere,
  // which is exactly how it was reported: "my workouts aren't coming in".
  //
  // It belongs in the shell rather than on the feed page for the same reason the
  // shell owns the app badge above: every signed-in surface is an app open, and a
  // fix pinned to one more page would break again the next time the front door
  // moves. /dashboard is the one exception — it runs the same sync itself, around
  // a before/after snapshot it needs for the "customize your post" sheet, and both
  // sides now share one cooldown stamp so only one of them spends it.
  //
  // Deliberately fire-and-forget: nothing on screen waits for it, the route is a
  // no-op returning `{synced:0}` for a member with no Strava credential, and a new
  // run appearing needs the next render pass anyway (the feed's own SWR read), not
  // a response body. Failure re-arms rather than being surfaced — a member cannot
  // act on "Strava didn't answer", and the profile screen's connection pill is
  // where a genuinely refused credential gets said out loud (migration 101).
  useEffect(() => {
    if (!authorized || blocked || pathname === '/dashboard') return;
    let cancelled = false;
    (async () => {
      let key: string | null = null;
      try {
        const athleteId = localStorage.getItem('athlete_id');
        // No athlete row (a pure-admin account) records no runs anywhere, and the
        // super user's "view as" preview is read-only — the sync POST is blocked
        // for it, so asking would only ever collect a 403.
        if (!athleteId || localStorage.getItem('view_as_role') || isViewingPerson()) return;
        key = stravaOpenSyncKey(athleteId);
        if (!shouldSyncOnOpen(localStorage.getItem(key), Date.now())) return;
        // Stamped BEFORE the request, so React Strict Mode's double effect and a
        // fast feed↔profile hop cannot each launch their own sync.
        localStorage.setItem(key, String(Date.now()));
      } catch {
        return; // private mode: no stamp to read and none to write, so don't ask
      }
      // After the first screen is up: this POST (Strava's API behind it, ~1.2 s) went out
      // with the screen's own reads and competed with them on every open.
      await new Promise<void>((resolve) => { onAppReady(() => setTimeout(resolve, 1500)); });
      if (cancelled) return;
      try {
        const res = await fetch('/api/strava/sync-activities', {
          method: 'POST',
          headers: await apiHeaders(),
          body: JSON.stringify({ athleteId: localStorage.getItem('athlete_id') }),
        });
        if (!res.ok) throw new Error(`Strava sync ${res.status}`);
      } catch {
        // Re-arm so the next app open tries again instead of waiting out a
        // cooldown that bought nothing.
        if (!cancelled && key) {
          try { localStorage.removeItem(key); } catch { /* private mode */ }
        }
      }
    })();
    return () => { cancelled = true; };
  }, [authorized, blocked, pathname]);

  // While the gate below waits on /api/auth/me, start the feed's first page so
  // the two requests overlap instead of running back to back. Only on /feed
  // (the installed app's front door) and only while actually waiting: once
  // `me` is cached the feed mounts at once and fetches for itself.
  const gateWaiting = authorized && meLoading && !me;
  useEffect(() => {
    if (gateWaiting && pathname === '/feed') primeFeedFirstPage();
  }, [gateWaiting, pathname]);

  // The splash waits for "something real on screen" (lib/app-ready). The feed
  // raises it itself once its cards are up; every other screen counts as ready
  // the moment the gate opens, which is when its shell renders.
  useEffect(() => {
    if (authorized && !gateWaiting && pathname !== '/feed') markAppReady();
  }, [authorized, gateWaiting, pathname]);

  // Held behind the same spinner as the session check rather than swapped in
  // after the fact: a revoked member should never see a flash of the feed they
  // just lost.
  //
  // This is a full round trip with nothing on screen, so it used to be THE cost of
  // every reload. It isn't any more: the SWR cache is persistent (lib/swr-persist),
  // so `me` is already there on the second open onward and this gate passes
  // without waiting. Only a genuinely first open on a device pays it.
  if (!authorized || (meLoading && !me)) {
    return (
      // Ink, not brand: this is the frame immediately after AppSplash on a cold
      // open, and the splash is monochrome. A blue ring here was the one spot of
      // colour in the whole launch sequence.
      <div className="min-h-[100dvh] bg-page flex items-center justify-center">
        <Spinner size={32} tone="ink" />
      </div>
    );
  }

  // Held on the spinner rather than flashing AccessBlocked's "waiting" copy for
  // the frame before the effect above navigates — two different waiting screens in
  // quick succession is the kind of stutter that reads as a broken app.
  if (blocked === 'pending') {
    return (
      <div className="min-h-[100dvh] bg-page flex items-center justify-center">
        <Spinner size={32} tone="ink" />
      </div>
    );
  }
  // With the banner: viewing an inactive/unknown member must still offer "יציאה".
  if (blocked) return (<><ViewAsBanner /><AccessBlocked membership={blocked} /></>);

  return (
    // Wraps the whole shell so InstallPrompt, PushOptIn and FirstRunTour read
    // ONE answer to "has this device answered the add-to-home-screen step?".
    // That is what puts the three in order — install, then the tour, then the
    // setup checklist — instead of three components each deciding on a timer.
    <InstallStepProvider>
      <div
        // Exactly one viewport tall and never overflowing — the document does
        // not scroll inside the app, <main> does. That is what finally stops the
        // bottom tab bar drifting on iOS: a bar that is a flex sibling of the
        // scroll container is never aligned to a moving viewport edge. See
        // lib/app-scroll.ts for the full reasoning and for what it costs.
        // Run-chat has always had this shape; now every screen shares it.
        className="flex flex-col h-[100dvh] overflow-hidden"
      >
        <PullToRefresh />
        <div className={isRunChat || headerFolded ? 'hidden md:contents' : 'contents'}>
          <Header />
        </div>
        <ViewAsBanner />
        <ShelterBar bare={isRunChat || headerFolded} />
        {popupsAllowed && olderAsks && <InstallPrompt />}
        {/* Step 3 of the first run. Ordered after InstallPrompt for the same
            reason it checks `installAnswered` itself: on iOS a subscription made
            from a Safari tab is page-origin forever. It can't collide with
            PushOptIn below — that banner additionally requires the
            `push_optin_trigger` flag, which only the feedback page sets, long
            after onboarding. */}
        {/* Onboarding v2: the welcome → notifications → tour sequence (FirstRunFlow). */}
        {popupsAllowed && olderAsks && <FirstRunFlow />}
        {popupsAllowed && olderAsks && <NotificationsStep />}
        {popupsAllowed && <PushOptIn />}
        {/* Ordered before the connect nudge, and it silences that nudge for the
            session while it is up: "is this the right account?" has to be settled
            before "connect something else", and a Strava-only member is eligible
            for both. */}
        {popupsAllowed && <StravaAccountConfirm />}
        {/* For the required setup's members too: it has no watch step, so this is where theirs is asked for. */}
        {popupsAllowed && setupCohort !== null && <ConnectDataSourcePopup afterSetup={setupCohort} />}
        {/* A record broken since the last open: once, then the record's timeline. */}
        {popupsAllowed && <NewRecordSheet />}
        {!isRunChat && !viewingPerson && !setupActive && <FirstRunTour onActiveChange={setTourActive} />}
        {!isRunChat && !viewingPerson && <SetupGate onActive={setSetupActive} />}
        <ScreenPrefetch />
        <main
          // THE scroll container for the whole app — see lib/app-scroll.ts.
          // `min-h-0` is load-bearing: without it a flex child refuses to shrink
          // below its content and the overflow escapes back to the document,
          // which is exactly the state this change exists to prevent.
          id={APP_SCROLL_ID}
          className={cn(
            'w-full flex-1 min-h-0 overscroll-contain',
            isRunChat
              // Run-chat manages its own internal panes and must NOT scroll here.
              ? 'overflow-hidden p-0 md:mx-auto md:max-w-7xl md:px-6 md:pt-5 md:pb-8 lg:px-8'
              // No bottom reservation for the bar: it is a flex sibling below
              // this box, so it occupies real layout space and can't overlap.
              : 'overflow-y-auto mx-auto max-w-7xl px-4 pt-5 pb-4 sm:px-6 md:pb-8 lg:px-8',
          )}
        >
          {/* One accuracy-ring cache for every signed-in screen. Mounted here, in
              the shell that survives a feed ↔ dashboard hop, so a page of cards
              fetches its scores in ONE request and keeps them across navigation. */}
          {/* Computer only: "the app on your phone isn't installed yet". The beacon is
              its other half: on a phone it records that the app ran there. */}
          <PhoneOpenBeacon />
          {!isRunChat && <PhoneAppStrip />}
          {/* iPhone only, on the first screens, for whoever the server says may have the app and has not. */}
          {popupsAllowed && me && !setupActive && <IphoneAppStrip />}
          <ExecutionScoreProvider>
            {isStaffOnlyPath(pathname) && !mayOpenStaffPage(me, pathname!)
              ? <StaffOnlyNotice />
              : isRunChat ? children : <PageTransition>{children}</PageTransition>}
          </ExecutionScoreProvider>
        </main>
        {!isRunChat && <BottomTabBar />}
      </div>
    </InstallStepProvider>
  );
}
