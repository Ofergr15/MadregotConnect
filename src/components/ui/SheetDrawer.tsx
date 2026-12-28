'use client';

import { useRef } from 'react';
import { Drawer } from 'vaul';
import { cn } from '@/lib/utils';
import { useBackDismiss } from '@/lib/use-back-dismiss';

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Asked before Escape, Back, a tap outside or a drag closes the sheet. False: it stays open, and the caller shows its question. */
  beforeClose?: () => boolean;
  title?: React.ReactNode;
  leadingAction?: React.ReactNode;
  trailingAction?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Overrides the centred title's look (the plain-title variant only) — e.g. a start-aligned heading. */
  titleClassName?: string;
}

// Native-style bottom sheet (Phase 3) built on vaul: grabber handle, drag/
// swipe-down-to-dismiss, backdrop, and built-in focus trap + Escape + aria-modal
// (fixing the a11y gap where ~20 hand-rolled `fixed inset-0` modals had no dialog
// semantics). Replaces centered web dialogs. RTL-safe (vertical drag only).
//
// Don't import this directly — use `Sheet` from './Sheet', which has the same
// props and defers this module (and the 84 KB of vaul + radix-dialog behind it)
// off the initial page load. See that file for why.
export function SheetDrawer({
  open,
  onOpenChange,
  beforeClose,
  title,
  leadingAction,
  trailingAction,
  children,
  footer,
  className,
  bodyClassName,
  titleClassName,
}: SheetProps) {
  // vaul already handles Escape and the swipe-down drag; this adds the third way
  // out of a sheet, which on a phone is the main one — the back gesture. Every
  // sheet in the app renders through this component, so they all get it at once.
  useBackDismiss(open, () => onOpenChange(false), beforeClose);

  const content = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const change = (next: boolean) => {
    if (!next && beforeClose && !beforeClose()) {
      // A drag leaves the drawer where the finger let go, and vaul only moves it back when the drag was too short to close.
      if (content.current?.style.transform) { content.current.style.transition = 'transform 0.3s'; content.current.style.transform = 'translate3d(0, 0, 0)'; }
      if (overlay.current?.style.opacity) overlay.current.style.opacity = '1';
      return;
    }
    onOpenChange(next);
  };

  return (
    <Drawer.Root open={open} onOpenChange={change} shouldScaleBackground>
      <Drawer.Portal>
        <Drawer.Overlay ref={overlay} className="fixed inset-0 z-[300] bg-black/60 backdrop-blur-sm" />
        <Drawer.Content
          ref={content}
          className={cn(
            'fixed bottom-0 inset-x-0 z-[310] flex flex-col outline-none',
            'rounded-t-card border-t border-page bg-card',
            // dvh, not vh: on iOS `100vh` is the tall viewport measured with the
            // URL bar hidden, so a `vh`-capped sheet is taller than the screen
            // actually is and its footer sits under the browser chrome.
            'max-h-[92dvh] pb-[env(safe-area-inset-bottom)]',
            className
          )}
        >
          <div className="mx-auto mt-2.5 mb-1 h-1.5 w-10 rounded-full bg-ink-300" />
          {(leadingAction || trailingAction) ? (
            <div className="grid grid-cols-[1fr_auto_1fr] items-center border-b border-page px-4 pb-3 pt-1">
              <div className="justify-self-start">{leadingAction}</div>
              {title && (
                <Drawer.Title className="text-base font-bold text-center text-ink-900">
                  {title}
                </Drawer.Title>
              )}
              <div className="justify-self-end">{trailingAction}</div>
            </div>
          ) : title ? (
            <Drawer.Title className={cn('px-5 pt-2 pb-1 text-base font-bold text-center text-ink-900', titleClassName)}>
              {title}
            </Drawer.Title>
          ) : null}
          <div className={cn('overflow-y-auto px-4 pb-4 pt-2', bodyClassName)}>{children}</div>
          {footer}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
