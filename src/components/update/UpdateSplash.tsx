'use client';

import { useEffect, useRef, useState } from 'react';
import { OpeningArt, PAPER } from '@/components/splash/OpeningArt';
import { cn } from '@/lib/utils';

// The update's loading screen. It IS the app-open splash (AppSplash.tsx): the same paper, logo and map, and the same exit
// (.app-splash-out), so an update reads as the app opening. One difference: how far the yellow line has run is the real progress of
// the update rather than a timer.
//
// `phase`:
//   boot — rendered on every load, hidden unless <html> carries .mc-updating
//          (set by the inline boot script when the page before the reload left
//          a note). That is what covers the gap between the reload and React
//          hydrating: the server paints this at the handover stage, the page is
//          never seen in between.
//   on   — live; the level eases toward `target`.
//   out  — the reveal.

/** Eases the shown value toward the target, so a stage is a movement, not a jump. */
function useTween(target: number): number {
  const [shown, setShown] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      cur.current = target;
      setShown(target);
      return;
    }
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - last) / 190);
      last = now;
      const next = cur.current + (target - cur.current) * k;
      cur.current = Math.abs(target - next) < 0.003 ? target : next;
      setShown(cur.current);
      if (cur.current !== target) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return shown;
}

export function UpdateSplash({
  phase, target, caption,
}: { phase: 'boot' | 'on' | 'out'; target: number; caption: string }) {
  const p = useTween(target);
  return (
    <div
      role={phase === 'boot' ? undefined : 'status'}
      aria-hidden={phase === 'boot' ? true : undefined}
      className={cn('mc-update-splash fixed inset-0 z-[420] flex-col items-center justify-center overflow-hidden', {
        'mc-update-boot': phase === 'boot',
        'app-splash-out': phase === 'out',
      })}
      style={{ background: PAPER }}
    >
      <OpeningArt level={p} />
      <p dir="ltr" className="mt-3.5 text-2xl font-black tabular-nums tracking-tight text-ink-900">
        {Math.round(p * 100)}%
      </p>
      <p className="mt-1.5 text-xs text-ink-500">{caption}</p>
    </div>
  );
}
