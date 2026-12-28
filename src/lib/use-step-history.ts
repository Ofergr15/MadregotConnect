'use client';

import { useCallback, useEffect, useRef } from 'react';

/** The steps from the first one to the one on screen, kept in the history entry itself, so a reload still knows them. */
const STEPS = '__formSteps';

function stepsHere<S>(): S[] | null {
  const kept: unknown = (window.history.state as Record<string, unknown> | null)?.[STEPS];
  return Array.isArray(kept) && kept.length ? (kept as S[]) : null;
}

/**
 * One history entry for each step of a form on one page: the phone's back goes one step back and not out of the form.
 * `go` moves to a step, forward with an entry of its own and back by popping the ones above it. The router's own state is
 * carried on, as in use-back-dismiss.ts. `stop` is asked on the browser's Forward only, which passes no button of the
 * form: the step to stay on and what to say there, or null to let it through.
 */
export function useStepHistory<S extends string | number>(first: S, show: (step: S) => void, stop?: (steps: S[]) => { at: S; say: () => void } | null) {
  const steps = useRef<S[]>([first]);
  const showRef = useRef(show);
  showRef.current = show;
  const stopRef = useRef(stop);
  stopRef.current = stop;

  useEffect(() => {
    const page = window.location.pathname;
    const onPop = () => {
      if (window.location.pathname !== page) return; // leaving the form altogether
      const now = stepsHere<S>() ?? [steps.current[0]];
      const held = now.length > steps.current.length ? stopRef.current?.(now) : null;
      const at = held ? now.lastIndexOf(held.at) : -1;
      if (held && at >= 0) {
        steps.current = now.slice(0, at + 1);
        showRef.current(held.at);
        held.say();
        if (at < now.length - 1) window.history.go(at - (now.length - 1));
        return;
      }
      const same = now[now.length - 1] === steps.current[steps.current.length - 1];
      steps.current = now;
      if (!same) showRef.current(now[now.length - 1]);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const go = useCallback((step: S) => {
    const now = steps.current;
    const at = now.lastIndexOf(step);
    if (at >= 0) {
      steps.current = now.slice(0, at + 1);
      if (at < now.length - 1) window.history.go(at - (now.length - 1));
    } else {
      steps.current = [...now, step];
      window.history.pushState({ ...window.history.state, [STEPS]: steps.current }, '');
    }
    showRef.current(step);
  }, []);

  /** After a reload, or Back from another page: the step this entry was on. null = a fresh visit. */
  const resume = useCallback((): S | null => {
    const kept = stepsHere<S>();
    if (!kept) return null;
    steps.current = kept;
    return kept[kept.length - 1];
  }, []);

  /** Whether the form was opened anew, and not by a reload or Back. The entry is marked, so the next time says no. */
  const openedNew = useCallback((): boolean => {
    if (stepsHere<S>()) return false;
    window.history.replaceState({ ...window.history.state, [STEPS]: steps.current }, '');
    return true;
  }, []);

  /** The form is sent: one Back leaves the page, not through its steps. */
  const finish = useCallback(() => {
    const above = steps.current.length - 1;
    steps.current = steps.current.slice(0, 1);
    if (above > 0) window.history.go(-above);
  }, []);

  return { go, resume, openedNew, finish };
}
