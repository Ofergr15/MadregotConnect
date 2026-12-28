'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

// Native-feeling "back" affordance for a drill-in detail screen (Profile's
// Personal Info, Settings' sub-tabs, a teammate's profile, ...) — was a bare
// text link before; now a real button (background + press feedback), plus an
// iOS-style edge-swipe-back gesture: a swipe starting near either screen edge
// that travels left fires the same `onBack`, so the gesture works regardless
// of which edge feels like "back" to a given reader.
//
// The chevron sits in a nested span with its own background, so a className
// override can't restyle it — hence the fixed light-system look here.
//
// `href` instead of `onBack`: the same thing as a real link. `swipe={false}`: a screen with typed text, where leaving takes a tap.
export function BackNav({
  label,
  onBack,
  href,
  swipe = true,
  className,
}: {
  label: string;
  className?: string;
  swipe?: boolean;
} & ({ onBack: () => void; href?: undefined } | { href: string; onBack?: undefined })) {
  const link = useRef<HTMLAnchorElement>(null);
  const onBackRef = useRef<() => void>(() => {});
  onBackRef.current = onBack ?? (() => link.current?.click());

  useEffect(() => {
    if (!swipe) return;
    const EDGE = 40; // px from either screen edge to arm the gesture
    const THRESHOLD = 70; // px of net leftward travel to fire
    let startX: number | null = null;
    let armed = false;

    const onTouchStart = (e: TouchEvent) => {
      // A swipe inside an open sheet or dialog is not about the page under it: leaving would lose what was typed there.
      if ((e.target as Element | null)?.closest?.('[role="dialog"]')) { armed = false; startX = null; return; }
      const x = e.touches[0].clientX;
      armed = x < EDGE || x > window.innerWidth - EDGE;
      startX = armed ? x : null;
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!armed || startX == null) return;
      const dx = e.changedTouches[0].clientX - startX;
      startX = null;
      armed = false;
      if (dx < -THRESHOLD) onBackRef.current();
    };

    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchend', onTouchEnd);
    };
  }, [swipe]);

  const look = cn(
    'mb-1 -ms-1 flex items-center gap-1 min-h-[44px] py-1.5 pe-3.5 ps-1.5 rounded-full',
    'bg-card text-brand-600 text-sm font-bold transition-all active:scale-[0.97]',
    className,
  );
  const inner = (
    <>
      <span className="flex items-center justify-center h-7 w-7 rounded-full bg-page">
        <ChevronRight className="h-4 w-4 rotate-180" aria-hidden />
      </span>
      <span>{label}</span>
    </>
  );
  if (href !== undefined) return <Link ref={link} href={href} dir="rtl" className={cn(look, 'w-fit')}>{inner}</Link>;
  return <button type="button" onClick={onBack} dir="rtl" className={look}>{inner}</button>;
}
