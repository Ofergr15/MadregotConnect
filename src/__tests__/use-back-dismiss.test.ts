// @vitest-environment happy-dom
/**
 * Back closes an overlay instead of leaving the page (src/lib/use-back-dismiss.ts).
 * The hook runs for real against a synthetic history whose back() lands a task later,
 * as a browser's does. The gate's basic push/settle rules are in academyLaunchFixes.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, Fragment, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterOverlayClosed, createBackGate, useBackDismiss } from '@/lib/use-back-dismiss';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A history stack: `stack` is every entry's state, `at` is where the page stands. */
function fakeHistory(initial: unknown) {
  const h = {
    stack: [initial] as unknown[],
    at: 0,
    get state() { return h.stack[h.at]; },
    pushState: vi.fn((state: unknown) => {
      h.stack = [...h.stack.slice(0, h.at + 1), state];
      h.at += 1;
    }),
    back: vi.fn(() => {
      setTimeout(() => {
        if (h.at === 0) return;
        h.at -= 1;
        window.dispatchEvent(new Event('popstate'));
      }, 5);
    }),
  };
  return h;
}

type Sheet = { open: boolean; onDismiss: () => void; mayDismiss?: () => boolean };
function Overlay({ open, onDismiss, mayDismiss }: Sheet) {
  useBackDismiss(open, onDismiss, mayDismiss);
  return null;
}

let hist: ReturnType<typeof fakeHistory>;
let root: Root;
const flush = () => act(() => { vi.runAllTimers(); });
/** Async flush: also runs the promise callbacks the gate queues behind a pending back(). */
const settle = () => act(async () => { await vi.runAllTimersAsync(); });
const render = (...sheets: Sheet[]) =>
  act(() => root.render(createElement(Fragment, null, ...sheets.map((s, i) => createElement(Overlay, { key: i, ...s })))));

