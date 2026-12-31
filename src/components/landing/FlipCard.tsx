'use client';

import { useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { LandingPhoto } from './LandingPhoto';
import type { PhotoName } from './photos';

/**
 * A photo print that turns over to show the words on its back. A mouse turns it by hovering, a
 * finger by tapping, a keyboard with Enter (Escape turns it back). The page holds which card is
 * open, so only one is turned at a time.
 */
export function FlipCard({
  photo, title, subtitle, open, onOpenChange, children,
}: {
  photo: PhotoName; title: string; subtitle?: string;
  open: boolean; onOpenChange: (open: boolean) => void; children: React.ReactNode;
}) {
  const front = useRef<HTMLButtonElement>(null);
  // What the last press came from. Hover already turned the card for a mouse, so its click must
  // not turn it straight back; a click with no press before it is the keyboard or a screen reader.
  const pointer = useRef('');
  return (
    <div
      className={`flip ${open ? 'on' : ''}`}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') onOpenChange(true); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') onOpenChange(false); }}
      onPointerDown={(e) => { pointer.current = e.pointerType; }}
      onClick={(e) => {
        const from = pointer.current;
        pointer.current = '';
        if (from === 'mouse' || (e.target as HTMLElement).closest('a')) return;
        onOpenChange(!open);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        onOpenChange(false);
        front.current?.focus();
      }}
    >
      <div className="in">
        <button ref={front} type="button" className="side front" aria-expanded={open}>
          <span className="ph"><LandingPhoto name={photo} /></span>
          <span className="cap">
            <span><b>{title}</b>{subtitle && <small>{subtitle}</small>}</span>
            <RefreshCw aria-hidden="true" />
          </span>
        </button>
        <div className="side back" inert={!open}>
          <h3>{title}</h3>
          {children}
        </div>
      </div>
    </div>
  );
}
