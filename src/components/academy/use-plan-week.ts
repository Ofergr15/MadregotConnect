'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { planWeekStartOf, shiftWeekStart } from '@/lib/utils';

/** Why the open board must not change its week by itself. 'open' = a question, an editor or the answer of a send is on screen. */
export type BoardHold = 'edits' | 'sending' | 'open' | null;

const CHECK_MS = 20_000;

/** The page's own clock: every 20 seconds, and when the coach comes back to it. It asks the server for nothing. */
function useClock(check: () => void) {
  useEffect(() => {
    const timer = setInterval(check, CHECK_MS);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); window.removeEventListener('focus', check); document.removeEventListener('visibilitychange', check); };
  }, [check]);
}

const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');

/**
 * The week that runs now, for the academy's home: it turns on Sunday 00:00 in Israel, also on a page left open. While something is
 * being sent or edited it waits, and turns when that is over. `now` is when the shown week was read.
 */
export function useRunningWeek(busy: boolean) {
  const [shown, setShown] = useState(() => { const now = new Date(); return { now, week: planWeekStartOf(now) }; });
  const at = useRef({ week: shown.week, busy });
  useEffect(() => { at.current = { week: shown.week, busy }; });
  const check = useCallback(() => {
    const now = new Date();
    const week = planWeekStartOf(now);
    if (week === at.current.week || at.current.busy || typing()) return;
    at.current = { ...at.current, week };
    setShown({ now, week });
  }, []);
  useClock(check);
  useEffect(() => { if (!busy) check(); }, [busy, check]);
  return shown;
}

/** The week of the watches screen: the one that runs now, or the one the coach went to. A send on its way keeps the screen on its week. */
export function useWatchWeek(active: boolean) {
  const [running, setRunning] = useState(() => planWeekStartOf(new Date()));
  /** null = the week that runs now. `byClock`: the week turned during a send, and the coach did not choose to stay. */
  const [chosen, setChosen] = useState<{ week: string; byClock: boolean } | null>(null);
  const [sends, setSends] = useState(0);
  const at = useRef({ running, chosen, busy: false });
  useEffect(() => { at.current = { running, chosen, busy: active && sends > 0 }; });
  const check = useCallback(() => {
    const next = planWeekStartOf(new Date());
    const was = at.current;
    if (next === was.running) return;
    if (was.chosen === null && was.busy) setChosen({ week: was.running, byClock: true });
    else if (was.chosen?.week === next) setChosen(null);
    at.current = { ...was, running: next };
    setRunning(next);
  }, []);
  useClock(check);
  useEffect(() => { if (!active) setChosen((c) => (c?.byClock ? null : c)); }, [active]);
  const setWeek = useCallback((week: string) => {
    check();
    setChosen(week === planWeekStartOf(new Date()) ? null : { week, byClock: false });
  }, [check]);
  const onSending = useCallback((on: boolean) => setSends((n) => Math.max(0, n + (on ? 1 : -1))), []);
  return { week: chosen?.week ?? running, setWeek, onSending };
}

/**
 * The week of "תוכניות": one for the title, "what is missing" and the composer. It is next week from Saturday 20:00 in Israel, also on a
 * page left open, unless the board is held. Then all three stay, and `held` says next week is one tap away.
 */
export function usePlanWeek(active: boolean) {
  const [planWeek, setPlanWeek] = useState(() => getDisplayWeekStart(new Date()));
  /** null = the week that is planned now. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  /** The planned week already runs (from Sunday 00:00), so it is not "next week" any more. */
  const [begun, setBegun] = useState(false);
  const [board, setBoard] = useState<BoardHold>(null);
  const [sends, setSends] = useState(0);
  // What the clock reads when it turns the week, outside any draw.
  const at = useRef({ planWeek, chosen, busy: false });
  useEffect(() => { at.current = { planWeek, chosen, busy: active && (board !== null || sends > 0) }; });

  const check = useCallback(() => {
    const next = getDisplayWeekStart(new Date());
    setBegun(planWeekStartOf(new Date()) >= next);
    const was = at.current;
    if (next === was.planWeek) return;
    // The board stands on the week that was planned until now, with something on it.
    if (was.chosen === null && was.busy) { setChosen(was.planWeek); setHeld(next > was.planWeek); }
    at.current = { ...was, planWeek: next };
    setPlanWeek(next);
  }, []);
  useClock(check);

  // Out of the plans: the next time they open on the week that is planned then.
  useEffect(() => { if (!active) { setChosen(null); setHeld(false); } }, [active]);

  /** Another week, by the coach's own hand. Nothing = the week that is planned now. */
  const setWeek = useCallback((week?: string) => {
    check();
    setChosen(week && week !== getDisplayWeekStart(new Date()) ? week : null);
    setHeld(false);
  }, [check]);
  const onSending = useCallback((on: boolean) => setSends((n) => Math.max(0, n + (on ? 1 : -1))), []);

  return {
    planWeek,
    week: chosen ?? planWeek,
    setWeek,
    /** Set while the week turned and the board did not. */
    held: held && chosen === shiftWeekStart(planWeek, -1) ? { edits: board === 'edits', sending: board === 'sending' || sends > 0, begun } : null,
    /** Something is on the board or on its way. */
    busy: active && (board !== null || sends > 0),
    onBoard: setBoard,
    onSending,
  };
}