beforeEach(() => {
  vi.useFakeTimers();
  hist = fakeHistory({ tree: 'next-router' });
  vi.stubGlobal('history', hist);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  act(() => root.unmount());
  await settle(); // the gate is module-wide: leave nothing in flight for the next test
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useBackDismiss', () => {
  it('pushes nothing while closed', () => {
    render({ open: false, onDismiss: vi.fn() });
    flush();
    expect(hist.pushState).not.toHaveBeenCalled();
    expect(hist.back).not.toHaveBeenCalled();
  });

  it('pushes one entry on open, keeps the router state and does not change the address', () => {
    render({ open: true, onDismiss: vi.fn() });
    flush();
    expect(hist.pushState).toHaveBeenCalledTimes(1);
    expect(hist.pushState).toHaveBeenCalledWith({ tree: 'next-router', __overlayDepth: 1 }, '');
  });

  it('works on an entry with no state at all', () => {
    hist.stack = [null];
    render({ open: true, onDismiss: vi.fn() });
    flush();
    expect(hist.state).toEqual({ __overlayDepth: 1 });
  });

  it('pushes once under StrictMode double effects', () => {
    act(() => root.render(createElement(StrictMode, null, createElement(Overlay, { open: true, onDismiss: vi.fn() }))));
    flush();
    expect(hist.pushState).toHaveBeenCalledTimes(1);
  });

  it('a re-render with a new callback pushes nothing more, and Back calls the latest one', () => {
    const first = vi.fn();
    const latest = vi.fn();
    render({ open: true, onDismiss: first });
    flush();
    render({ open: true, onDismiss: latest });
    flush();
    expect(hist.pushState).toHaveBeenCalledTimes(1);
    hist.back();
    flush();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it('Back dismisses, and the close that follows does not go back a second time', () => {
    const onDismiss = vi.fn(() => root.render(createElement(Fragment, null, createElement(Overlay, { key: 0, open: false, onDismiss }))));
    render({ open: true, onDismiss });
    flush();
    hist.back(); // the user
    flush();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(hist.back).toHaveBeenCalledTimes(1);
    expect(hist.at).toBe(0);
  });

  it('closing by a tap pops its own entry without dismissing again', async () => {
    const onDismiss = vi.fn();
    render({ open: true, onDismiss });
    flush();
    render({ open: false, onDismiss });
    expect(hist.back).toHaveBeenCalledTimes(1);
    await settle();
    expect(hist.at).toBe(0);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('opened and closed before the push ran: history is untouched', () => {
    render({ open: true, onDismiss: vi.fn() });
    render({ open: false, onDismiss: vi.fn() });
    flush();
    expect(hist.pushState).not.toHaveBeenCalled();
    expect(hist.back).not.toHaveBeenCalled();
  });

  it('closed by a link inside the overlay: no back(), so the navigation survives', () => {
    document.body.innerHTML = '<a href="#next"><span id="label">Next</span></a>';
    render({ open: true, onDismiss: vi.fn() });
    flush();
    document.getElementById('label')!.click();
    render({ open: false, onDismiss: vi.fn() });
    flush();
    expect(hist.back).not.toHaveBeenCalled();
  });

  it('a plain button closes it with back(), and a link tap from a past opening is forgotten', async () => {
    document.body.innerHTML = '<a id="link" href="#next">Next</a><button id="x">Close</button>';
    const sheet = { onDismiss: vi.fn() };
    render({ open: true, ...sheet });
    flush();
    document.getElementById('link')!.click();
    render({ open: false, ...sheet });
    flush();
    render({ open: true, ...sheet });
    flush();
    document.getElementById('x')!.click();
    render({ open: false, ...sheet });
    expect(hist.back).toHaveBeenCalledTimes(1);
    await settle();
  });

  it('closed after the address changed: leaves the new page alone', () => {
    vi.stubGlobal('location', { href: 'https://club.test/feed' });
    render({ open: true, onDismiss: vi.fn() });
    flush();
    vi.stubGlobal('location', { href: 'https://club.test/dashboard' });
    render({ open: false, onDismiss: vi.fn() });
    flush();
    expect(hist.back).not.toHaveBeenCalled();
  });

  it('two stacked overlays: each Back closes only the top one', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render({ open: true, onDismiss: outer }, { open: false, onDismiss: inner });
    flush();
    render({ open: true, onDismiss: outer }, { open: true, onDismiss: inner });
    flush();
    expect(hist.state).toMatchObject({ __overlayDepth: 2 });

    hist.back();
    flush();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();

    hist.back();
    flush();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it.each([['above', true], ['below', false]])(
    'close A, open B in one commit, B rendered %s A: B stays open on its own entry',
    async (_where, bFirst) => {
      const a = vi.fn();
      const b = vi.fn();
      const show = (aOpen: boolean, bOpen: boolean) => {
        const sheets = [{ open: aOpen, onDismiss: a }, { open: bOpen, onDismiss: b }];
        render(...(bFirst ? sheets.reverse() : sheets));
      };
      show(true, false);
      flush();
      show(false, true);
      await settle();
      expect(a).not.toHaveBeenCalled();
      expect(b).not.toHaveBeenCalled();
      expect(hist.at).toBe(1);
      expect(hist.state).toMatchObject({ __overlayDepth: 1 });
    },
  );

  it('refused: Back leaves it open with its entry put back, and the next Back asks again', () => {
    const onDismiss = vi.fn(); let may = false;
    render({ open: true, onDismiss, mayDismiss: () => may });
    flush();
    const at = hist.at;
    act(() => { hist.back(); }); flush();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(hist.at).toBe(at);
    may = true;
    act(() => { hist.back(); }); flush();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('stops listening once unmounted', () => {
    const onDismiss = vi.fn();
    render({ open: true, onDismiss });
    flush();
    act(() => root.render(null));
    hist.back();
    flush();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe('afterOverlayClosed', () => {
  it('runs a tick later when nothing is closing', () => {
    const fn = vi.fn();
    afterOverlayClosed(fn);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('waits for the closing overlay to pop its entry, even when called first', async () => {
    const onDismiss = vi.fn();
    render({ open: true, onDismiss });
    flush();
    const landedAt: number[] = [];
    afterOverlayClosed(() => landedAt.push(hist.at)); // a close handler: before the state flips
    render({ open: false, onDismiss });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(landedAt).toEqual([]);
    await settle();
    expect(landedAt).toEqual([0]);
  });
});

describe('createBackGate', () => {
  it('is busy only between back() and its popstate, and drops its listener and timer', () => {
    const gate = createBackGate(window);
    expect(gate.busy).toBe(false);
    gate.back();
    expect(gate.busy).toBe(true);
    window.dispatchEvent(new Event('popstate'));
    expect(gate.busy).toBe(false);
    vi.advanceTimersByTime(5); // the fake back() itself; the 400 ms fallback must be gone
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a cancel that arrives while a back() is landing still stops the callback', async () => {
    const gate = createBackGate(window);
    const fn = vi.fn();
    gate.back();
    const cancel = gate.afterCommit(fn);
    await vi.advanceTimersByTimeAsync(1); // past the tick, now queued behind the back()
    cancel();
    await vi.runAllTimersAsync();
    expect(gate.busy).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });
});
