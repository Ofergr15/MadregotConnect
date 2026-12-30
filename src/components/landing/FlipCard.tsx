'use client';

import { useState } from 'react';

/**
 * A photo card that turns over to say what is inside. A mouse turns it by hovering, a finger by
 * tapping, a keyboard by focusing it. `hoverOnly` media keeps iOS's sticky hover from holding it open.
 */
export function FlipCard({
  href, title, subtitle, image, items, cta, className = '',
}: {
  href: string; title: string; subtitle: string; image: string; items: string[]; cta: string; className?: string;
}) {
  const [flipped, setFlipped] = useState(false);
  return (
    <div className={`group cursor-pointer [perspective:1000px] ${className}`} onClick={() => setFlipped((f) => !f)}>
      <div
        className={`relative h-full w-full transition-transform duration-500 [transform-style:preserve-3d] motion-reduce:transition-none group-has-[:focus-visible]:[transform:rotateY(180deg)] [@media(hover:hover)]:group-hover:[transform:rotateY(180deg)] ${flipped ? '[transform:rotateY(180deg)]' : ''}`}
      >
        <button
          type="button"
          aria-expanded={flipped}
          className="absolute inset-0 overflow-hidden rounded-card text-start text-white [-webkit-backface-visibility:hidden] [backface-visibility:hidden]"
        >
          <img src={image} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
          <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" aria-hidden="true" />
          <span className="absolute inset-x-0 bottom-0 flex flex-col p-4">
            <span className="text-lg font-black leading-tight">{title}</span>
            <span className="text-13 text-white/85">{subtitle}</span>
          </span>
        </button>
        <div
          className={`absolute inset-0 flex flex-col rounded-card bg-brand-600 p-4 text-white [-webkit-backface-visibility:hidden] [backface-visibility:hidden] [transform:rotateY(180deg)] group-has-[:focus-visible]:pointer-events-auto [@media(hover:hover)]:group-hover:pointer-events-auto ${flipped ? '' : 'pointer-events-none'}`}
        >
          <span className="text-lg font-black leading-tight">{title}</span>
          <ul className="mt-2 divide-y divide-white/20 text-13">
            {items.map((item) => <li key={item} className="py-1.5">{item}</li>)}
          </ul>
          <a
            href={href}
            onClick={(e) => e.stopPropagation()}
            className="mt-auto flex min-h-11 items-center justify-center rounded-pill bg-card px-3 text-13 font-bold text-ink-900 active:scale-[0.98]"
          >
            {cta}
          </a>
        </div>
      </div>
    </div>
  );
}
