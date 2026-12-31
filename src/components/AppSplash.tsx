'use client';

import { useEffect, useState } from 'react';
import { onAppReady } from '@/lib/app-ready';
import { OpeningArt, PAPER } from './splash/OpeningArt';

// App-open loading splash: the new opening (31.12). The MADREGOT CLUB logo over the map, and the run draws itself in yellow, as in the
// app's opening film (components/splash/OpeningArt).
//
// Shows once per browser session (cold open / PWA launch), never on client-side route transitions. The landing page hides it.
//
// Ends when the app is READY, not on a clock (lib/app-ready): a returning member whose feed is saved on the device sees it in a few
// hundred ms. The timer below is the CAP, so an open never waits longer than that; reaching ready early just fades mid-line.
//
// Timing (the cap): entrance 1150ms + hold 150ms -> start fade; fade 320ms -> unmount. 1150ms is when the line is fully drawn:
// it has to move together with .opening-line in globals.css.
const ENTRANCE_MS = 1150;
const HOLD_MS = 150;
const FADE_MS = 320;
// Leaving because the app is ready (not because the cap ran out) means there is
// already a feed under the logo, so the fade is a quick reveal, not a scene change.
const FAST_FADE_MS = 180;
const SESSION_KEY = 'app_splash_shown';

// Whether this JS runtime has already kicked the animation off. Module scope, so
// it survives a remount but not a page load — which is exactly the distinction
// the sessionStorage check below can't make on its own.
//
// Without it, React StrictMode's dev-only mount/unmount/remount means pass 1
// writes SESSION_KEY and pass 2 reads it back and skips, so the splash never
// plays in `next dev` at all — only in a production build. That made the thing
// impossible to iterate on locally.
let startedInThisRuntime = false;

export function AppSplash() {
  // Renders visible on the very first paint (server + client identical, so no
  // hydration mismatch). The decision to skip/animate happens in effects only.
  const [phase, setPhase] = useState<'in' | 'out' | 'done'>('in');
  const [fast, setFast] = useState(false);
  useEffect(() => {
    // Already shown this session (e.g. locale reload) -> skip instantly. Our own
    // key from a moment ago doesn't count, hence the runtime flag.
    if (!startedInThisRuntime && sessionStorage.getItem(SESSION_KEY)) {
      setPhase('done');
      return;
    }
    startedInThisRuntime = true;
    sessionStorage.setItem(SESSION_KEY, '1');

    let toOut: ReturnType<typeof setTimeout> | null = setTimeout(() => leave(false), ENTRANCE_MS + HOLD_MS);
    let toDone: ReturnType<typeof setTimeout> | null = null;
    const leave = (early: boolean) => {
      if (toDone) return;
      if (toOut) { clearTimeout(toOut); toOut = null; }
      setFast(early);
      setPhase('out');
      toDone = setTimeout(() => setPhase('done'), early ? FAST_FADE_MS : FADE_MS);
    };
    const off = onAppReady(() => leave(true));
    return () => {
      off();
      if (toOut) clearTimeout(toOut);
      if (toDone) clearTimeout(toDone);
    };
  }, []);

  if (phase === 'done') return null;

  return (
    <div
      aria-hidden="true"
      // `app-splash-layer` is the CSS-only failsafe (see globals.css): it takes
      // this layer away on its own at 4s even if none of the JS below ever runs.
      className={`app-splash-layer fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden ${
        phase === 'out' ? (fast ? 'app-splash-out app-splash-out-fast' : 'app-splash-out') : ''
      }`}
      style={{ background: PAPER }}
    >
      <OpeningArt />
    </div>
  );
}
