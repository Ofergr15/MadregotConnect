'use client';

import { Children, useEffect, useRef, useState } from 'react';
import { LandingPhoto } from './LandingPhoto';
import type { PhotoName } from './photos';

/**
 * On a computer one photo stays in place while the words scroll beside it, and it changes to the
 * photo of the chapter in the middle of the window. Child n goes with photo n. Without script, and
 * on narrow screens, the chapters are an ordinary column.
 */
export function Story({ photos, children }: { photos: readonly PhotoName[]; children: React.ReactNode }) {
  const chapters = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!chapters.current || typeof IntersectionObserver === 'undefined') return;
    const all = [...chapters.current.children];
    // A line across the middle of the window: exactly one chapter crosses it at a time.
    const watch = new IntersectionObserver((seen) => {
      for (const e of seen) if (e.isIntersecting) setNow(all.indexOf(e.target));
    }, { rootMargin: '-50% 0px -50% 0px' });
    all.forEach((el) => watch.observe(el));
    return () => watch.disconnect();
  }, []);
  return (
    <div className="story">
      <div className="chapters" ref={chapters}>{Children.toArray(children)}</div>
      <div className="shots" aria-hidden="true">
        <div>{photos.map((name, i) => <span key={name} className={i === now ? 'on' : ''}><LandingPhoto name={name} /></span>)}</div>
      </div>
    </div>
  );
}
