import { useEffect, useState } from 'react';

/**
 * Something on the screen is not saved (`on`): leaving asks first. A closed or reloaded page gets the browser's own
 * question; a link inside the app, and whatever is given to `guard`, get `asking` for the screen to ask with.
 * The phone's back gesture is not caught: a page inside the app has no way to stop it.
 */
export function useLeaveWarning(on: boolean, go: (href: string) => void) {
  const [asking, setAsking] = useState<{ leave: () => void } | null>(null);
  useEffect(() => {
    if (!on) return;
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.hasAttribute('download') || (a.target && a.target !== '_self')) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      setAsking({ leave: () => go(`${to.pathname}${to.search}${to.hash}`) });
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => { window.removeEventListener('beforeunload', unload); document.removeEventListener('click', click, true); };
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  return { asking, stay: () => setAsking(null), guard: (leave: () => void) => (on ? setAsking({ leave }) : leave()) };
}
